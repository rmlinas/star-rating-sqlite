import {parseArgs} from 'node:util';
import {createRatingApp} from './app.js';

const {values} = parseArgs({
  options: {
    host: {type: 'string', default: process.env.RATING_HOST ?? '127.0.0.1'},
    port: {type: 'string', default: process.env.RATING_PORT ?? '8787'},
    'db-path': {type: 'string', default: process.env.RATING_DB_PATH},
  },
});
const port = Number(values.port);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new TypeError('Invalid port.');
if (!values['db-path']) throw new TypeError('RATING_DB_PATH or --db-path is required.');

const retentionDays = Number(process.env.RATING_RETENTION_DAYS ?? 30);
const app = createRatingApp({
  dbPath: values['db-path'],
  hmacSecret: process.env.RATING_HMAC_SECRET,
  adminToken: process.env.RATING_ADMIN_TOKEN,
  allowedOrigins: process.env.RATING_ALLOWED_ORIGINS?.split(',').filter(Boolean) ?? [],
  publicOrigin: process.env.RATING_PUBLIC_ORIGIN,
  trustProxy: process.env.RATING_TRUST_PROXY === 'true',
  retentionMs: retentionDays * 24 * 60 * 60 * 1000,
  maxItems: Number(process.env.RATING_MAX_ITEMS ?? 10000),
  maxRetainedRecords: Number(process.env.RATING_MAX_RETAINED_RECORDS ?? 250000),
});
const address = await app.listen(port, values.host);
console.log(`Star Rating API listening on http://${values.host}:${address.port}`);

async function shutdown() {
  await app.close();
  process.exitCode = 0;
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
