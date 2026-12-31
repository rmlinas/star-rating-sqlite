import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {createRatingApp} from './app.js';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const {values} = parseArgs({
  options: {
    host: {type: 'string', default: '127.0.0.1'},
    port: {type: 'string', default: process.env.RATING_DEMO_PORT ?? '4173'},
    'db-path': {type: 'string', default: process.env.RATING_DEMO_DB_PATH ?? path.join(packageRoot, '.data/demo.sqlite')},
  },
});
if (!['127.0.0.1', 'localhost', '::1'].includes(values.host)) {
  throw new TypeError('The synthetic demo only listens on loopback.');
}
const port = Number(values.port);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new TypeError('Invalid port.');

const dataDir = path.dirname(path.resolve(values['db-path']));
fs.mkdirSync(dataDir, {recursive: true, mode: 0o700});
function localSecret(name) {
  const filename = path.join(dataDir, name);
  try {
    return fs.readFileSync(filename, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const value = crypto.randomBytes(48).toString('base64url');
    fs.writeFileSync(filename, value, {mode: 0o600, flag: 'wx'});
    return value;
  }
}

const app = createRatingApp({
  dbPath: values['db-path'],
  hmacSecret: localSecret('demo-hmac-secret'),
  adminToken: localSecret('demo-admin-token'),
  staticDir: path.join(packageRoot, 'demo/dist'),
  widgetDir: path.join(packageRoot, 'dist'),
});

function seed(itemId, votes) {
  if (app.service.getAggregate(itemId).count > 0) return;
  votes.forEach((vote, index) => {
    app.service.submit({
      itemId,
      vote,
      voterId: `synthetic-${itemId}-voter-${index + 1}`,
      submissionId: `synthetic-${itemId}-submission-${index + 1}`,
    });
  });
}
seed('demo-article', [5, 4, 5, 3, 4]);
seed('demo-product', [5, 5, 4]);

const address = await app.listen(port, values.host);
console.log(`Synthetic Star Rating demo: http://${values.host}:${address.port}`);
console.log('All demo ratings are synthetic; no production service is contacted.');

async function shutdown() {
  await app.close();
  process.exitCode = 0;
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
