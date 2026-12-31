# Test guide

## Commands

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

All servers bind to `127.0.0.1` on ephemeral ports or the dedicated demo port 4173. Tests use temporary directories and synthetic identities. No production endpoint is contacted.

## Node unit and integration matrix

| Area | Evidence |
|---|---|
| Validation | Malformed/empty JSON, wrong top-level types, invalid UTF-8, string/fraction/boolean/null/out-of-range votes, missing/unknown fields, invalid IDs, honeypot, media type/charset, oversized body |
| Aggregate | Empty state, exact half-up rounding boundaries, count/sum behavior, 100M schema bound |
| Retry | Exact replay, original status, replay header, current aggregate/current vote, same-submission conflict, no double count |
| Independent audit regressions | Stale initial GET, long Retry-After, cross-origin exposed headers, replay after deletion, bounded database quotas |
| Repeat/update | Same-vote repeat, different-vote update, new voter, concurrent same-identity updates |
| Persistence | Close/reopen SQLite and verify aggregate + idempotency record |
| Retention | Expiry purge, sliding voter expiry, independent submission expiry, unchanged all-time aggregate |
| Concurrency | Separate Node processes sharing one SQLite DB: unique voters, identical retries, different updates for one voter |
| Authorization | Missing/invalid admin credentials, purge, item deletion, missing item, same-origin admin boundary |
| Privacy | Public response allowlist, no cookies, no raw voter/submission IDs in DB or response JSON, per-item keys, no raw-IP limiter key |
| CORS/CSRF | Exact allowlist, null/disallowed origin, preflight headers, cross-origin admin rejection, allowed public POST |
| Abuse | IP and identity 429 responses, Retry-After, bounded limiter memory and expiry |
| Provider failure | Generic 503, Retry-After, no SQL/filesystem/internal details |
| Static demo | CSP, frame denial, traversal, dotfiles, symlink escape, oversized file, wrong method |
| Admin cascade | Votes and submissions removed with their item |

## Browser E2E matrix

Playwright drives real Chromium against the built React and plain HTML demos:

- Loading and empty states; no POST before explicit Submit; server-confirmed create/repeat/update.
- Reload restores the per-item last vote and Update state without an automatic new vote.
- Native radio arrow-key selection, Tab to Submit, Enter submission, and visible focus.
- Independent browser identities and same-identity update behavior.
- Mobile viewport, real touch input, 44px targets, and no horizontal overflow.
- Plain HTML custom-element integration and HTML-like label text safety.
- Invalid 2xx provider responses retried with identical submission bodies.
- A 429 response honors Retry-After before same-submission recovery.
- Persistent 503 error state followed by manual Retry with the same submission ID and no double count.
- Changing `item-id` during an in-flight POST invalidates the stale response.
- Per-item browser identities, cleared pending state, and zero cookies.
- Aggregate provider failure without internal details.
- axe-core WCAG 2 A/AA and 2.1 AA scans on React and plain HTML demos.

## Screenshots

```bash
npm run screenshots
```

The capture script starts a fresh synthetic loopback demo, drives Chromium, and writes desktop, mobile, keyboard-focus, and error-state PNGs plus capture metadata. Images are inspected for actual content, clipping, focus, and error/empty state behavior.

## Clean installation and package artifact

```bash
npm run verify:clean
```

The script copies the candidate without dependencies/build artifacts/data, then runs:

1. `npm ci` from the lockfile.
2. Production build.
3. Complete Node test suite.
4. Complete Chromium E2E suite.
5. License and public-candidate checks.
6. `npm pack` and installation of that tarball into a separate consumer.
7. Consumer import of widget + server, real SQLite API create/replay/read smoke.

## Audits and public-candidate hygiene

- `npm audit --omit=dev` checks production dependencies; `npm audit` checks the full development tree.
- `npm run licenses` generates the production license report from the installed locked tree and rejects identifiers outside the allowlist.
- `npm run verify:public` checks required docs/screenshots/CI and rejects private-source references, common credential formats, PHP/database/log artifacts, oversized files, invalid PNGs, and symlinks.
- `npm pack --dry-run` inspects the actual publish file list.

Recorded results and honest remaining limits are in [`VERIFICATION.md`](VERIFICATION.md).
