import http from 'node:http';
import {RatingService, DEFAULT_RETENTION_MS, isValidSecret} from './rating-service.js';
import {FixedWindowRateLimiter, clientAddress, normalizeOrigins, tokenMatches} from './security.js';
import {HttpError, MAX_BODY_BYTES, validateItemId, validateVotePayload} from './validation.js';
import {serveStatic} from './static.js';

const DEFAULT_LIMITS = {
  read: {limit: 120, windowMs: 60_000},
  voteIp: {limit: 30, windowMs: 10 * 60_000},
  voteIdentity: {limit: 20, windowMs: 10 * 60_000},
};

export function createRatingApp(options) {
  const {
    dbPath,
    hmacSecret,
    adminToken,
    allowedOrigins = [],
    publicOrigin,
    trustProxy = false,
    retentionMs = DEFAULT_RETENTION_MS,
    now = () => Date.now(),
    service: providedService,
    staticDir,
    widgetDir,
    rateLimits = {},
    maxItems,
    maxRetainedRecords,
  } = options;
  if (!isValidSecret(hmacSecret)) throw new TypeError('hmacSecret must contain at least 32 bytes.');
  if (!isValidSecret(adminToken)) throw new TypeError('adminToken must contain at least 32 bytes.');
  const origins = new Set(normalizeOrigins(allowedOrigins));
  const expectedPublicOrigin = publicOrigin ? normalizeOrigins([publicOrigin])[0] : null;
  const service = providedService ?? new RatingService({dbPath, hmacSecret, retentionMs, now, maxItems, maxRetainedRecords});
  const limits = {
    read: {...DEFAULT_LIMITS.read, ...rateLimits.read},
    voteIp: {...DEFAULT_LIMITS.voteIp, ...rateLimits.voteIp},
    voteIdentity: {...DEFAULT_LIMITS.voteIdentity, ...rateLimits.voteIdentity},
  };
  const readLimiter = new FixedWindowRateLimiter({now});
  const voteLimiter = new FixedWindowRateLimiter({now});

  function sameOrigin(req, origin) {
    if (expectedPublicOrigin) return origin === expectedPublicOrigin;
    const forwardedProtocol = trustProxy ? req.headers['x-forwarded-proto']?.split(',')[0].trim() : null;
    const protocol = forwardedProtocol || (req.socket.encrypted ? 'https' : 'http');
    return origin === `${protocol}://${req.headers.host}`;
  }

  function originAllowed(req, origin, admin = false) {
    if (typeof origin !== 'string' || origin === 'null') return false;
    if (sameOrigin(req, origin)) return true;
    return !admin && origins.has(origin);
  }

  function setCommonHeaders(req, res, pathname) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    const origin = req.headers.origin;
    if (origin !== undefined) {
      const admin = pathname.startsWith('/api/v1/admin/');
      if (!originAllowed(req, origin, admin)) {
        throw new HttpError(403, 'origin_not_allowed', 'This origin is not allowed.');
      }
      if (!admin) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Expose-Headers', 'Retry-After, RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset, Idempotency-Replayed');
        res.setHeader('Vary', 'Origin');
      }
    }
  }

  function sendJson(req, res, status, body, headers = {}) {
    if (res.headersSent) return;
    const serialized = Buffer.from(JSON.stringify(body));
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Length', serialized.length);
    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
    res.end(req.method === 'HEAD' ? undefined : serialized);
  }

  function applyLimit(res, result) {
    res.setHeader('RateLimit-Limit', String(result.limit));
    res.setHeader('RateLimit-Remaining', String(result.remaining));
    if (result.resetAt) res.setHeader('RateLimit-Reset', String(Math.ceil(result.resetAt / 1000)));
    if (!result.allowed) {
      throw new HttpError(429, 'rate_limited', 'Too many requests. Retry after the indicated delay.', {
        'Retry-After': String(result.retryAfter),
      });
    }
  }

  function authorizeAdmin(req) {
    const authorization = req.headers.authorization;
    const received = typeof authorization === 'string' && authorization.startsWith('Bearer ')
      ? authorization.slice(7)
      : '';
    if (!tokenMatches(received, adminToken)) {
      throw new HttpError(401, 'unauthorized', 'A valid admin bearer token is required.', {
        'WWW-Authenticate': 'Bearer',
      });
    }
  }

  async function readJson(req) {
    const contentType = req.headers['content-type'];
    if (typeof contentType !== 'string' || !/^application\/json(?:\s*;\s*charset\s*=\s*"?utf-8"?)?$/i.test(contentType.trim())) {
      throw new HttpError(415, 'unsupported_media_type', 'Content-Type must be application/json with UTF-8 encoding.');
    }
    const declared = Number(req.headers['content-length'] ?? 0);
    if (declared > MAX_BODY_BYTES) {
      throw new HttpError(413, 'body_too_large', `JSON body exceeds ${MAX_BODY_BYTES} bytes.`, {Connection: 'close'});
    }

    const buffer = await new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      let settled = false;
      req.on('data', (chunk) => {
        if (settled) return;
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          settled = true;
          reject(new HttpError(413, 'body_too_large', `JSON body exceeds ${MAX_BODY_BYTES} bytes.`, {Connection: 'close'}));
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (!settled) {
          settled = true;
          resolve(Buffer.concat(chunks));
        }
      });
      req.on('error', (error) => {
        if (!settled) {
          settled = true;
          reject(error);
        }
      });
    });

    try {
      const text = new TextDecoder('utf-8', {fatal: true}).decode(buffer);
      return JSON.parse(text);
    } catch {
      throw new HttpError(400, 'invalid_json', 'The request body is not valid UTF-8 JSON.');
    }
  }

  async function storage(operation) {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(503, 'storage_unavailable', 'The rating store is temporarily unavailable.', {
        'Retry-After': '5',
      });
    }
  }

  async function handleApi(req, res, url) {
    const {pathname} = url;
    if (pathname === '/healthz') {
      if (req.method !== 'GET') throw new HttpError(405, 'method_not_allowed', 'Method not allowed.', {Allow: 'GET'});
      await storage(() => service.health());
      sendJson(req, res, 200, {status: 'ok'});
      return;
    }

    if (pathname === '/api/v1/ratings') {
      if (req.method === 'OPTIONS') {
        if (!req.headers.origin) throw new HttpError(400, 'origin_required', 'Origin is required for preflight.');
        res.statusCode = 204;
        res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        res.setHeader('Access-Control-Max-Age', '600');
        res.end();
        return;
      }
      if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'Method not allowed.', {Allow: 'POST, OPTIONS'});
      const ipKey = service.key('rate-ip', clientAddress(req, trustProxy));
      applyLimit(res, voteLimiter.check(`ip:${ipKey}`, limits.voteIp.limit, limits.voteIp.windowMs));
      const payload = validateVotePayload(await readJson(req));
      const identityKey = service.voterKey(payload);
      applyLimit(res, voteLimiter.check(`identity:${identityKey}`, limits.voteIdentity.limit, limits.voteIdentity.windowMs));
      const result = await storage(() => service.submit(payload));
      sendJson(req, res, result.status, result.response, {
        'Idempotency-Replayed': String(result.response.replayed),
      });
      return;
    }

    const publicMatch = /^\/api\/v1\/ratings\/([^/]+)$/.exec(pathname);
    if (publicMatch) {
      if (req.method === 'OPTIONS') {
        if (!req.headers.origin) throw new HttpError(400, 'origin_required', 'Origin is required for preflight.');
        res.statusCode = 204;
        res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        res.setHeader('Access-Control-Max-Age', '600');
        res.end();
        return;
      }
      if (req.method !== 'GET') throw new HttpError(405, 'method_not_allowed', 'Method not allowed.', {Allow: 'GET, OPTIONS'});
      const itemId = validateItemId(decodeURIComponent(publicMatch[1]));
      const ipKey = service.key('rate-ip', clientAddress(req, trustProxy));
      applyLimit(res, readLimiter.check(`read:${ipKey}`, limits.read.limit, limits.read.windowMs));
      const aggregate = await storage(() => service.getAggregate(itemId));
      sendJson(req, res, 200, aggregate);
      return;
    }

    if (pathname === '/api/v1/admin/purge-expired') {
      authorizeAdmin(req);
      if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'Method not allowed.', {Allow: 'POST'});
      const result = await storage(() => service.purgeExpired());
      sendJson(req, res, 200, result);
      return;
    }

    const adminMatch = /^\/api\/v1\/admin\/ratings\/([^/]+)$/.exec(pathname);
    if (adminMatch) {
      authorizeAdmin(req);
      if (req.method !== 'DELETE') throw new HttpError(405, 'method_not_allowed', 'Method not allowed.', {Allow: 'DELETE'});
      const itemId = validateItemId(decodeURIComponent(adminMatch[1]));
      const deleted = await storage(() => service.deleteItem(itemId));
      if (!deleted) throw new HttpError(404, 'not_found', 'Rating item not found.');
      res.statusCode = 204;
      res.end();
      return;
    }

    throw new HttpError(404, 'not_found', 'Not found.');
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!req.url || req.url.length > 2048) throw new HttpError(414, 'uri_too_long', 'Request URI is too long.');
      const url = new URL(req.url, 'http://localhost');
      setCommonHeaders(req, res, url.pathname);
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
      if (url.pathname.startsWith('/api/') || url.pathname === '/healthz') {
        await handleApi(req, res, url);
      } else if (staticDir) {
        await serveStatic(req, res, url.pathname, {staticDir, widgetDir});
      } else {
        throw new HttpError(404, 'not_found', 'Not found.');
      }
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error instanceof HttpError) {
        sendJson(req, res, error.status, {error: {code: error.code, message: error.message}}, error.headers);
      } else if (error instanceof URIError) {
        sendJson(req, res, 400, {error: {code: 'invalid_path', message: 'Invalid URL encoding.'}});
      } else {
        sendJson(req, res, 500, {error: {code: 'internal_error', message: 'The request could not be completed.'}});
      }
      if (error instanceof HttpError && error.headers.Connection === 'close') {
        res.once('finish', () => req.socket.end());
      }
    }
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  server.maxRequestsPerSocket = 100;
  server.on('clientError', (error, socket) => {
    if (!socket.writable) return;
    const status = error.code === 'HPE_HEADER_OVERFLOW' ? 431 : 400;
    socket.end(`HTTP/1.1 ${status} Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  });

  return {
    server,
    service,
    async listen(port = 0, host = '127.0.0.1') {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          resolve();
        });
      });
      return server.address();
    },
    async close() {
      readLimiter.close();
      voteLimiter.close();
      if (server.listening) {
        const closed = new Promise((resolve) => server.close(resolve));
        server.closeAllConnections();
        await closed;
      }
      service.close();
    },
  };
}
