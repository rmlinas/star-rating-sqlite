import crypto from 'node:crypto';

export class FixedWindowRateLimiter {
  constructor({now = () => Date.now(), maxKeys = 10_000} = {}) {
    this.now = now;
    this.maxKeys = maxKeys;
    this.buckets = new Map();
    this.cleanup = setInterval(() => this.removeExpired(), 60_000);
    this.cleanup.unref();
  }

  check(key, limit, windowMs) {
    const timestamp = this.now();
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= timestamp) {
      if (!bucket && this.buckets.size >= this.maxKeys) this.removeExpired();
      if (!bucket && this.buckets.size >= this.maxKeys) {
        return {allowed: false, limit, remaining: 0, retryAfter: Math.ceil(windowMs / 1000)};
      }
      bucket = {count: 0, resetAt: timestamp + windowMs};
      this.buckets.set(key, bucket);
    }
    bucket.count += 1;
    const allowed = bucket.count <= limit;
    return {
      allowed,
      limit,
      remaining: Math.max(0, limit - bucket.count),
      retryAfter: Math.max(1, Math.ceil((bucket.resetAt - timestamp) / 1000)),
      resetAt: bucket.resetAt,
    };
  }

  removeExpired() {
    const timestamp = this.now();
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= timestamp) this.buckets.delete(key);
    }
  }

  close() {
    clearInterval(this.cleanup);
    this.buckets.clear();
  }
}

export function tokenMatches(received, expected) {
  if (typeof received !== 'string' || typeof expected !== 'string') return false;
  const left = crypto.createHash('sha256').update(received).digest();
  const right = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(left, right);
}

export function clientAddress(req, trustProxy) {
  if (trustProxy) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.length > 0) {
      return forwarded.split(',')[0].trim().slice(0, 128);
    }
  }
  return req.socket.remoteAddress ?? 'unknown';
}

export function normalizeOrigins(origins) {
  return origins.map((origin) => {
    const url = new URL(origin);
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin || origin === 'null') {
      throw new TypeError(`Invalid exact origin: ${origin}`);
    }
    return origin;
  });
}
