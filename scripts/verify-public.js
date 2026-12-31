import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const excluded = new Set(['.git', 'node_modules', '.data', 'dist', 'demo/dist', 'test-results', 'playwright-report']);
const binary = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.woff2']);
const forbiddenFiles = new Set(['.php', '.sqlite', '.sqlite3', '.db', '.log', '.env', '.pem', '.key', '.p12', '.cookies']);
const forbiddenText = [
  new RegExp([
    ['grid', 'ors'].join(''),
    ['pus', 'lapis'].join(''),
    ['PRIVATE_REFERENCE_', 'DO_NOT_EXPORT'].join(''),
    ['oss-workbench', '/issues'].join(''),
    ['github.com/', 'rmlinas'].join(''),
  ].join('|'), 'i'),
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/,
  /\bAKIA[A-Z0-9]{16}\b/,
  /(?:password|passwd|api[_-]?key)\s*[:=]\s*['"][^'"]{8,}['"]/i,
  /RATING_(?:HMAC_SECRET|ADMIN_TOKEN)\s*=\s*(?!replace-with|["']?\$\()[^\s]+/,
  /new\s+mysqli\s*\(/i,
];
const required = [
  'README.md',
  'LICENSE',
  'NOTICE.md',
  'docs/API.md',
  'docs/INTEGRATION.md',
  'docs/SECURITY-PRIVACY.md',
  'docs/openapi.yaml',
  'docs/screenshots/demo-desktop.png',
  'docs/screenshots/demo-mobile.png',
  '.github/workflows/ci.yml',
];
const failures = [];
let scanned = 0;

for (const relative of required) {
  if (!fs.existsSync(path.join(root, relative))) failures.push(`Missing required file: ${relative}`);
}

function walk(directory, relative = '') {
  for (const entry of fs.readdirSync(directory, {withFileTypes: true})) {
    const child = relative ? `${relative}/${entry.name}` : entry.name;
    if (excluded.has(child)) continue;
    const absolute = path.join(root, child);
    if (entry.isSymbolicLink()) {
      failures.push(`Symbolic link is not allowed: ${child}`);
      continue;
    }
    if (entry.isDirectory()) {
      walk(absolute, child);
      continue;
    }
    if (!entry.isFile()) continue;
    const extension = path.extname(entry.name).toLowerCase();
    if (forbiddenFiles.has(extension) || entry.name === '.env') failures.push(`Forbidden artifact: ${child}`);
    const stat = fs.statSync(absolute);
    if (stat.size > 10 * 1024 * 1024) {
      failures.push(`File exceeds 10 MiB: ${child}`);
      continue;
    }
    if (binary.has(extension)) {
      if (extension === '.png' && stat.size > 0) {
        const signature = fs.readFileSync(absolute).subarray(0, 8).toString('hex');
        if (signature !== '89504e470d0a1a0a') failures.push(`Invalid PNG: ${child}`);
      }
      continue;
    }
    const text = fs.readFileSync(absolute, 'utf8');
    scanned += 1;
    forbiddenText.forEach((pattern, index) => {
      if (pattern.test(text)) failures.push(`Forbidden content pattern ${index + 1} in ${child}`);
    });
  }
}

walk(root);
if (failures.length > 0) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log(`Public candidate scan passed for ${scanned} text files and the required screenshot set.`);
