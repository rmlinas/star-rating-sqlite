import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {request, startApp} from './helpers.js';

test('demo static serving applies CSP and blocks traversal, dotfiles, symlinks, and large files', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'star-rating-static-'));
  const staticDir = path.join(directory, 'public');
  const widgetDir = path.join(directory, 'widgets');
  await fs.mkdir(staticDir);
  await fs.mkdir(widgetDir);
  await fs.writeFile(path.join(staticDir, 'index.html'), '<!doctype html><title>Synthetic</title><h1>Synthetic</h1>');
  await fs.writeFile(path.join(staticDir, '.env'), 'do-not-serve');
  await fs.writeFile(path.join(staticDir, 'large.js'), Buffer.alloc(5 * 1024 * 1024 + 1));
  await fs.writeFile(path.join(directory, 'private.txt'), 'do-not-serve');
  await fs.symlink(path.join(directory, 'private.txt'), path.join(staticDir, 'linked.txt'));
  await fs.writeFile(path.join(widgetDir, 'star-rating.js'), 'customElements.define("synthetic-widget", class extends HTMLElement {});');
  const context = await startApp({staticDir, widgetDir});
  t.after(async () => {
    await context.close();
    await fs.rm(directory, {recursive: true, force: true});
  });

  const index = await request(context.baseUrl, '/');
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(index.headers.get('x-frame-options'), 'DENY');
  assert.equal(index.text.includes('Synthetic'), true);
  const widget = await request(context.baseUrl, '/widget/star-rating.js');
  assert.equal(widget.status, 200);
  assert.match(widget.headers.get('content-type'), /text\/javascript/);

  for (const pathname of ['/..%2Fprivate.txt', '/linked.txt', '/.env', '/large.js']) {
    const response = await request(context.baseUrl, pathname);
    assert.notEqual(response.status, 200, pathname);
    assert.equal(response.text.includes('do-not-serve'), false, pathname);
  }
  const post = await request(context.baseUrl, '/', {method: 'POST'});
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET, HEAD');
});
