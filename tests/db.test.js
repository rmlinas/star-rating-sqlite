import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {RatingService} from '../src/server/rating-service.js';
import {roundedAverage} from '../src/server/validation.js';
import {HMAC_SECRET, votePayload} from './helpers.js';

function memoryService(options = {}) {
  return new RatingService({dbPath: ':memory:', hmacSecret: HMAC_SECRET, ...options});
}

test('empty aggregates and decimal rounding are exact', async (t) => {
  const service = memoryService();
  t.after(() => service.close());
  assert.deepEqual(service.getAggregate('empty-item'), {itemId: 'empty-item', count: 0, average: null});
  assert.equal(roundedAverage(201, 200), 1.01);
  assert.equal(roundedAverage(107, 40), 2.68);
  assert.equal(roundedAverage(5, 2), 2.5);

  for (let index = 0; index < 200; index += 1) {
    service.submit(votePayload({
      itemId: 'rounding',
      vote: index === 199 ? 2 : 1,
      voterId: `voter-${String(index).padStart(16, '0')}`,
      submissionId: `submission-${index}`,
    }));
  }
  assert.deepEqual(service.getAggregate('rounding'), {itemId: 'rounding', count: 200, average: 1.01});
});

test('retries, repeat votes, updates, and new voters have distinct semantics', (t) => {
  const service = memoryService();
  t.after(() => service.close());
  const first = votePayload();
  const created = service.submit(first);
  assert.equal(created.status, 201);
  assert.deepEqual(created.response, {itemId: 'article-1', count: 1, average: 5, vote: 5, changed: true, replayed: false});

  const replay = service.submit(first);
  assert.equal(replay.status, 201);
  assert.equal(replay.response.replayed, true);
  assert.equal(replay.response.count, 1);
  assert.throws(() => service.submit({...first, vote: 4}), (error) => error.status === 409 && error.code === 'idempotency_conflict');

  const repeated = service.submit({...first, submissionId: 'submission_0002'});
  assert.equal(repeated.status, 200);
  assert.equal(repeated.response.changed, false);
  assert.equal(repeated.response.count, 1);
  const updated = service.submit({...first, submissionId: 'submission_0003', vote: 2});
  assert.equal(updated.response.changed, true);
  assert.equal(updated.response.count, 1);
  assert.equal(updated.response.average, 2);

  const secondVoter = service.submit(votePayload({voterId: 'voter_fedcba9876543210', submissionId: 'submission_0004', vote: 4}));
  assert.equal(secondVoter.status, 201);
  assert.equal(secondVoter.response.count, 2);
  assert.equal(secondVoter.response.average, 3);
  assert.deepEqual(service.getAggregate('article-1'), {itemId: 'article-1', count: 2, average: 3});
});

test('SQLite persistence preserves aggregates and idempotency across restarts', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'star-rating-restart-'));
  const dbPath = path.join(directory, 'ratings.sqlite');
  let service = new RatingService({dbPath, hmacSecret: HMAC_SECRET});
  t.after(async () => {
    service?.close();
    await fs.rm(directory, {recursive: true, force: true});
  });
  const payload = votePayload({itemId: 'persistent'});
  service.submit(payload);
  service.close();
  service = new RatingService({dbPath, hmacSecret: HMAC_SECRET});
  assert.equal(service.getAggregate('persistent').count, 1);
  assert.equal(service.submit(payload).response.replayed, true);
  assert.equal(service.getAggregate('persistent').count, 1);
});

test('retention purges individual records without rewriting all-time aggregates', (t) => {
  let now = 1_000_000;
  const service = memoryService({now: () => now, retentionMs: 1000});
  t.after(() => service.close());
  const payload = votePayload({itemId: 'retention'});
  service.submit(payload);
  now += 1001;
  assert.deepEqual(service.purgeExpired(), {purgedVotes: 1, purgedSubmissions: 1, complete: true});
  assert.deepEqual(service.getAggregate('retention'), {itemId: 'retention', count: 1, average: 5});
  const afterExpiry = service.submit(payload);
  assert.equal(afterExpiry.response.replayed, false);
  assert.equal(afterExpiry.response.count, 2);
});

test('repeat activity slides identity expiry but old submissions expire independently', (t) => {
  let now = 1_000_000;
  const service = memoryService({now: () => now, retentionMs: 1000});
  t.after(() => service.close());
  const first = votePayload({itemId: 'sliding'});
  service.submit(first);
  now += 500;
  service.submit({...first, submissionId: 'submission_0002'});
  now += 601;
  const purged = service.purgeExpired();
  assert.equal(purged.purgedVotes, 0);
  assert.equal(purged.purgedSubmissions, 1);
  assert.equal(service.getAggregate('sliding').count, 1);
  assert.equal(service.submit({...first, submissionId: 'submission_0003'}).response.count, 1);
});

test('admin item deletion cascades individual records and can be verified', (t) => {
  const service = memoryService();
  t.after(() => service.close());
  service.submit(votePayload({itemId: 'delete-me'}));
  assert.equal(service.deleteItem('delete-me'), true);
  assert.equal(service.deleteItem('delete-me'), false);
  assert.deepEqual(service.getAggregate('delete-me'), {itemId: 'delete-me', count: 0, average: null});
  assert.equal(service.store.db.prepare('SELECT COUNT(*) AS count FROM votes').get().count, 0);
  assert.equal(service.store.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 0);
});

test('raw voter and submission identifiers are never persisted', (t) => {
  const service = memoryService();
  t.after(() => service.close());
  const payload = votePayload({itemId: 'privacy-keys'});
  service.submit(payload);
  const vote = service.store.db.prepare('SELECT voter_key FROM votes').get();
  const submission = service.store.db.prepare('SELECT voter_key, submission_key, request_hash, response_json FROM submissions').get();
  for (const value of [vote.voter_key, submission.voter_key, submission.submission_key, submission.request_hash]) {
    assert.match(value, /^[a-f0-9]{64}$/);
    assert.equal(value.includes(payload.voterId), false);
    assert.equal(value.includes(payload.submissionId), false);
  }
  assert.equal(submission.response_json.includes(payload.voterId), false);
  assert.equal(submission.response_json.includes(payload.submissionId), false);
  assert.notEqual(service.voterKey(votePayload({itemId: 'privacy-keys'})), service.voterKey(votePayload({itemId: 'other-item'})));
});
