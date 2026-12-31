import assert from 'node:assert/strict';
import test from 'node:test';
import {RatingService} from '../src/server/rating-service.js';
import {FixedWindowRateLimiter} from '../src/server/security.js';
import {ADMIN_TOKEN, HMAC_SECRET, request, startApp, votePayload} from './helpers.js';

async function withApp(t, options = {}) {
  const context = await startApp(options);
  t.after(() => context.close());
  return context;
}

test('invalid JSON, types, identifiers, media types, and body sizes never mutate aggregates', async (t) => {
  const {baseUrl} = await withApp(t, {rateLimits: {voteIp: {limit: 200, windowMs: 60_000}, voteIdentity: {limit: 200, windowMs: 60_000}}});
  const invalidJson = ['', '{', 'null', '[]', '"text"', '{"itemId":'];
  for (const body of invalidJson) {
    const response = await request(baseUrl, '/api/v1/ratings', {method: 'POST', body, headers: {'Content-Type': 'application/json'}});
    assert.equal(response.status, 400, body);
    assert.equal(response.data.error.code, 'invalid_json');
  }

  const invalidVotes = ['5', 5.5, 0, 6, -1, null, true, [], {}];
  for (const vote of invalidVotes) {
    const response = await request(baseUrl, '/api/v1/ratings', {method: 'POST', json: votePayload({vote})});
    assert.equal(response.status, 400, JSON.stringify(vote));
    assert.equal(response.data.error.code, 'invalid_vote');
  }

  const invalidPayloads = [
    votePayload({itemId: ''}),
    votePayload({itemId: '../secret'}),
    votePayload({itemId: 'a'.repeat(129)}),
    votePayload({voterId: 'short'}),
    votePayload({voterId: 12345678901234567890}),
    votePayload({submissionId: 'tiny'}),
    votePayload({submissionId: null}),
    votePayload({extra: true}),
    votePayload({website: 'spam-bot.example'}),
  ];
  for (const payload of invalidPayloads) {
    const response = await request(baseUrl, '/api/v1/ratings', {method: 'POST', json: payload});
    assert.equal(response.status, 400, JSON.stringify(payload));
    assert.ok(response.data.error.code);
  }
  for (const field of ['itemId', 'vote', 'voterId', 'submissionId']) {
    const payload = votePayload();
    delete payload[field];
    const response = await request(baseUrl, '/api/v1/ratings', {method: 'POST', json: payload});
    assert.equal(response.status, 400, field);
  }

  for (const contentType of ['text/plain', 'application/xml', 'application/json; charset=latin1']) {
    const response = await request(baseUrl, '/api/v1/ratings', {
      method: 'POST',
      body: JSON.stringify(votePayload()),
      headers: {'Content-Type': contentType},
    });
    assert.equal(response.status, 415, contentType);
    assert.equal(response.data.error.code, 'unsupported_media_type');
  }
  const invalidUtf8 = await request(baseUrl, '/api/v1/ratings', {
    method: 'POST',
    body: Buffer.from([0xff, 0xfe]),
    headers: {'Content-Type': 'application/json'},
  });
  assert.equal(invalidUtf8.status, 400);
  assert.equal(invalidUtf8.data.error.code, 'invalid_json');
  const oversized = await request(baseUrl, '/api/v1/ratings', {
    method: 'POST',
    body: JSON.stringify(votePayload({itemId: `a${'b'.repeat(5000)}`})),
    headers: {'Content-Type': 'application/json'},
  });
  assert.equal(oversized.status, 413);
  assert.equal(oversized.data.error.code, 'body_too_large');

  const aggregate = await request(baseUrl, '/api/v1/ratings/article-1');
  assert.deepEqual(aggregate.data, {itemId: 'article-1', count: 0, average: null});
});

test('HTTP retries and repeat-vote responses preserve the public contract', async (t) => {
  const {baseUrl} = await withApp(t);
  const payload = votePayload();
  const created = await request(baseUrl, '/api/v1/ratings', {method: 'POST', json: payload});
  assert.equal(created.status, 201);
  assert.equal(created.headers.get('idempotency-replayed'), 'false');
  assert.equal(created.headers.get('cache-control'), 'no-store');
  assert.equal(created.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(created.headers.get('set-cookie'), null);

  const replay = await request(baseUrl, '/api/v1/ratings', {method: 'POST', json: payload});
  assert.equal(replay.status, 201);
  assert.equal(replay.headers.get('idempotency-replayed'), 'true');
  assert.equal(replay.data.replayed, true);
  assert.equal(replay.data.count, 1);
  const conflict = await request(baseUrl, '/api/v1/ratings', {method: 'POST', json: {...payload, vote: 1}});
  assert.equal(conflict.status, 409);
  assert.equal(conflict.data.error.code, 'idempotency_conflict');

  const repeated = await request(baseUrl, '/api/v1/ratings', {method: 'POST', json: {...payload, submissionId: 'submission_0002'}});
  assert.equal(repeated.status, 200);
  assert.equal(repeated.data.changed, false);
  assert.equal(repeated.data.count, 1);
  const updated = await request(baseUrl, '/api/v1/ratings', {method: 'POST', json: {...payload, submissionId: 'submission_0003', vote: 2}});
  assert.equal(updated.data.count, 1);
  assert.equal(updated.data.average, 2);
  const second = await request(baseUrl, '/api/v1/ratings', {method: 'POST', json: votePayload({voterId: 'voter_abcdef0123456789', submissionId: 'submission_0004', vote: 4})});
  assert.equal(second.data.count, 2);
  assert.equal(second.data.average, 3);

  const aggregate = await request(baseUrl, '/api/v1/ratings/article-1');
  assert.deepEqual(aggregate.data, {itemId: 'article-1', count: 2, average: 3});
  assert.deepEqual(Object.keys(aggregate.data).sort(), ['average', 'count', 'itemId']);
  for (const forbidden of [payload.voterId, payload.submissionId, HMAC_SECRET, ADMIN_TOKEN, '127.0.0.1']) {
    assert.equal(aggregate.text.includes(forbidden), false);
    assert.equal(created.text.includes(forbidden), false);
  }
});

test('method handling and malformed paths return useful bounded errors', async (t) => {
  const {baseUrl} = await withApp(t);
  const getCollection = await request(baseUrl, '/api/v1/ratings');
  assert.equal(getCollection.status, 405);
  assert.equal(getCollection.headers.get('allow'), 'POST, OPTIONS');
  const postItem = await request(baseUrl, '/api/v1/ratings/article-1', {method: 'POST', json: votePayload()});
  assert.equal(postItem.status, 405);
  assert.equal(postItem.headers.get('allow'), 'GET, OPTIONS');
  const badItem = await request(baseUrl, '/api/v1/ratings/not%20valid');
  assert.equal(badItem.status, 400);
  assert.equal(badItem.data.error.code, 'invalid_item_id');
  const badEncoding = await request(baseUrl, '/api/v1/ratings/%E0%A4%A');
  assert.equal(badEncoding.status, 400);
  assert.equal(badEncoding.data.error.code, 'invalid_path');
  const missing = await request(baseUrl, '/api/v1/unknown');
  assert.equal(missing.status, 404);
  const health = await request(baseUrl, '/healthz');
  assert.deepEqual(health.data, {status: 'ok'});
});

test('exact-origin CORS, preflight, and admin CSRF boundaries are enforced', async (t) => {
  const allowedOrigin = 'https://client.example';
  const {baseUrl} = await withApp(t, {allowedOrigins: [allowedOrigin]});
  const allowed = await request(baseUrl, '/api/v1/ratings/article-1', {headers: {Origin: allowedOrigin}});
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get('access-control-allow-origin'), allowedOrigin);
  assert.equal(allowed.headers.get('vary'), 'Origin');
  const denied = await request(baseUrl, '/api/v1/ratings/article-1', {headers: {Origin: 'https://attacker.example'}});
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
  const nullOrigin = await request(baseUrl, '/api/v1/ratings/article-1', {headers: {Origin: 'null'}});
  assert.equal(nullOrigin.status, 403);

  const preflight = await request(baseUrl, '/api/v1/ratings', {method: 'OPTIONS', headers: {Origin: allowedOrigin}});
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), allowedOrigin);
  assert.equal(preflight.headers.get('access-control-allow-methods'), 'POST, OPTIONS');
  assert.equal(preflight.headers.get('access-control-allow-headers'), 'Content-Type');
  const crossAdmin = await request(baseUrl, '/api/v1/admin/purge-expired', {
    method: 'POST',
    headers: {Origin: allowedOrigin, Authorization: `Bearer ${ADMIN_TOKEN}`},
  });
  assert.equal(crossAdmin.status, 403);
  const sameAdmin = await request(baseUrl, '/api/v1/admin/purge-expired', {
    method: 'POST',
    headers: {Origin: baseUrl, Authorization: `Bearer ${ADMIN_TOKEN}`},
  });
  assert.equal(sameAdmin.status, 200);

  const crossPost = await request(baseUrl, '/api/v1/ratings', {
    method: 'POST',
    json: votePayload({itemId: 'cors-item'}),
    headers: {Origin: allowedOrigin},
  });
  assert.equal(crossPost.status, 201);
  assert.equal(crossPost.headers.get('access-control-allow-origin'), allowedOrigin);
});

test('IP and anonymous-identity rate limits return Retry-After without raw IP keys', async (t) => {
  const {baseUrl, app} = await withApp(t, {
    rateLimits: {
      voteIp: {limit: 3, windowMs: 60_000},
      voteIdentity: {limit: 1, windowMs: 60_000},
      read: {limit: 1, windowMs: 60_000},
    },
  });
  const first = await request(baseUrl, '/api/v1/ratings', {method: 'POST', json: votePayload({itemId: 'limited'})});
  assert.equal(first.status, 201);
  const identityLimited = await request(baseUrl, '/api/v1/ratings', {
    method: 'POST',
    json: votePayload({itemId: 'limited', submissionId: 'submission_0002'}),
  });
  assert.equal(identityLimited.status, 429);
  assert.ok(Number(identityLimited.headers.get('retry-after')) >= 1);
  const second = await request(baseUrl, '/api/v1/ratings', {
    method: 'POST',
    json: votePayload({itemId: 'limited', voterId: 'voter_abcdef0123456789', submissionId: 'submission_0003'}),
  });
  assert.equal(second.status, 201);
  const ipLimited = await request(baseUrl, '/api/v1/ratings', {
    method: 'POST',
    json: votePayload({itemId: 'limited', voterId: 'voter_1111222233334444', submissionId: 'submission_0004'}),
  });
  assert.equal(ipLimited.status, 429);
  assert.equal(ipLimited.data.error.code, 'rate_limited');

  const readFirst = await request(baseUrl, '/api/v1/ratings/limited');
  assert.equal(readFirst.status, 200);
  const readLimited = await request(baseUrl, '/api/v1/ratings/limited');
  assert.equal(readLimited.status, 429);
  assert.equal(app.service.key('rate-ip', '127.0.0.1').includes('127.0.0.1'), false);
});

test('rate-limiter memory is bounded and entries expire', (t) => {
  let now = 0;
  const limiter = new FixedWindowRateLimiter({now: () => now, maxKeys: 2});
  t.after(() => limiter.close());
  assert.equal(limiter.check('a', 1, 1000).allowed, true);
  assert.equal(limiter.check('b', 1, 1000).allowed, true);
  assert.equal(limiter.check('c', 1, 1000).allowed, false);
  assert.equal(limiter.buckets.size, 2);
  now = 1001;
  assert.equal(limiter.check('c', 1, 1000).allowed, true);
  assert.equal(limiter.buckets.size, 1);
});

test('admin authorization, purge, and deletion protect every control', async (t) => {
  const {baseUrl} = await withApp(t);
  await request(baseUrl, '/api/v1/ratings', {method: 'POST', json: votePayload({itemId: 'admin-item'})});
  for (const authorization of [undefined, 'Bearer wrong', 'Basic abc']) {
    const response = await request(baseUrl, '/api/v1/admin/ratings/admin-item', {
      method: 'DELETE',
      headers: authorization ? {Authorization: authorization} : {},
    });
    assert.equal(response.status, 401);
    assert.equal(response.data.error.code, 'unauthorized');
    assert.equal(response.headers.get('www-authenticate'), 'Bearer');
  }
  const missingPurgeAuth = await request(baseUrl, '/api/v1/admin/purge-expired', {method: 'POST'});
  assert.equal(missingPurgeAuth.status, 401);
  const purge = await request(baseUrl, '/api/v1/admin/purge-expired', {
    method: 'POST',
    headers: {Authorization: `Bearer ${ADMIN_TOKEN}`},
  });
  assert.equal(purge.status, 200);
  assert.deepEqual(purge.data, {purgedVotes: 0, purgedSubmissions: 0, complete: true});
  const deleted = await request(baseUrl, '/api/v1/admin/ratings/admin-item', {
    method: 'DELETE',
    headers: {Authorization: `Bearer ${ADMIN_TOKEN}`},
  });
  assert.equal(deleted.status, 204);
  const aggregate = await request(baseUrl, '/api/v1/ratings/admin-item');
  assert.equal(aggregate.data.count, 0);
  const deletedAgain = await request(baseUrl, '/api/v1/admin/ratings/admin-item', {
    method: 'DELETE',
    headers: {Authorization: `Bearer ${ADMIN_TOKEN}`},
  });
  assert.equal(deletedAgain.status, 404);
});

test('storage provider failures are retryable and do not leak internal details', async (t) => {
  const failure = new Error('sensitive database path and SQL details');
  const store = {
    getAggregate() { throw failure; },
    submit() { throw failure; },
    health() { throw failure; },
    close() {},
  };
  const service = new RatingService({hmacSecret: HMAC_SECRET, store});
  const {baseUrl} = await withApp(t, {service});
  for (const response of [
    await request(baseUrl, '/api/v1/ratings/provider-failure'),
    await request(baseUrl, '/api/v1/ratings', {method: 'POST', json: votePayload({itemId: 'provider-failure'})}),
    await request(baseUrl, '/healthz'),
  ]) {
    assert.equal(response.status, 503);
    assert.equal(response.data.error.code, 'storage_unavailable');
    assert.equal(response.headers.get('retry-after'), '5');
    assert.equal(response.text.includes('sensitive'), false);
    assert.equal(response.text.includes('SQL'), false);
  }
});
