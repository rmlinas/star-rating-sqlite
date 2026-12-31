import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from '@playwright/test';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputDir = path.join(packageRoot, 'docs/screenshots');
const temporaryDir = await fs.mkdtemp(path.join(os.tmpdir(), 'star-rating-screenshots-'));
let child;
let browser;

async function startDemo() {
  child = spawn(process.execPath, [
    path.join(packageRoot, 'src/server/demo-cli.js'),
    '--port', '0',
    '--db-path', path.join(temporaryDir, 'demo.sqlite'),
  ], {cwd: packageRoot, stdio: ['ignore', 'pipe', 'pipe']});
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Demo startup timed out.')), 15_000);
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk.toString();
      const match = /Synthetic Star Rating demo: (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
      if (match) {
        clearTimeout(timeout);
        resolve(match[1]);
      }
    });
    child.stderr.on('data', (chunk) => process.stderr.write(chunk));
    child.once('error', reject);
    child.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Demo exited before startup with code ${code}.`));
    });
  });
}

async function stopDemo() {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGTERM');
  await exited;
}

async function ready(page, baseUrl) {
  await page.goto(baseUrl, {waitUntil: 'networkidle'});
  await page.waitForFunction(() => {
    const widgets = [...document.querySelectorAll('star-rating')];
    return widgets.length === 2 && widgets.every((widget) => widget.shadowRoot?.querySelector('.summary')?.textContent.startsWith('Average'));
  });
  await page.evaluate(() => document.fonts.ready);
}

try {
  await fs.mkdir(outputDir, {recursive: true});
  const baseUrl = await startDemo();
  browser = await chromium.launch({headless: true});
  const version = browser.version();

  const desktop = await browser.newPage({viewport: {width: 1440, height: 1100}, colorScheme: 'light'});
  await ready(desktop, baseUrl);
  await desktop.screenshot({path: path.join(outputDir, 'demo-desktop.png'), fullPage: true, animations: 'disabled'});
  const firstWidget = desktop.locator('star-rating').first();
  await firstWidget.getByRole('radio', {name: '1 out of 5 stars'}).focus();
  await desktop.keyboard.press('ArrowRight');
  await desktop.keyboard.press('ArrowRight');
  await desktop.keyboard.press('ArrowRight');
  await firstWidget.screenshot({path: path.join(outputDir, 'widget-keyboard.png'), animations: 'disabled'});
  await desktop.close();

  const mobileContext = await browser.newContext({
    viewport: {width: 390, height: 844},
    hasTouch: true,
    isMobile: true,
    colorScheme: 'light',
  });
  const mobile = await mobileContext.newPage();
  await ready(mobile, baseUrl);
  await mobile.screenshot({path: path.join(outputDir, 'demo-mobile.png'), fullPage: true, animations: 'disabled'});
  await mobileContext.close();

  const errorPage = await browser.newPage({viewport: {width: 1000, height: 800}, colorScheme: 'light'});
  await errorPage.route('**/api/v1/ratings', (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    return route.fulfill({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({error: {code: 'invalid_vote', message: 'Synthetic validation error for the screenshot.'}}),
    });
  });
  await errorPage.goto(`${baseUrl}/?item=screenshot-error&product=screenshot-error-product`, {waitUntil: 'networkidle'});
  const errorWidget = errorPage.locator('star-rating').first();
  await errorWidget.locator('label').nth(4).click();
  await errorWidget.locator('button[type="submit"]').click();
  await errorPage.waitForFunction(() => document.querySelector('star-rating')?.shadowRoot?.querySelector('.message')?.textContent.includes('Synthetic validation error'));
  await errorWidget.screenshot({path: path.join(outputDir, 'widget-error.png'), animations: 'disabled'});
  await errorPage.close();

  await fs.writeFile(path.join(outputDir, 'metadata.json'), `${JSON.stringify({
    capturedAt: new Date().toISOString(),
    browser: `Chromium ${version}`,
    syntheticDataOnly: true,
    loopbackOnly: true,
    images: [
      {file: 'demo-desktop.png', viewport: '1440x1100', state: 'seeded React demo'},
      {file: 'demo-mobile.png', viewport: '390x844', state: 'seeded React demo, touch context'},
      {file: 'widget-keyboard.png', viewport: 'desktop', state: 'native radio focus after three ArrowRight keys'},
      {file: 'widget-error.png', viewport: '1000x800', state: 'synthetic HTTP 400 provider response'},
    ],
  }, null, 2)}\n`);
  console.log('Captured four genuine Chromium screenshots with synthetic data.');
} finally {
  await browser?.close();
  await stopDemo();
  await fs.rm(temporaryDir, {recursive: true, force: true});
}
