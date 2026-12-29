# Header idempotency (`Idempotency-Key`)

## Model

- **Opt-in only.** A mutating route uses header idempotency only when it sets `config.headerIdempotency` at registration time.
- **Authentication before replay.** For allowlisted routes, the middleware resolves the caller’s principal id (device credential or parent account) before any cache lookup. Missing or invalid credentials get the normal `401`/`403` response — never a cached body.
- **Cache key.** `(principal_id, HTTP method + route pattern, Idempotency-Key)`.
- **Request body binding.** A SHA-256 hash of the JSON body is stored with each entry. Reusing the same key with a different body returns **422** `idempotency_conflict`.
- **No secrets in cache.** Allowlisted routes must declare `responseIsSecretFree: true`. The server refuses to store or replay payloads that contain device tokens (`wst_…`), `claim_secret`, invite codes, or similar fields.
- **TTL.** Entries expire after 24 hours. Expired rows for a key are removed before a fresh store; other expired rows are deleted opportunistically on allowlisted lookups.
- **Handler idempotency.** Concurrent first requests with the same key can all miss the cache and run the route handler in parallel. Allowlisted handlers must be safe to execute more than once (database uniqueness, upserts, etc.).
- **Body hash.** SHA-256 of canonical JSON (sorted object keys at every depth), so key order in the request body does not matter.

## Routes that do not use header idempotency

These routes implement their own idempotency or proof semantics:

| Route | Mechanism |
|-------|-----------|
| `POST /v1/sets` | `client_set_id` uniqueness (iOS sends `Idempotency-Key` equal to `client_set_id`; the header is ignored for replay) |
| `POST /v1/onboarding/claim` | Device install lock + bearer / `claim_secret` replay proof |
| `POST /v1/parent/approvals/:requestId/approve` | Approval row state machine |
| `POST /v1/invites` / `POST /v1/invites/:id/retry` | Not allowlisted; responses can include invite codes |

## Allowlisted routes (today)

| Route | Principal | Success replay |
|-------|-----------|----------------|
| `POST /v1/feed/:eventId/reactions` | Device credential id | Replays stored JSON with `Idempotency-Replayed: true` |

## Client expectations

- Send `Idempotency-Key` only on routes documented to honor it.
- On allowlisted routes, reuse the same key only when retrying the **same** request body.
- `422 idempotency_conflict` means the key was already consumed with different input.