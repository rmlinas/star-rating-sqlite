import crypto from 'node:crypto';
import {RatingStore} from './db.js';
import {validateItemId, validateVotePayload} from './validation.js';

export const DEFAULT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export class RatingService {
  constructor({dbPath, hmacSecret, retentionMs = DEFAULT_RETENTION_MS, now = () => Date.now(), store, maxItems, maxRetainedRecords}) {
    if (!isValidSecret(hmacSecret)) {
      throw new TypeError('hmacSecret must contain at least 32 bytes.');
    }
    if (!Number.isFinite(retentionMs) || retentionMs <= 0 || retentionMs > 3650 * 24 * 60 * 60 * 1000) {
      throw new TypeError('retentionMs must be positive and no greater than 3650 days.');
    }
    this.hmacSecret = Buffer.isBuffer(hmacSecret) ? hmacSecret : Buffer.from(hmacSecret);
    this.retentionMs = retentionMs;
    this.store = store ?? new RatingStore({dbPath, now, maxItems, maxRetainedRecords});
  }

  key(purpose, ...parts) {
    return crypto
      .createHmac('sha256', this.hmacSecret)
      .update(purpose)
      .update('\0')
      .update(parts.join('\0'))
      .digest('hex');
  }

  voterKey(payload) {
    return this.key('voter', payload.itemId, payload.voterId);
  }

  submit(payload) {
    const valid = validateVotePayload(payload);
    const voterKey = this.voterKey(valid);
    const submissionKey = this.key('submission', valid.itemId, valid.voterId, valid.submissionId);
    const requestHash = this.key(
      'request',
      valid.itemId,
      valid.voterId,
      valid.submissionId,
      String(valid.vote),
    );
    return this.store.submit({
      itemId: valid.itemId,
      voterKey,
      submissionKey,
      requestHash,
      vote: valid.vote,
      retentionMs: this.retentionMs,
    });
  }

  getAggregate(itemId) {
    return this.store.getAggregate(validateItemId(itemId));
  }

  purgeExpired(limit = 500) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new TypeError('Purge limit must be an integer from 1 through 500.');
    }
    return this.store.purgeExpired(limit);
  }

  deleteItem(itemId) {
    return this.store.deleteItem(validateItemId(itemId));
  }

  health() {
    return this.store.health();
  }

  close() {
    this.store.close();
  }
}

export function isValidSecret(secret) {
  return (typeof secret === 'string' || Buffer.isBuffer(secret)) && Buffer.byteLength(secret) >= 32;
}
