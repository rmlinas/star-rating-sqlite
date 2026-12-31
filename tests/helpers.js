import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRatingApp} from '../src/server/app.js';

export const HMAC_SECRET = 'unit-test-hmac-secret-with-at-least-32-bytes';
export const ADMIN_TOKEN = 'unit-test-admin-token-with-at-least-32-bytes';

export function votePayload(overrides = {}) {
  return {
    itemId: 'article-1',
    vote: 5,
    voterId: 'voter_0123456789abcdef',
    submissionId: 'submission_0001',
    website: '',
    ...overrides,
  };
}

export async function startApp(options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'star-rating-test-'));
  const app = createRatingApp({
    dbPath: path.join(directory, 'ratings.sqlite'),
    hmacSecret: HMAC_SECRET,
    adminToken: ADMIN_TOKEN,
    ...options,
  });
  const address = await app.listen(0, '127.0.0.1');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    app,
    baseUrl,
    directory,
    async close() {
      try {
        await app.close();
      } finally {
        await fs.rm(directory, {recursive: true, force: true});
      }
    },
  };
}

export async function request(baseUrl, pathname, {method = 'GET', json, body, headers = {}} = {}) {
  const requestHeaders = {...headers};
  let requestBody = body;
  if (json !== undefined) {
    requestBody = JSON.stringify(json);
    requestHeaders['Content-Type'] ??= 'application/json';
  }
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: requestHeaders,
    body: requestBody,
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return {status: response.status, headers: response.headers, data, text};
}
