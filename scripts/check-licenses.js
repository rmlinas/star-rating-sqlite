import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const allowed = new Set(['0BSD', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'CC0-1.0', 'ISC', 'MIT']);

function licenseAllowed(value) {
  let expression = value.trim();
  if (expression.startsWith('(') && expression.endsWith(')')) expression = expression.slice(1, -1).trim();
  const alternatives = expression.split(/\s+OR\s+/i);
  if (alternatives.length > 1) return alternatives.some(licenseAllowed);
  const requirements = expression.split(/\s+AND\s+/i);
  if (requirements.length > 1) return requirements.every(licenseAllowed);
  return allowed.has(expression);
}

const output = execFileSync('npm', ['ls', '--omit=dev', '--all', '--parseable'], {cwd: root, encoding: 'utf8'});
const packagePaths = [...new Set(output.trim().split('\n').filter(Boolean))].sort();
const rows = [];
const rejected = [];
for (const packagePath of packagePaths) {
  if (path.resolve(packagePath) === root) continue;
  const manifestPath = path.join(packagePath, 'package.json');
  if (!fs.existsSync(manifestPath)) continue;
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const license = typeof manifest.license === 'object' ? manifest.license.type : manifest.license;
  const value = Array.isArray(license) ? license.join(' OR ') : license || 'UNKNOWN';
  rows.push({name: manifest.name, version: manifest.version, license: value});
  if (!licenseAllowed(value)) rejected.push(`${manifest.name}@${manifest.version}: ${value}`);
}
rows.sort((left, right) => left.name.localeCompare(right.name));
const report = [
  '# Production dependency license review',
  '',
  'Generated from the locked tree with `npm ls --omit=dev --all --parseable`.',
  'Allowed identifiers: 0BSD, Apache-2.0, BSD-2-Clause, BSD-3-Clause, CC0-1.0, ISC, MIT.',
  'For OR expressions, at least one option must be allowed; every AND requirement must be allowed.',
  'Installed dependency packages retain their original license texts.',
  '',
  '| Package | Version | License |',
  '|---|---:|---|',
  ...rows.map((row) => `| ${row.name} | ${row.version} | ${row.license} |`),
  '',
].join('\n');
fs.writeFileSync(path.join(root, 'docs/DEPENDENCY-LICENSES.md'), report);
console.log(report);
if (rejected.length > 0) {
  console.error(`License review failed:\n${rejected.join('\n')}`);
  process.exitCode = 1;
} else {
  console.log(`License review passed for ${rows.length} production packages.`);
}
