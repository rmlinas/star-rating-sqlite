# Integration guide

## 1. Choose stable item IDs

Use the CMS's persistent entity ID, not a mutable title or a URL that changes when the title changes. IDs must match:

```text
^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$
```

Examples: `article-123`, `product:42`, `document_2026.04`. Do not put email addresses, names, free-text titles, session IDs, or other personal data in an item ID. The ID is intentionally present in public aggregate responses and URLs.

If several sites share one API database and must not share aggregates, include a non-sensitive site code in the item ID, such as `site-a:article-123`.

## 2. Deploy the API

1. Provision Node.js 22.12+ and persistent disk for SQLite.
2. Generate independent HMAC and admin secrets with at least 32 random bytes each. Store them in a secret manager.
3. Set `RATING_DB_PATH` on persistent storage and back it up using a SQLite-aware method.
4. Set `RATING_ALLOWED_ORIGINS` to exact HTTPS site origins. Do not use wildcard CORS.
5. Set `RATING_PUBLIC_ORIGIN` to the canonical external API origin when using a reverse proxy.
6. Enable `RATING_TRUST_PROXY` only if the proxy reliably overwrites forwarding headers.
7. Terminate HTTPS at the proxy, forward to a loopback/private listener, and configure body/timeout limits at the proxy as defense in depth.
8. Schedule `POST /api/v1/admin/purge-expired` until it returns `complete: true`.
9. Size the configurable item and retained-record quotas for your catalogue and traffic. Retired IDs are permanent; use a different versioned ID when intentionally republishing an item. Quotas bound logical rows, not disk usage; monitor database/WAL storage.

The admin token must never appear in HTML, JavaScript, a public repository, or browser developer tools.

## 3A. Plain HTML or another CMS

Copy `dist/star-rating.js` into the CMS theme's static assets:

```html
<script src="/assets/star-rating.js" defer></script>
<star-rating
  api-url="https://ratings.example.com/api/v1/ratings"
  item-id="article-123"
  label="Rate this article"
  identity-storage="local"
  identity-ttl-days="30">
</star-rating>
```

The script self-registers the element. For an ES module, use `dist/star-rating.esm.js` or the package import:

```js
import 'star-rating-sqlite';
```

Listen for the result without reading browser identity records:

```js
const widget = document.querySelector('star-rating');
widget.addEventListener('rating-success', (event) => {
  const {itemId, count, average, vote} = event.detail;
  console.log({itemId, count, average, vote});
});
widget.addEventListener('rating-error', (event) => {
  console.error(event.detail.code);
});
```

Use `read-only` to display only the aggregate. Use `identity-storage="session"` for tab-scoped identity or `"memory"` to disable browser persistence. Lower persistence makes duplicate prevention easier to bypass; explain the chosen behavior to users.

## 3B. React

Install the package and React 18+:

```bash
npm install star-rating-sqlite react
```

```jsx
import {StarRating} from 'star-rating-sqlite/react';

export function ProductRating({productId}) {
  return (
    <StarRating
      apiUrl="https://ratings.example.com/api/v1/ratings"
      itemId={`product:${productId}`}
      label="Rate this product"
      onSuccess={({count, average}) => console.log({count, average})}
      onError={({code}) => console.error(code)}
    />
  );
}
```

The adapter forwards custom-element attributes and listens for the same events. It does not need a separate API client.

## 3C. Custom server-side or non-browser client

Generate a random voter identity per item and a fresh submission ID per intended action. UUIDs generated with a cryptographic RNG are suitable. Persist both before the first POST so a timeout can be retried safely.

```json
{
  "itemId": "article-123",
  "vote": 4,
  "voterId": "replace-with-a-random-per-item-id",
  "submissionId": "replace-with-a-random-action-id",
  "website": ""
}
```

Do not derive voter IDs from raw email addresses, usernames, raw IP addresses, or a global cross-site identifier. Do not reuse one submission ID for a new vote action. See [API retry policy](API.md#retry-policy-for-custom-clients).

## 4. Privacy and consent checklist

- Link a privacy notice explaining the random per-item identifier, last-vote/pending-retry storage, TTL, and server retention.
- Align `identity-ttl-days` with `RATING_RETENTION_DAYS`.
- Offer `session` or `memory` mode where appropriate; provide a way to clear site data.
- Remember that all-time aggregates remain after individual-record purge. Assess aggregate privacy and erasure requirements for your jurisdiction.
- Do not add advertising, analytics, fingerprinting, or third-party calls to the widget. It contacts only the configured API URL.
- Use HTTPS everywhere outside loopback development.

## 5. Accessibility checklist

- Keep the visible `label` meaningful and unique within the page.
- Do not remove the native radio inputs, focus styles, or explicit submit button.
- Test with keyboard only: Tab enters the group, arrow keys change the selection, Tab reaches Submit, and Enter/Space submits.
- Test touch at 320px width and with 200% zoom.
- Test loading, empty, success, validation error, provider error, and retry states with a screen reader.
- Automated axe checks are included, but manual VoiceOver/NVDA/JAWS and Firefox/WebKit checks remain integration responsibilities.

## 6. Production abuse and operations checklist

- Tune proxy and application rate limits to the site's risk level.
- Add stronger anti-bot controls only after a separate privacy review; the included honeypot and rate limits are baseline controls.
- Monitor aggregate storage failures without logging voter IDs, submission IDs, raw IPs, or admin tokens.
- Rotate secrets with a documented migration plan. HMAC rotation makes old individual identities unrecognizable.
- Use one SQLite writer or move to a shared transactional provider before adding application instances. The included rate limiter is process-local.
- Test restores, retention purge, admin deletion, and clean package installation in a staging environment before production.
