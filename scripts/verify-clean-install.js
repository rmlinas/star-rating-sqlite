import {execFile} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const execute = promisify(execFile);
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'star-rating-clean-'));
const excluded = new Set(['.git', 'node_modules', '.data', 'dist', 'demo/dist', 'test-results', 'playwright-report']);
let succeeded = false;

async function run(command, args, cwd) {
  const {stdout, stderr} = await execute(command, args, {
    cwd,
    env: {...process.env, CI: '1'},
    maxBuffer: 20 * 1024 * 1024,
    timeout: 180_000,
  });
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
  return stdout;
}

async function copyTree(source, destination, relative = '') {
  await fs.mkdir(destination, {recursive: true});
  for (const entry of await fs.readdir(source, {withFileTypes: true})) {
    const child = relative ? `${relative}/${entry.name}` : entry.name;
    if (excluded.has(child) || child.endsWith('.tgz')) continue;
    const sourcePath = path.join(source, entry.name);
    const destinationPath = path.join(destination, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Symbolic link in candidate: ${child}`);
    if (entry.isDirectory()) await copyTree(sourcePath, destinationPath, child);
    else if (entry.isFile()) await fs.copyFile(sourcePath, destinationPath);
  }
}

try {
  const source = path.join(temporaryRoot, 'source');
  await copyTree(packageRoot, source);
  console.log('Clean source copy created; installing locked dependencies.');
  await run('npm', ['ci', '--no-audit', '--no-fund'], source);
  await run('npm', ['run', 'build'], source);
  await run('npm', ['run', 'test:unit'], source);
  await run('npm', ['run', 'test:e2e'], source);
  await run('npm', ['run', 'licenses'], source);
  await run('npm', ['run', 'verify:public'], source);
  const packOutput = await run('npm', ['pack', '--json', '--ignore-scripts'], source);
  const pack = JSON.parse(packOutput);
  const tarball = path.join(source, pack[0].filename);

  const consumer = path.join(temporaryRoot, 'consumer');
  await fs.mkdir(consumer, {recursive: true});
  await fs.writeFile(path.join(consumer, 'package.json'), JSON.stringify({name: 'clean-consumer', private: true, type: 'module'}, null, 2));
  await run('npm', ['install', '--prefix', consumer, '--no-audit', '--no-fund', tarball], consumer);
  await fs.writeFile(path.join(consumer, 'smoke.mjs'), `
import 'star-rating-sqlite';
import {createRatingApp} from 'star-rating-sqlite/server';
const app = createRatingApp({
  dbPath: new URL('./smoke.sqlite', import.meta.url).pathname,
  hmacSecret: 'clean-install-test-hmac-secret-32-bytes',
  adminToken: 'clean-install-test-admin-token-32-bytes',
});
await app.listen(0, '127.0.0.1');
const address = app.server.address();
const base = 'http://127.0.0.1:' + address.port;
const payload = {itemId: 'clean-install', vote: 5, voterId: 'clean_install_voter_123', submissionId: 'clean_install_submission_1'};
const post = async () => fetch(base + '/api/v1/ratings', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload)});
const created = await post();
if (created.status !== 201) throw new Error('Packed API create failed: ' + created.status);
const replay = await post();
if (replay.status !== 201 || !(await replay.json()).replayed) throw new Error('Packed API replay failed.');
const aggregate = await (await fetch(base + '/api/v1/ratings/clean-install')).json();
if (aggregate.count !== 1 || aggregate.average !== 5) throw new Error('Packed API aggregate failed.');
await app.close();
console.log('Packed artifact import, persistence, API, and idempotent replay smoke passed.');
`);
  await run(process.execPath, [path.join(consumer, 'smoke.mjs')], consumer);
  succeeded = true;
  console.log('Clean source and packed-consumer verification passed.');
} finally {
  if (succeeded) await fs.rm(temporaryRoot, {recursive: true, force: true});
  else console.error(`Clean verification artifacts retained at ${temporaryRoot}`);
}
