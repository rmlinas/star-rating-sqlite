# Security and privacy design

## Threat model

The system is designed to prevent casual duplicate voting, retry duplication, lost concurrent updates, casual bot floods, cross-origin credential abuse, and unnecessary identity retention. It is not an authenticated identity provider, a complete bot-detection platform, or a guarantee that anonymous aggregates are non-personal data in every jurisdiction.

## Data inventory and retention

| Data | Where | Retention and exposure |
|---|---|---|
| Item ID, aggregate count, aggregate sum | SQLite `items` | All-time until admin item deletion. Item ID/count/rounded average are public; sum is not exposed |
| Retired non-personal item ID and deletion timestamp | SQLite `deleted_items` | Permanent marker preventing stale retries or new votes from recreating a deleted aggregate; no voter or submission data |
| Item-scoped HMAC voter key, vote value, created/updated/expiry timestamps | SQLite `votes` | Default 30 days from latest repeat activity; not public; one row per item + voter |
| Item/voter-scoped HMAC submission key, request hash, status, response snapshot, timestamps | SQLite `submissions` | Default 30 days from that submission; not public; supports idempotent retry |
| Random voter ID, optional last vote, pending vote/submission, expiry | Browser localStorage, sessionStorage, or memory | Default browser TTL 30 days; per API URL + item; never sent anywhere except the configured API |
| Client IP | Socket/proxy metadata | Immediately HMAC-hashed for process-memory rate-limit keys; not logged or returned; buckets expire and are capped |
| Admin/HMAC secrets | Environment or mode-0600 local demo files | Never in public responses, source, browser code, or request logs |
| Startup listener URL | Process stdout | No request paths, query bodies, voter IDs, IPs, tokens, or database errors are logged by the supplied server |

The retention clock for a voter slides when that voter repeats or updates a vote. A retained replay does not extend expiry or mutate the aggregate and returns the current aggregate and retained voter rating, not a stale snapshot. Each submission expires independently. Expired rows for the current voter/submission are removed during a new submission. Other expired rows remain until the bounded admin purge runs.

**Aggregate limitation:** purging individual records does not subtract their historical contribution. A returning voter after expiry can therefore add another vote to the all-time aggregate. If this behavior is unacceptable, delete the whole item or use a different retention/aggregate design after a privacy review.

## Anonymous identity properties

The supplied widget generates `crypto.randomUUID()` independently for each API URL + item ID. Browser storage is already origin-partitioned, and the server additionally HMAC-hashes voter identity with item scope. There is no global voter ID, third-party cookie, fingerprint, advertising identifier, or cross-item tracking key.

This is duplicate deterrence, not strong identity. Users can clear storage, use another browser, or generate new IDs. Client-generated IDs also do not prove personhood. Sites needing one-person/one-account enforcement need an authenticated or otherwise reviewed identity design.

## SQLite and concurrency

- Prepared statements bind every value; item IDs are never interpolated into SQL.
- Vote mutation, aggregate mutation, and submission response storage commit in one `IMMEDIATE` transaction.
- A unique `(item_id, voter_key)` vote key prevents duplicate active identities.
- A unique `(item_id, voter_key, submission_key)` submission key makes exact retries idempotent.
- WAL, a 5000ms runtime busy timeout, and bounded initialization retry handle competing processes. A timeout returns generic `503 storage_unavailable`; retrying the same submission is safe.
- Count is capped at 100,000,000 per item, preventing integer overflow and unbounded aggregate growth per item. Live plus permanently retired item IDs (default 10,000) and combined retained vote/submission records (default 250,000) have independent transactionally enforced quotas. A full record quota attempts a bounded expiry purge; if it is still full, the write fails without mutation and the operator should run scheduled purge. These are row limits, not disk/WAL byte limits.
- SQLite cache is approximately 2MiB, the journal size limit is 8MiB, and temporary storage is file-backed.

Multi-process tests cover unique voters, identical retries, and concurrent updates from one identity. SQLite remains a single-writer system; this is not a horizontal-scale storage guarantee.

## HTTP and browser boundaries

### CORS and CSRF

- Same-origin requests are allowed without an allowlist entry.
- Cross-origin public API calls require an exact origin match. Wildcard CORS and `Origin: null` are rejected.
- Public preflight allows only the required method and `Content-Type`.
- Admin routes reject cross-origin browser requests even if that origin can use the public API.
- Admin non-browser calls require `Authorization: Bearer <token>`; token comparison uses fixed-length SHA-256 digests and `timingSafeEqual`.
- The widget uses `credentials: "omit"`, `cache: "no-store"`, and `referrerPolicy: "no-referrer"`.
- JSON content type prevents simple cross-site form submissions. Origin checks reject disallowed browser origins. Non-browser clients may omit Origin.

Allowed cross-origin voting is intentionally public and remains subject to IP + identity rate limits. CORS is not treated as authentication.

### Input and resource bounds

- Strict item/voter/submission grammars and integer votes.
- Unknown JSON fields rejected; top-level arrays/scalars rejected.
- UTF-8 decoding is fatal on invalid sequences.
- JSON body limit 4096 bytes, including chunked input; oversized connections are closed.
- URL limit 2048 characters; request timeout 10s; header timeout 15s; keep-alive 5s; at most 100 requests per socket.
- Rate-limit maps capped at 10,000 keys each, with expired-entry cleanup.
- Static demo files limited to 5MiB and an allowlist of extensions. Lexical traversal, dotfiles, and realpath/symlink escapes are blocked.
- API storage errors are replaced with generic messages; SQL, filesystem paths, secrets, and stack traces are not returned.

### Headers and rendering

API responses include no-store, nosniff, no-referrer, and a restrictive CSP. The demo adds frame-ancestors `'none'`, `X-Frame-Options: DENY`, and disabled camera/microphone/geolocation permissions.

Widget data is rendered with `textContent` and DOM APIs, not HTML string interpolation. Star SVG markup is static. Labels that look like HTML remain text. Shadow DOM styles use constructed stylesheets where supported, with a style-element fallback.

## Rate limiting and abuse controls

Defaults:

| Bucket | Limit | Window |
|---|---:|---:|
| Public reads per IP | 120 | 1 minute |
| Vote POSTs per IP | 30 | 10 minutes |
| Vote POSTs per anonymous identity | 20 | 10 minutes |

The response includes `Retry-After` on rejection and rate-limit headers when available. The optional empty `website` honeypot rejects non-empty bot submissions.

Limitations:

- Buckets are process-local. Multiple Node instances need a shared limiter or a single-writer deployment.
- `RATING_TRUST_PROXY=true` is safe only when a trusted proxy overwrites forwarding headers.
- IP and identity limits can be bypassed by determined actors. The honeypot is not a CAPTCHA or a bot classifier.
- Health, preflight, and admin routes do not have the same public vote limits; protect them at the reverse proxy as appropriate. Cross-origin allowed responses expose Retry-After so the widget can respect cooldowns; waits longer than five seconds defer retry instead of being shortened.

## Admin and operational security

- Purge is bounded to 500 expired votes + 500 expired submissions per call. Schedule repeats until complete.
- Item deletion removes aggregate and cascades individual records.
- Keep admin credentials server-side and separate from the HMAC secret.
- Back up the HMAC secret securely. Rotating it makes existing voter/submission hashes unrecognizable and can allow previous voters to vote as new identities.
- Use SQLite-aware backups and restrict database file permissions.
- Do not enable request logging that records bodies, voter/submission IDs, raw IPs, authorization headers, or storage errors containing sensitive paths.

## Privacy review still required

Before production, review consent/notice requirements, aggregate erasure expectations, log configurations at the reverse proxy, retention scheduling, and any additional anti-bot vendor. Automated tests verify the implemented boundaries; they do not provide legal compliance or a formal security certification.
