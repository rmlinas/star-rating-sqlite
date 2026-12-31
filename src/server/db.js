import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {HttpError, MAX_AGGREGATE_COUNT, aggregateResponse} from './validation.js';

const sleepArray = new Int32Array(new SharedArrayBuffer(4));

function retryBusy(operation, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      return operation();
    } catch (error) {
      if (!['SQLITE_BUSY', 'SQLITE_LOCKED'].includes(error.code) || Date.now() >= deadline) throw error;
      Atomics.wait(sleepArray, 0, 0, 20);
    }
  }
}

export const DEFAULT_MAX_ITEMS = 10_000;
export const DEFAULT_MAX_RETAINED_RECORDS = 250_000;

const SCHEMA = `
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS items (
    item_id TEXT PRIMARY KEY,
    rating_count INTEGER NOT NULL DEFAULT 0
      CHECK (rating_count >= 0 AND rating_count <= ${MAX_AGGREGATE_COUNT}),
    rating_sum INTEGER NOT NULL DEFAULT 0
      CHECK (rating_sum >= 0 AND rating_sum <= ${MAX_AGGREGATE_COUNT * 5}),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS deleted_items (
    item_id TEXT PRIMARY KEY,
    deleted_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS votes (
    item_id TEXT NOT NULL REFERENCES items(item_id) ON DELETE CASCADE,
    voter_key TEXT NOT NULL,
    vote INTEGER NOT NULL CHECK (vote BETWEEN 1 AND 5),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (item_id, voter_key)
  );
  CREATE TABLE IF NOT EXISTS submissions (
    item_id TEXT NOT NULL REFERENCES items(item_id) ON DELETE CASCADE,
    voter_key TEXT NOT NULL,
    submission_key TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    response_json TEXT NOT NULL,
    status_code INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (item_id, voter_key, submission_key)
  );
  CREATE INDEX IF NOT EXISTS votes_expiry ON votes(expires_at);
  CREATE INDEX IF NOT EXISTS submissions_expiry ON submissions(expires_at);
`;

export class RatingStore {
  constructor({dbPath, now = () => Date.now(), maxItems = DEFAULT_MAX_ITEMS, maxRetainedRecords = DEFAULT_MAX_RETAINED_RECORDS}) {
    if (typeof dbPath !== 'string' || dbPath.length === 0 || dbPath.length > 4096) {
      throw new TypeError('dbPath must be a non-empty path of at most 4096 characters.');
    }
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(path.resolve(dbPath)), {recursive: true, mode: 0o700});
    }
    if (!Number.isSafeInteger(maxItems) || maxItems < 1 || maxItems > 1_000_000) throw new TypeError('maxItems must be an integer from 1 through 1000000.');
    if (!Number.isSafeInteger(maxRetainedRecords) || maxRetainedRecords < 2 || maxRetainedRecords > 5_000_000) throw new TypeError('maxRetainedRecords must be an integer from 2 through 5000000.');
    this.maxItems = maxItems;
    this.maxRetainedRecords = maxRetainedRecords;
    this.now = now;
    this.db = new Database(dbPath, {timeout: 250});
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('busy_timeout = 250');
    this.db.pragma('synchronous = NORMAL');
    this.db.pragma('cache_size = -2000');
    this.db.pragma('temp_store = FILE');
    this.db.pragma('journal_size_limit = 8388608');
    try {
      retryBusy(() => {
        if (dbPath !== ':memory:') this.db.pragma('journal_mode = WAL');
        this.db.exec(SCHEMA);
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
    this.db.pragma('busy_timeout = 5000');

    this.submitTransaction = this.db.transaction((input) => this.submitNow(input)).immediate;
    this.purgeTransaction = this.db.transaction((limit) => this.purgeNow(limit)).immediate;
    this.deleteTransaction = this.db.transaction((itemId) => {
      const deleted = this.db.prepare('DELETE FROM items WHERE item_id = ?').run(itemId).changes;
      if (deleted) this.db.prepare('INSERT INTO deleted_items (item_id, deleted_at) VALUES (?, ?)').run(itemId, this.now());
      return deleted;
    }).immediate;
  }

  getAggregate(itemId) {
    const row = this.db
      .prepare('SELECT rating_sum, rating_count FROM items WHERE item_id = ?')
      .get(itemId);
    return aggregateResponse(itemId, row?.rating_sum ?? 0, row?.rating_count ?? 0);
  }

  submitNow({itemId, voterKey, submissionKey, requestHash, vote, retentionMs}) {
    const timestamp = this.now();
    const expiresAt = timestamp + retentionMs;
    if (this.db.prepare('SELECT 1 FROM deleted_items WHERE item_id = ?').get(itemId)) {
      throw new HttpError(410, 'item_deleted', 'This rating item was removed and cannot accept votes.');
    }
    this.db
      .prepare('DELETE FROM votes WHERE item_id = ? AND voter_key = ? AND expires_at <= ?')
      .run(itemId, voterKey, timestamp);
    this.db
      .prepare(
        `DELETE FROM submissions
         WHERE item_id = ? AND voter_key = ? AND submission_key = ? AND expires_at <= ?`,
      )
      .run(itemId, voterKey, submissionKey, timestamp);
    const previousSubmission = this.db
      .prepare(
        `SELECT request_hash, response_json, status_code
         FROM submissions
         WHERE item_id = ? AND voter_key = ? AND submission_key = ? AND expires_at > ?`,
      )
      .get(itemId, voterKey, submissionKey, timestamp);

    if (previousSubmission) {
      if (previousSubmission.request_hash !== requestHash) {
        throw new HttpError(
          409,
          'idempotency_conflict',
          'submissionId was already used with a different vote for this identity.',
        );
      }
      // A retry never changes the database, but current UI state must not regress
      // to the historical aggregate or a vote superseded from another tab.
      const current = this.getAggregate(itemId);
      const currentVote = this.db.prepare(
        'SELECT vote FROM votes WHERE item_id = ? AND voter_key = ? AND expires_at > ?',
      ).get(itemId, voterKey, timestamp);
      const stored = JSON.parse(previousSubmission.response_json);
      return {
        status: previousSubmission.status_code,
        response: {...stored, ...current, vote: currentVote?.vote ?? stored.vote, replayed: true},
      };
    }

    let item = this.db
      .prepare('SELECT rating_sum, rating_count FROM items WHERE item_id = ?')
      .get(itemId);
    const previousVote = this.db
      .prepare('SELECT vote FROM votes WHERE item_id = ? AND voter_key = ? AND expires_at > ?')
      .get(itemId, voterKey, timestamp);

    // These checks run inside the same IMMEDIATE transaction as the insert.
    // Permanent item tombstones and the retained individual rows share bounded quotas.
    if (!item) {
      const total = this.db.prepare(
        'SELECT (SELECT count(*) FROM items) + (SELECT count(*) FROM deleted_items) AS n',
      ).get().n;
      if (total >= this.maxItems) throw new HttpError(409, 'item_capacity', 'The rating store has reached its item limit.');
    }
    const rowCount = () => this.db.prepare(
      'SELECT (SELECT count(*) FROM votes) + (SELECT count(*) FROM submissions) AS n',
    ).get().n;
    const requiredRows = 1 + (previousVote ? 0 : 1);
    if (rowCount() + requiredRows > this.maxRetainedRecords) {
      this.purgeNow(500);
      if (rowCount() + requiredRows > this.maxRetainedRecords) {
        throw new HttpError(503, 'record_capacity', 'The rating store has reached its retained-record limit.', {'Retry-After': '60'});
      }
    }

    let status = 200;
    let changed = false;
    if (!item) {
      this.db
        .prepare('INSERT INTO items (item_id, rating_count, rating_sum, created_at, updated_at) VALUES (?, 0, 0, ?, ?)')
        .run(itemId, timestamp, timestamp);
      item = {rating_sum: 0, rating_count: 0};
    }

    if (!previousVote) {
      if (item.rating_count >= MAX_AGGREGATE_COUNT) {
        throw new HttpError(409, 'aggregate_limit', 'This item has reached its rating limit.');
      }
      this.db
        .prepare(
          `UPDATE items
           SET rating_count = rating_count + 1, rating_sum = rating_sum + ?, updated_at = ?
           WHERE item_id = ?`,
        )
        .run(vote, timestamp, itemId);
      this.db
        .prepare(
          `INSERT INTO votes (item_id, voter_key, vote, created_at, updated_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(itemId, voterKey, vote, timestamp, timestamp, expiresAt);
      status = 201;
      changed = true;
    } else {
      if (previousVote.vote !== vote) {
        this.db
          .prepare('UPDATE items SET rating_sum = rating_sum - ? + ?, updated_at = ? WHERE item_id = ?')
          .run(previousVote.vote, vote, timestamp, itemId);
        changed = true;
      }
      this.db
        .prepare(
          `UPDATE votes
           SET vote = ?, updated_at = ?, expires_at = ?
           WHERE item_id = ? AND voter_key = ?`,
        )
        .run(vote, timestamp, expiresAt, itemId, voterKey);
    }

    const current = this.db
      .prepare('SELECT rating_sum, rating_count FROM items WHERE item_id = ?')
      .get(itemId);
    const response = {
      ...aggregateResponse(itemId, current.rating_sum, current.rating_count),
      vote,
      changed,
      replayed: false,
    };
    this.db
      .prepare(
        `INSERT INTO submissions
          (item_id, voter_key, submission_key, request_hash, response_json, status_code, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        itemId,
        voterKey,
        submissionKey,
        requestHash,
        JSON.stringify(response),
        status,
        timestamp,
        expiresAt,
      );
    return {status, response};
  }

  submit(input) {
    return this.submitTransaction(input);
  }

  purgeNow(limit) {
    const timestamp = this.now();
    const votes = this.db
      .prepare('DELETE FROM votes WHERE rowid IN (SELECT rowid FROM votes WHERE expires_at <= ? LIMIT ?)')
      .run(timestamp, limit).changes;
    const submissions = this.db
      .prepare('DELETE FROM submissions WHERE rowid IN (SELECT rowid FROM submissions WHERE expires_at <= ? LIMIT ?)')
      .run(timestamp, limit).changes;
    const remaining = this.db
      .prepare('SELECT EXISTS(SELECT 1 FROM votes WHERE expires_at <= ?) OR EXISTS(SELECT 1 FROM submissions WHERE expires_at <= ?) AS pending')
      .get(timestamp, timestamp).pending;
    return {purgedVotes: votes, purgedSubmissions: submissions, complete: remaining === 0};
  }

  purgeExpired(limit = 500) {
    return this.purgeTransaction(limit);
  }

  deleteItem(itemId) {
    return this.deleteTransaction(itemId) > 0;
  }

  health() {
    this.db.prepare('SELECT 1').get();
    return true;
  }

  close() {
    this.db.close();
  }
}
