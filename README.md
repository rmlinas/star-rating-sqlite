# Star Rating SQLite

A small, platform-neutral 1–5 star rating system for articles, products, and documents. It combines an embeddable web component, an optional React adapter, and a Node.js HTTP API with atomic SQLite persistence.

**Release status:** 0.1.0 candidate. Independent security, privacy, and accessibility review is recommended before production use.

## What is included

- Strict JSON integers from 1 through 5 and stable, validated item IDs.
- Atomic vote + aggregate updates in `IMMEDIATE` SQLite transactions.
- Idempotent retries, repeat-vote updates, and duplicate prevention per anonymous identity.
- Portable SQLite storage with WAL, busy handling, bounded caches, and admin deletion/purge controls.
- Per-item anonymous browser identities; no cookies, raw-IP responses, request logs, or cross-item identifier.
- Exact-origin CORS, same-origin admin boundaries, security headers, bounded bodies, and fixed-window rate limits.
- Native keyboard radio controls, touch-sized targets, screen-reader labels, live status/error messages, responsive and dark/forced-color styles.
- Real React and plain HTML demos using synthetic data only.
- OpenAPI contract, integration guide, unit/integration/multi-process/browser tests, dependency audits, and genuine Chromium screenshots.

## Screenshots

These images were captured from the running loopback demo in Chromium; all content and ratings are synthetic. See [`docs/screenshots/metadata.json`](docs/screenshots/metadata.json) for capture details.

### Desktop React demo

![Desktop React demo with synthetic article and product ratings](docs/screenshots/demo-desktop.png)

### Mobile layout

![Mobile React demo without horizontal overflow](docs/screenshots/demo-mobile.png)

### Keyboard focus and error states

![Fourth star selected with a visible keyboard focus ring](docs/screenshots/widget-keyboard.png)

![Synthetic provider error while the aggregate remains empty](docs/screenshots/widget-error.png)

## Stack rationale

The implementation favors a small integration surface over a framework:

- **Node.js 22.12+ and `node:http`** avoid a mandatory web framework.
- **`better-sqlite3`** is the only production library dependency and provides prepared statements plus real transactions.
- **A native custom element** works in plain HTML and other CMSs. React is an optional peer, not a requirement for the widget or API.
- **Vite, React, esbuild, Playwright, and axe** are development/demo tools only.

The design uses prepared statements and transactional aggregates rather than file-per-item read/modify/write cycles. It uses native radio inputs and an explicit submit action rather than clickable icon spans. No reference-application code, votes, configuration, credentials, branding, or history is included.

## Run the synthetic demo

The demo, build, and verification commands are for a source checkout. The packed npm artifact contains the runtime server, browser bundles, and documentation. Requirements: Node.js 22.12+ and npm.

```bash
npm ci
npm run demo
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173). The React demo is at `/`; the plain HTML demo is at `/plain.html`.

The demo command builds the widget and demo, listens only on loopback, creates `.data/demo.sqlite`, and generates local random demo secrets with mode `0600`. It seeds only the synthetic `demo-article` and `demo-product` items. It makes no production requests. `.data/` is gitignored; delete it to reset the demo.

To build without starting a server:

```bash
npm run build
```

Browser-ready files are written to `dist/`; the built demos are written to `demo/dist/`.

## Run the HTTP API

Use a secret manager rather than committing or logging secrets. Both secrets must contain at least 32 bytes and should be independent random values.

```bash
export RATING_HMAC_SECRET="$(openssl rand -base64 48)"
export RATING_ADMIN_TOKEN="$(openssl rand -base64 48)"
export RATING_DB_PATH "./data/ratings.sqlite"
export RATING_ALLOWED_ORIGINS "https://www.example.com"
npm start
```

The default listener is `127.0.0.1:8787`. Put the service behind an HTTPS reverse proxy in production. If the proxy sets `RATING_PUBLIC_ORIGIN`, use the exact external origin, for example `https://ratings.example.com`. Enable `RATING_TRUST_PROXY=true` only when a trusted proxy overwrites `X-Forwarded-For` and `X-Forwarded-Proto`; otherwise clients can spoof rate-limit keys.

Configuration variables:

| Variable | Default | Purpose |
|---|---|---|
| `RATING_HMAC_SECRET` | required | Keys voter, submission, request, and ephemeral IP hashes |
| `RATING_ADMIN_TOKEN` | required | Bearer token for admin routes; never expose it to browser code |
| `RATING_DB_PATH` | required | Persistent SQLite filename |
| `RATING_HOST` | `127.0.0.1` | Listener host |
| `RATING_PORT` | `8787` | Listener port |
| `RATING_ALLOWED_ORIGINS` | empty | Comma-separated exact cross-origin browser origins; no wildcard |
| `RATING_PUBLIC_ORIGIN` | request origin | Canonical same origin when deployed behind a proxy |
| `RATING_TRUST_PROXY` | `false` | Trust forwarding headers only from a trusted proxy |
| `RATING_RETENTION_DAYS` | `30` | Individual vote/submission retention; positive, no greater than 3650 days |
| `RATING_MAX_ITEMS` | `10000` | Maximum total live items and permanent deletion markers; integer 1–1,000,000 |
| `RATING_MAX_RETAINED_RECORDS` | `250000` | Maximum combined individual vote and submission rows; integer 2–5,000,000 |

See [`.env.example`](.env.example) for the variable shape. The CLI does not load `.env` automatically.

## Embed in plain HTML

Copy `dist/star-rating.js` to your static assets and load it with a normal script tag. It self-registers `<star-rating>`.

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

For an ES-module bundle, import `star-rating-sqlite` or load `dist/star-rating.esm.js` as a module. Cross-origin API reads and writes require the exact site origin in `RATING_ALLOWED_ORIGINS`.

### Attributes

| Attribute | Required | Meaning |
|---|---:|---|
| `api-url` | yes | Collection URL ending in `/api/v1/ratings`; relative same-origin URLs are allowed |
| `item-id` | yes | Stable ID matching `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$` |
| `label` | no | Visible legend; rendered with `textContent`, never HTML |
| `read-only` | no | Loads the aggregate but disables voting |
| `identity-storage` | no | `local` (default), `session`, or `memory` |
| `identity-ttl-days` | no | Browser identity TTL, integer 1–3650; default 30; align it with server retention |

The component emits `rating-success` and `rating-error` as bubbling, composed custom events. Success detail contains only `itemId`, `count`, `average`, and `vote`; error detail contains a non-sensitive error code.

## Embed in React

```jsx
import {StarRating} from 'star-rating-sqlite/react';

export function ArticleRating() {
  return (
    <StarRating
      apiUrl="https://ratings.example.com/api/v1/ratings"
      itemId="article-123"
      label="Rate this article"
      identityStorage="local"
      identityTtlDays={30}
      onSuccess={({count, average, vote}) => {
        console.log({count, average, vote});
      }}
      onError={({code}) => {
        console.error(code);
      }}
    />
  );
}
```

React 18 or newer is an optional peer dependency. The adapter uses the same custom element as plain HTML; it is not a second rating implementation.

For WordPress, Drupal, Astro, Rails, Django, or another CMS, the integration path is the same: serve the browser bundle, render the element with a stable CMS item ID, configure exact-origin API access, and link the privacy/retention notice. See [`docs/INTEGRATION.md`](docs/INTEGRATION.md) for custom clients and CMS checklists.

## HTTP API at a glance

```http
GET /api/v1/ratings/article-123
```

```json
{"itemId": "article-123", "count": 2, "average": 4.5}
```

```http
POST /api/v1/ratings
Content-Type: application/json
```

```json
{
  "itemId": "article-123",
  "vote": 5,
  "voterId": "a-random-per-item-identity-at-least-16-characters",
  "submissionId": "a-unique-retry-identity-at-least-8-characters",
  "website": ""
}
```

A successful response contains the server-authoritative aggregate and submission state:

```json
{
  "itemId": "article-123",
  "count": 3,
  "average": 4.67,
  "vote": 5,
  "changed": true,
  "replayed": false
}
```

The normative contract is [`docs/openapi.yaml`](docs/openapi.yaml), with examples and error details in [`docs/API.md`](docs/API.md).

## Repeat-vote, update, and retry model

| Situation | Result |
|---|---|
| New anonymous identity | `201`; count increases by one |
| Exact retry with the same item, voter, submission, and vote | Original status and original changed flag; current aggregate and current retained voter rating; `replayed: true`; no mutation |
| Same submission ID with a different vote | `409 idempotency_conflict`; no aggregate change |
| Same voter, new submission, same vote | `200`; `changed: false`; count and sum unchanged; identity expiry slides |
| Same voter, new submission, different vote | `200`; count unchanged; sum changes by new minus old vote |
| Concurrent different submissions for one voter | One vote row; count remains one; the last server-processed update wins |
| Expired individual records | May be purged; the all-time aggregate is not decremented |

Averages are rounded half-up to exactly two decimal places using integer arithmetic, avoiding binary floating-point boundary errors. Empty items return `count: 0` and `average: null`.

The widget stores a pending submission before its first request. Network errors, timeouts, 429/5xx responses, and invalid 2xx responses receive up to two automatic retries with the same body and `submissionId`. Permanent 4xx responses are not retried. After retries are exhausted, **Retry** reuses the pending submission; changing the selected vote creates a new submission. A pending submission can also resume after reload while its identity and server submission record remain within retention. The widget will not submit while the initial aggregate request is pending. A server-directed wait of more than five seconds defers a retry until the indicated time, including on reload. It never shortens a longer wait.

Idempotency is guaranteed only while the submission record is retained. Do not reuse submission IDs after retention expiry.

## Privacy, security, and abuse controls

- Voter and submission IDs are HMAC-SHA256 hashed with item scope before storage. Raw IDs are not written to vote/submission rows or stored response JSON.
- The browser generates independent random identities per API URL + item ID. There is no cross-item or cross-site tracking identifier and no cookie.
- Browser records contain the random voter ID, optional last vote, pending retry, and expiry. Default TTL is 30 days; `session` and `memory` modes are available.
- Individual server vote/submission records expire after the configured retention period. Aggregate count/sum are all-time until an admin deletes the item. Deleting permanently retires the non-personal item ID; later old retries or new votes cannot recreate it. Use a new versioned ID for a new item.
- IP addresses are used only to key in-memory fixed-window limiters, then HMAC-hashed. Buckets expire and the map is capped at 10,000 entries per limiter. The server does not emit request logs.
- Default limits: 120 reads/minute/IP, 30 vote requests/10 minutes/IP, and 20 vote requests/10 minutes/anonymous identity. Exceeding a limit returns `429` and `Retry-After`.
- JSON bodies are limited to 4096 bytes; URLs to 2048 characters; static files to 5 MiB; request/header/keep-alive timeouts and SQLite cache/journal sizes are bounded.
- CORS uses exact origins, never `*`. JSON content type and browser Origin checks provide CSRF friction; no ambient credentials are used. Admin routes allow only same-origin browser requests and a bearer token.
- The optional `website` field is a honeypot: non-empty values are rejected. This and rate limiting are basic abuse controls, not a complete bot-defense system.

Read the full data-retention and threat model in [`docs/SECURITY-PRIVACY.md`](docs/SECURITY-PRIVACY.md).

## Admin controls

```bash
curl -X POST \
  -H "Authorization: Bearer $RATING_ADMIN_TOKEN" \
  http://127.0.0.1:8787/api/v1/admin/purge-expired

curl -X DELETE \
  -H "Authorization: Bearer $RATING_ADMIN_TOKEN" \
  http://127.0.0.1:8787/api/v1/admin/ratings/article-123
```

Purge removes up to 500 expired vote rows and 500 expired submission rows per call and returns `complete`. Repeat until `complete: true`, or schedule repeated calls. Item deletion cascades individual records and removes the aggregate. A permanent tombstone prevents recreation; public reads return the empty aggregate and subsequent votes return 410. Use a new versioned item ID if the item is intentionally introduced again. Admin credentials must remain server-side.

## Verification

```bash
npm ci
npm run build
npx playwright install --with-deps chromium
npm run test:unit
npm run test:e2e
npm audit --omit=dev
npm audit
npm run licenses
npm run verify:public
npm run verify:clean
```

`verify:clean` repeats clean-source installation, build, unit and browser tests, then installs the actual packed artifact into a separate consumer and smoke-tests import, persistence, API creation, and idempotent replay. It requires the Playwright browser to be installed first.

The test matrix and latest recorded evidence are in [`docs/TESTING.md`](docs/TESTING.md) and [`docs/VERIFICATION.md`](docs/VERIFICATION.md). The production dependency license report is [`docs/DEPENDENCY-LICENSES.md`](docs/DEPENDENCY-LICENSES.md).

## Project map

```text
src/server/          HTTP API, validation, SQLite store, security, CLI
src/widget/          Custom element, styles, React adapter
demo/                React and plain HTML synthetic demos
scripts/             Build, screenshots, license/public/clean-install checks
tests/               Node tests, multi-process workers, Playwright E2E
docs/                API, OpenAPI, integration, privacy, verification, screenshots
.github/workflows/   Candidate-root CI workflow
```

## Known limits

- SQLite has one writer at a time. Multi-process writes to one database are tested, but high-write horizontal scaling needs a different storage provider.
- Rate-limit buckets are per Node.js process, not globally distributed. Use a single writer or add a shared limiter when running multiple instances.
- The server does not terminate TLS itself. Deployment still needs HTTPS, proxy hardening, backups, monitoring, and secret rotation procedures.
- Anonymous identities discourage casual duplicates; they are not authenticated identities. Clearing storage, using another browser, or changing network identity can bypass them. Determined abuse needs additional controls appropriate to the site.
- Rotating the HMAC secret makes existing individual identities unrecognizable; protect and back up that secret securely. Aggregates remain readable.
- Retention purges individual records but does not decay all-time aggregates. Assess whether an aggregate is personal data in your jurisdiction. The current per-item admin control deletes the whole aggregate, not one historical contribution after its individual record expired.
- Live items plus deletion markers and retained individual rows are bounded by configurable database-wide quotas. Existing idempotent retries remain valid at capacity; new items/records are rejected atomically. Retention scheduling is still necessary; logical row limits are not a physical database/WAL byte quota.
- There is no background jobs framework. Schedule the bounded admin purge and back up the SQLite file plus WAL using a SQLite-aware backup method.
- Schema creation is idempotent but there is no migration framework. Back up and plan migrations before incompatible upgrades.
- `crypto.randomUUID()` requires a modern browser in HTTPS or localhost. Older-browser polyfills are not included.
- Browser evidence covers Chromium. Automated axe checks do not replace manual screen-reader, contrast, cognitive-accessibility, Firefox, or WebKit review.

## License

MIT. See [`LICENSE`](LICENSE) and [`NOTICE.md`](NOTICE.md). Third-party dependencies retain their own licenses.
