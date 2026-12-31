import fs from 'node:fs/promises';
import path from 'node:path';
import {HttpError} from './validation.js';

const TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.ico', 'image/x-icon'],
  ['.woff2', 'font/woff2'],
]);

export async function serveStatic(req, res, pathname, {staticDir, widgetDir}) {
  if (!['GET', 'HEAD'].includes(req.method)) {
    throw new HttpError(405, 'method_not_allowed', 'Method not allowed.', {Allow: 'GET, HEAD'});
  }

  let root = staticDir;
  let relative;
  if (pathname === '/widget/star-rating.js' || pathname === '/widget/star-rating.esm.js') {
    root = widgetDir;
    relative = pathname.slice('/widget/'.length);
  } else {
    relative = pathname === '/' ? 'index.html' : pathname.slice(1);
  }
  if (!root || !relative || relative.includes('\0')) {
    throw new HttpError(404, 'not_found', 'Not found.');
  }

  let decoded;
  try {
    decoded = decodeURIComponent(relative);
  } catch {
    throw new HttpError(400, 'invalid_path', 'Invalid path.');
  }
  const base = path.resolve(root);
  const filename = path.resolve(base, decoded);
  if (filename !== base && !filename.startsWith(`${base}${path.sep}`)) {
    throw new HttpError(403, 'forbidden', 'Forbidden.');
  }

  let stat;
  try {
    stat = await fs.stat(filename);
  } catch {
    throw new HttpError(404, 'not_found', 'Not found.');
  }
  if (!stat.isFile() || stat.size > 5 * 1024 * 1024) {
    throw new HttpError(404, 'not_found', 'Not found.');
  }

  let realBase;
  let realFile;
  try {
    [realBase, realFile] = await Promise.all([fs.realpath(base), fs.realpath(filename)]);
  } catch {
    throw new HttpError(404, 'not_found', 'Not found.');
  }
  if (realFile !== realBase && !realFile.startsWith(`${realBase}${path.sep}`)) {
    throw new HttpError(403, 'forbidden', 'Forbidden.');
  }
  const realRelative = path.relative(realBase, realFile);
  const extension = path.extname(realFile);
  if (!TYPES.has(extension) || decoded.split('/').some((part) => part.startsWith('.')) ||
      realRelative.split(path.sep).some((part) => part.startsWith('.'))) {
    throw new HttpError(404, 'not_found', 'Not found.');
  }
  const body = await fs.readFile(realFile);
  res.statusCode = 200;
  res.setHeader('Content-Type', TYPES.get(extension));
  res.setHeader('Content-Length', body.length);
  res.setHeader('Cache-Control', extension === '.html' ? 'no-cache' : 'public, max-age=300');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  );
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.end(req.method === 'HEAD' ? undefined : body);
}
