import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'star-rating-e2e-'));
process.env.RATING_DEMO_DB_PATH = path.join(directory, 'demo.sqlite');
process.env.RATING_DEMO_PORT = '4173';
process.once('exit', () => fs.rmSync(directory, {recursive: true, force: true}));
await import('../../src/server/demo-cli.js');
