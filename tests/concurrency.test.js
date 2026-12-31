import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import test from 'node:test';
import {RatingService} from '../src/server/rating-service.js';
import {roundedAverage} from '../src/server/validation.js';
import {HMAC_SECRET, votePayload} from './helpers.js';

const execute = promisify(execFile);
const worker = fileURLToPath(new URL('./fixtures/vote-worker.js', import.meta.url));

async function runWorkers(dbPath, payloads) {
  return Promise.all(payloads.map(async (payload) => {
    const {stdout} = await execute(process.execPath, [worker, JSON.stringify({dbPath, hmacSecret: HMAC_SECRET, payload})], {
      timeout: 20_000,
      maxBuffer: 1024 * 1024,
    });
    return JSON.parse(stdout);
  }));
}

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'star-rating-concurrency-'));
  const dbPath = path.join(directory, 'ratings.sqlite');
  t.after(() => fs.rm(directory, {recursive: true, force: true}));
  return dbPath;
}

test('separate processes atomically aggregate concurrent unique voters', async (t) => {
  const dbPath = await fixture(t);
  const votes = [1, 2, 3, 4, 5, 5, 4, 3, 2, 1, 5, 4];
  const results = await runWorkers(dbPath, votes.map((vote, index) => votePayload({
    itemId: 'parallel-unique',
    vote,
    voterId: `voter-parallel-${String(index).padStart(8, '0')}`,
    submissionId: `submission-parallel-${index}`,
  })));
  assert.equal(results.length, votes.length);
  assert.ok(results.every((result) => result.status === 201));
  const service = new RatingService({dbPath, hmacSecret: HMAC_SECRET});
  t.after(() => service.close());
  const sum = votes.reduce((total, vote) => total + vote, 0);
  assert.deepEqual(service.getAggregate('parallel-unique'), {
    itemId: 'parallel-unique',
    count: votes.length,
    average: roundedAverage(sum, votes.length),
  });
});

test('concurrent retries of one submission are applied exactly once', async (t) => {
  const dbPath = await fixture(t);
  const payload = votePayload({itemId: 'parallel-retry', vote: 4});
  const results = await runWorkers(dbPath, Array.from({length: 8}, () => payload));
  assert.ok(results.every((result) => result.status === 201));
  assert.equal(results.filter((result) => result.response.replayed).length, 7);
  const service = new RatingService({dbPath, hmacSecret: HMAC_SECRET});
  t.after(() => service.close());
  assert.equal(service.getAggregate('parallel-retry').count, 1);
  assert.equal(service.getAggregate('parallel-retry').average, 4);
  assert.equal(service.store.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 1);
});

test('concurrent updates from one identity never increase the count', async (t) => {
  const dbPath = await fixture(t);
  const voterId = 'voter_one_identity_123456';
  const results = await runWorkers(dbPath, [1, 2, 3, 4, 5, 3].map((vote, index) => votePayload({
    itemId: 'parallel-update',
    vote,
    voterId,
    submissionId: `submission-update-${index}`,
  })));
  assert.ok(results.every((result) => result.status === 201 || result.status === 200));
  const service = new RatingService({dbPath, hmacSecret: HMAC_SECRET});
  t.after(() => service.close());
  const aggregate = service.getAggregate('parallel-update');
  assert.equal(aggregate.count, 1);
  const row = service.store.db.prepare('SELECT rating_sum FROM items WHERE item_id = ?').get('parallel-update');
  assert.equal(aggregate.average, row.rating_sum);
  assert.equal(service.store.db.prepare('SELECT COUNT(*) AS count FROM votes').get().count, 1);
  assert.equal(service.store.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 6);
});
