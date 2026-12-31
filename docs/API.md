# HTTP API contract

Base path: `/api/v1`. All request and response bodies are UTF-8 JSON unless a route explicitly returns `204 No Content`.

The machine-readable contract is [`openapi.yaml`](openapi.yaml). The server is authoritative: clients must not increment an aggregate optimistically.

## Common rules

- `itemId`: string matching `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`.
- `vote`: JSON number with an integer value from 1 through 5. Strings, booleans, null, arrays, objects, fractions, and out-of-range values are rejected.
- `voterId`: 16–128 characters from `[A-Za-z0-9_-]`. Generate an independent random value per item; a UUID is suitable.
- `submissionId`: 8–128 characters from `[A-Za-z0-9_-]`. Generate a new random value for each intended vote action and reuse it only for retries of that action.
- `website`: optional honeypot. It must be absent or exactly `""`; any other value is rejected.
- Unknown body fields are rejected.
- POST requires `Content-Type: application/json` or `application/json; charset=utf-8`.
- Maximum JSON body size is 4096 bytes, including chunked bodies. Maximum request URL length is 2048 characters.
- API responses use `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and a restrictive CSP. Voting never sets a cookie.

## Read an aggregate

```http
GET /api/v1/ratings/{itemId}
```

A valid item that has no votes is not an error:

```json
{
  "itemId": "article-123",
  "count": 0,
  "average": null
}
```

A populated item:

```json
{
  "itemId": "article-123",
  "count": 3,
  "average": 4.67
}
```

Only `itemId`, `count`, and `average` are public. Voter IDs, submission IDs, IP addresses, individual vote history, request hashes, retention timestamps, sum, and storage errors are not exposed. `average` is numeric, rounded half-up to two decimal places; JSON may render a trailing zero omitted, such as `4.5` rather than `4.50`.

Allowed cross-origin read preflight:

```http
OPTIONS /api/v1/ratings/article-123
Origin: https://www.example.com
```

If that exact origin is configured, the response is `204` with `Access-Control-Allow-Origin: https://www.example.com`, `Access-Control-Allow-Methods: GET, OPTIONS`, and `Access-Control-Max-Age: 600`.

## Create, update, or retry a vote

```http
POST /api/v1/ratings
Content-Type: application/json
```

```json
{
  "itemId": "article-123",
  "vote": 5,
  "voterId": "7d3f0f52-92b1-4f3f-9f51-example",
  "submissionId": "01JZZ0M4K7J6P4N8Q2V6XAMPLE",
  "website": ""
}
```

The identifiers above illustrate format only; generate cryptographically random values in a real integration.

Success response:

```json
{
  "itemId": "article-123",
  "count": 1,
  "average": 5,
  "vote": 5,
  "changed": true,
  "replayed": false
}
```

Response fields:

| Field | Meaning |
|---|---|
| `count` | Server-authoritative all-time aggregate count |
| `average` | Server-authoritative rounded average, or null only when count is zero |
| `vote` | Vote associated with this submission, echoed from the validated request |
| `changed` | Whether this submission created a vote or changed its value; false for a same-vote repeat |
| `replayed` | True when an existing submission record was returned without applying it again; returned aggregate and retained vote reflect the current database state |

`Idempotency-Replayed: true|false` mirrors `replayed`.

### Status and repeat semantics

| Status | When | Aggregate effect |
|---|---|---|
| `201 Created` | New voter + item, including the first request of a submission | Count +1; sum + vote |
| `200 OK` | Existing voter with a new submission | Same vote: no change; different vote: sum adjusted, count unchanged |
| Original `200` or `201` | Exact retry of a retained submission | None; original status and changed flag with current aggregate/current retained vote and `replayed: true` |
| `409 Conflict` | Same item + voter + submission with a different vote | None |

Submission records are scoped by item + voter. The same submission string may be used by a different voter or item without conflict, although globally unique UUIDs are recommended.

Repeat activity slides the individual voter record expiry. Each submission has its own expiry. Concurrent different submissions for one voter cannot create duplicate vote rows; the last server-processed update determines the value.

### Retry policy for custom clients

1. Persist `voterId` and `submissionId` before the first request.
2. On a network error, timeout, `429`, `5xx`, or invalid success response, retry the exact same body with exponential backoff.
3. Honor `Retry-After` when present. The supplied widget performs at most three attempts total, automatically waits up to five seconds, and defers longer waits to a later manual retry (without shortening the server-directed wait). Cross-origin responses expose Retry-After, RateLimit headers and Idempotency-Replayed.
4. Do not retry ordinary validation `4xx` responses unchanged.
5. After a permanent conflict or validation rejection, discard that pending submission. After an uncertain transport failure, keep it so a later manual retry remains idempotent.
6. Treat retries as guaranteed only while the submission record is within retention. Never reuse a submission ID for a new intent.

## Admin: purge expired individual records

```http
POST /api/v1/admin/purge-expired
Authorization: Bearer <admin-token>
```

Response:

```json
{
  "purgedVotes": 500,
  "purgedSubmissions": 500,
  "complete": false
}
```

Each call deletes at most 500 expired rows from each individual table. Repeat until `complete` is true. Purging does not decrement all-time aggregates. Browser admin cross-origin requests are rejected even when the public origin is in the CORS allowlist.

## Admin: delete an item

```http
DELETE /api/v1/admin/ratings/{itemId}
Authorization: Bearer <admin-token>
```

Returns `204 No Content` and cascades votes + submissions + aggregate, leaving only a permanent retired item-ID marker. Old retries and new votes on that ID are rejected with 410; public GET returns the empty aggregate. A deliberately new item must use a new versioned ID. A missing item returns `404`. Missing or invalid credentials return `401` with `WWW-Authenticate: Bearer`.

## Health

```http
GET /healthz
```

Returns `{"status":"ok"}` after a trivial database check. Storage failure returns `503` with a generic error body and `Retry-After: 5`.

## Errors

Error shape:

```json
{
  "error": {
    "code": "invalid_vote",
    "message": "vote must be a JSON integer from 1 through 5."
  }
}
```

| Status | Codes | Meaning |
|---|---|---|
| 400 | `invalid_json`, `invalid_input`, `invalid_item_id`, `invalid_vote`, `invalid_voter_id`, `invalid_submission_id`, `invalid_path`, `origin_required` | Malformed or invalid request |
| 401 | `unauthorized` | Missing/invalid admin bearer token |
| 403 | `origin_not_allowed`, `forbidden` | Browser origin or static path is forbidden |
| 404 | `not_found` | Unknown route or admin item |
| 405 | `method_not_allowed` | Wrong method; `Allow` is supplied |
| 409 | `idempotency_conflict`, `aggregate_limit`, `item_capacity` | Submission reuse conflict, aggregate count limit or database-wide item-ID limit |
| 410 | `item_deleted` | Item ID permanently retired by admin |
| 413 | `body_too_large` | JSON body exceeds 4096 bytes |
| 414 | `uri_too_long` | Request URL exceeds 2048 characters |
| 415 | `unsupported_media_type` | Missing/unsupported JSON content type or charset |
| 429 | `rate_limited` | Fixed-window limit exceeded; `Retry-After` and rate headers are supplied |
| 500 | `internal_error` | Generic unexpected failure; internals are not returned |
| 503 | `storage_unavailable`, `record_capacity` | Storage failure (Retry-After: 5) or retained-record quota (Retry-After: 60) |

Rate-limit success and failure responses include `RateLimit-Limit`, `RateLimit-Remaining`, and, when available, `RateLimit-Reset` as a Unix timestamp in seconds.

## CORS and CSRF

- Same-origin browser requests need no allowlist entry.
- Cross-origin public GET/POST requires an exact `RATING_ALLOWED_ORIGINS` entry. Wildcards and `Origin: null` are rejected.
- Public preflight allows only `Content-Type`; admin authorization headers are never enabled for cross-origin browser calls.
- Admin browser requests must be same-origin and require the bearer token. Non-browser admin clients may omit Origin.
- Public voting uses `credentials: omit` in the supplied widget and requires explicit random identity fields, not cookies.
- JSON content type prevents simple form POSTs. Origin validation rejects disallowed browser origins; allowed cross-origin voting is intentional and still rate-limited.
