import {test, expect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {choose, rating, submit} from './helpers.js';

test('empty, loading, submit, repeat, and update states are server-authoritative', async ({page}) => {
  const posts = [];
  page.on('request', (request) => {
    if (request.method() === 'POST') posts.push(request);
  });
  await page.route('**/api/v1/ratings/e2e-basic', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    await route.continue();
  });
  await page.goto('/?item=e2e-basic&product=e2e-basic-product', {waitUntil: 'domcontentloaded'});
  const widget = rating(page);
  await expect(widget.locator('.summary')).toHaveText('Loading ratings…');
  await expect(widget.locator('.summary')).toHaveText('No ratings yet. Be the first to rate.');
  await choose(widget, 5);
  await expect(widget.locator('.summary')).toHaveText('No ratings yet. Be the first to rate.');
  expect(posts).toHaveLength(0);
  await submit(widget);
  await expect(widget.locator('.summary')).toHaveText('Average 5.00 out of 5 · 1 rating');
  await expect(widget.locator('.message')).toHaveText('Your rating was saved.');
  expect(posts).toHaveLength(1);

  await page.reload();
  await expect(widget.locator('.summary')).toHaveText('Average 5.00 out of 5 · 1 rating');
  await expect(widget.locator('input[value="5"]')).toBeChecked();
  await expect(widget.locator('button[type="submit"]')).toHaveText('Update rating');
  expect(posts).toHaveLength(1);
  await submit(widget);
  await expect(widget.locator('.message')).toHaveText('Your rating was already saved.');
  await expect(widget.locator('.summary')).toHaveText('Average 5.00 out of 5 · 1 rating');
  await choose(widget, 2);
  await submit(widget);
  await expect(widget.locator('.summary')).toHaveText('Average 2.00 out of 5 · 1 rating');
  await expect(page.locator('.confirmation')).toContainText('Server confirmed: Article · 1 ratings · average 2.00 · your vote 2/5.');
});

test('native radio keyboard interaction and Enter submit work without a mouse', async ({page}) => {
  await page.goto('/?item=e2e-keyboard&product=e2e-keyboard-product');
  const widget = rating(page);
  const first = widget.getByRole('radio', {name: '1 out of 5 stars'});
  await first.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(widget.locator('input[value="4"]')).toBeChecked();
  await page.keyboard.press('Tab');
  await expect(widget.locator('button[type="submit"]')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(widget.locator('.summary')).toHaveText('Average 4.00 out of 5 · 1 rating');
});

test('a new browser identity adds a vote while the original identity can update', async ({page, browser}) => {
  await page.goto('/?item=e2e-identities&product=e2e-identities-product');
  const firstWidget = rating(page);
  await choose(firstWidget, 5);
  await submit(firstWidget);
  await expect(firstWidget.locator('.summary')).toHaveText('Average 5.00 out of 5 · 1 rating');

  const otherContext = await browser.newContext();
  const otherPage = await otherContext.newPage();
  await otherPage.goto('/?item=e2e-identities&product=e2e-other-product');
  const otherWidget = rating(otherPage);
  await choose(otherWidget, 1);
  await submit(otherWidget);
  await expect(otherWidget.locator('.summary')).toHaveText('Average 3.00 out of 5 · 2 ratings');
  await otherContext.close();

  await choose(firstWidget, 4);
  await submit(firstWidget);
  await expect(firstWidget.locator('.summary')).toHaveText('Average 2.50 out of 5 · 2 ratings');
});

test('mobile touch targets are usable and the layout does not overflow', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await page.goto('/?item=e2e-mobile&product=e2e-mobile-product');
  const widget = rating(page);
  await widget.locator('label').nth(3).tap();
  await widget.locator('button[type="submit"]').tap();
  await expect(widget.locator('.summary')).toHaveText('Average 4.00 out of 5 · 1 rating');
  const dimensions = await page.evaluate(() => ({scroll: document.documentElement.scrollWidth, viewport: window.innerWidth}));
  assertLayout(dimensions);
  for (const box of await widget.locator('label').evaluateAll((labels) => labels.map((label) => {
    const rect = label.getBoundingClientRect();
    return {width: rect.width, height: rect.height};
  }))) {
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
});

function assertLayout({scroll, viewport}) {
  expect(scroll).toBeLessThanOrEqual(viewport);
}

test('plain HTML uses the same component and renders HTML-like labels as text', async ({page}) => {
  await page.goto('/plain.html?item=e2e-plain');
  const widget = rating(page);
  await expect(widget.locator('.summary')).toHaveText('No ratings yet. Be the first to rate.');
  const unsafeLabel = '<img src=x onerror="window.__ratingXss=true">';
  await widget.evaluate((node, label) => node.setAttribute('label', label), unsafeLabel);
  await expect(widget.locator('legend')).toHaveText(unsafeLabel);
  expect(await widget.locator('img').count()).toBe(0);
  expect(await page.evaluate(() => window.__ratingXss)).toBeUndefined();
  await choose(widget, 3);
  await submit(widget);
  await expect(page.locator('#plain-confirmation')).toHaveText('Server confirmed 1 ratings, average 3.00; your vote is 3/5.');
});

test('invalid 2xx provider responses retry with the identical submission', async ({page}) => {
  const bodies = [];
  let attempts = 0;
  await page.route('**/api/v1/ratings', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    attempts += 1;
    bodies.push(route.request().postDataJSON());
    if (attempts <= 2) {
      return route.fulfill({status: 200, contentType: 'application/json', body: '{}'});
    }
    return route.continue();
  });
  await page.goto('/?item=e2e-retry-valid&product=e2e-retry-valid-product');
  const widget = rating(page);
  await choose(widget, 4);
  await submit(widget);
  await expect(widget.locator('.summary')).toHaveText('Average 4.00 out of 5 · 1 rating');
  expect(attempts).toBe(3);
  expect(new Set(bodies.map((body) => body.submissionId)).size).toBe(1);
});

test('429 Retry-After is honored before a same-submission recovery', async ({page}) => {
  const bodies = [];
  let attempts = 0;
  await page.route('**/api/v1/ratings', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    attempts += 1;
    bodies.push(route.request().postDataJSON());
    if (attempts === 1) {
      return route.fulfill({
        status: 429,
        contentType: 'application/json',
        headers: {'Retry-After': '1'},
        body: JSON.stringify({error: {code: 'rate_limited', message: 'Synthetic rate limit.'}}),
      });
    }
    return route.continue();
  });
  await page.goto('/?item=e2e-rate-retry&product=e2e-rate-retry-product');
  const widget = rating(page);
  await choose(widget, 2);
  const started = Date.now();
  await submit(widget);
  await expect(widget.locator('.summary')).toHaveText('Average 2.00 out of 5 · 1 rating');
  expect(Date.now() - started).toBeGreaterThanOrEqual(900);
  expect(attempts).toBe(2);
  expect(new Set(bodies.map((body) => body.submissionId)).size).toBe(1);
});

test('persistent provider failure preserves aggregate and manual Retry reuses submissionId', async ({page}) => {
  const bodies = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/ratings') {
      bodies.push(request.postDataJSON());
    }
  });
  await page.route('**/api/v1/ratings', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    return route.fulfill({
      status: 503,
      contentType: 'application/json',
      headers: {'Retry-After': '0'},
      body: JSON.stringify({error: {code: 'storage_unavailable', message: 'Synthetic provider failure.'}}),
    });
  });
  await page.goto('/?item=e2e-provider-failure&product=e2e-provider-failure-product');
  const widget = rating(page);
  await choose(widget, 5);
  await submit(widget);
  await expect(widget.locator('button[type="submit"]')).toHaveText('Retry', {timeout: 15_000});
  await expect(widget.locator('.message')).toContainText('not confirmed');
  await expect(widget.locator('.summary')).toHaveText('No ratings yet. Be the first to rate.');
  expect(bodies).toHaveLength(3);

  await page.unroute('**/api/v1/ratings');
  await submit(widget);
  await expect(widget.locator('.summary')).toHaveText('Average 5.00 out of 5 · 1 rating');
  expect(bodies).toHaveLength(4);
  expect(new Set(bodies.map((body) => body.submissionId)).size).toBe(1);
});

test('changing item-id invalidates an in-flight submission from the previous item', async ({page}) => {
  await page.goto('/?item=e2e-stale-a&product=e2e-stale-product');
  const widget = rating(page);
  await expect(widget.locator('.summary')).toHaveText('No ratings yet. Be the first to rate.');
  await page.route('**/api/v1/ratings', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await new Promise((resolve) => setTimeout(resolve, 500));
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({itemId: 'e2e-stale-a', count: 1, average: 5, vote: 5, changed: true, replayed: false}),
    });
  });
  await choose(widget, 5);
  const postStarted = page.waitForRequest((request) => request.method() === 'POST');
  await submit(widget);
  await postStarted;
  await widget.evaluate((node) => node.setAttribute('item-id', 'e2e-stale-b'));
  await expect(widget.locator('.summary')).toHaveText('No ratings yet. Be the first to rate.');
  await page.waitForTimeout(650);
  await expect(widget.locator('.summary')).toHaveText('No ratings yet. Be the first to rate.');
  await expect(widget.locator('input[value="5"]')).not.toBeChecked();
});

test('anonymous identities are per item and voting sets no cookies', async ({page}) => {
  await page.goto('/?item=e2e-privacy-a&product=e2e-privacy-b');
  const first = rating(page, 0);
  const second = rating(page, 1);
  await choose(first, 4);
  await submit(first);
  await expect(first.locator('.message')).toHaveText('Your rating was saved.');
  await choose(second, 2);
  await submit(second);
  await expect(second.locator('.message')).toHaveText('Your rating was saved.');
  const records = await page.evaluate(() => Object.keys(localStorage)
    .filter((key) => key.startsWith('star-rating:v1:'))
    .map((key) => JSON.parse(localStorage.getItem(key))));
  expect(records).toHaveLength(2);
  expect(records[0].voterId).not.toBe(records[1].voterId);
  expect(records.every((record) => record.pending === null)).toBe(true);
  expect(await page.context().cookies()).toHaveLength(0);
});

test('aggregate provider failures expose an error state without internal details', async ({page}) => {
  await page.route('**/api/v1/ratings/e2e-read-failure', (route) => route.fulfill({
    status: 503,
    contentType: 'application/json',
    body: JSON.stringify({error: {code: 'storage_unavailable', message: 'Synthetic read failure.'}}),
  }));
  await page.goto('/?item=e2e-read-failure&product=e2e-read-failure-product');
  const widget = rating(page);
  await expect(widget.locator('.summary')).toHaveText('Ratings are currently unavailable.');
  await expect(widget.locator('.message')).toContainText('Could not load ratings');
  await expect(widget.locator('.message')).not.toContainText('SQL');
});

test('React and plain HTML demos have no automated WCAG A/AA violations', async ({page}) => {
  await page.goto('/');
  const reactResults = await new AxeBuilder({page}).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(reactResults.violations).toEqual([]);
  await page.goto('/plain.html');
  const plainResults = await new AxeBuilder({page}).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(plainResults.violations).toEqual([]);
});
