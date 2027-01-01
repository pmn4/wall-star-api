# Header idempotency (`Idempotency-Key`)

## Model

- **Opt-in only.** A mutating route uses header idempotency only when it sets `config.headerIdempotency` at registration time.
- **Authentication before replay.** For allowlisted routes, the middleware resolves the caller’s principal id (device credential or parent account) before any cache lookup. Missing or invalid credentials get the normal `401`/`403` response — never a cached body.
- **Cache key.** `(principal_id, HTTP method + route pattern, Idempotency-Key)`.
- **Request body binding.** A SHA-256 hash of the canonical JSON body (sorted object keys, recursive) is stored with each entry. Reusing the same key with a different body returns **422** `idempotency_conflict`. Reordered JSON keys with the same values replay normally.
- **Concurrent first use.** The server inserts a reservation row (`response_status = 0`) with a per-request `owner_token` before running the handler. Parallel retries with the same key poll with backoff and replay the stored response when the first call completes. Waiters give up after **15 seconds** and return **409** `idempotency_in_progress` (retry with backoff).
- **Stale reservations.** If a reservation row is still `response_status = 0` for longer than **60 seconds**, another request may take over the row with a new `owner_token`. A late completion from the superseded owner cannot update or delete the row. If the original handler is still running when a takeover starts (for example a slow request that crosses the 60s threshold), both handlers may execute; allowlisted routes must tolerate that overlap.
- **Failures.** Thrown errors and **5xx** responses release the caller’s reservation (`DELETE` where `owner_token` matches). **4xx** responses are not cached; the reservation is released so a retry runs the handler again.
- **Side effects on retry.** If the original handler committed work before failing or returning 5xx, a retry may run the handler again. Allowlisted routes should be safe to retry (for example `POST /v1/feed/:eventId/reactions` upserts the reaction row).
- **No secrets in cache.** Allowlisted routes must declare `responseIsSecretFree: true`. The server refuses to store or replay payloads that contain device tokens (`wst_…`), `claim_secret`, `invite_code`, nested `invite.code`, or similar secret fields. Normal API error JSON with a `code` string is allowed.
- **TTL.** Successful responses expire after 24 hours; expired rows are replaced on the next request with the same key.

## Routes that do not use header idempotency

These routes implement their own idempotency or proof semantics:

| Route | Mechanism |
|-------|-----------|
| `POST /v1/sets` | `client_set_id` uniqueness (iOS sends `Idempotency-Key` equal to `client_set_id`; the header is ignored for replay) |
| `POST /v1/routines/:routineId/runs` | `client_run_id` uniqueness per `player_profile_id` (header not used) |
| `POST /v1/onboarding/claim` | Device install lock + bearer / `claim_secret` replay proof |
| `POST /v1/parent/approvals/:requestId/approve` | Approval row state machine |
| `POST /v1/invites` / `POST /v1/invites/:id/retry` | Not allowlisted; responses can include invite codes |
| `PATCH /v1/parent/players/:playerProfileId/private-group-name` | Not allowlisted (parent household mutation) |

## Allowlisted routes (today)

| Route | Principal | Success replay |
|-------|-----------|----------------|
| `POST /v1/feed/:eventId/reactions` | Device credential id | Replays stored JSON with `Idempotency-Replayed: true` |

## Client expectations

- Send `Idempotency-Key` only on routes documented to honor it.
- On allowlisted routes, reuse the same key only when retrying the **same** request body.
- `422 idempotency_conflict` means the key was already consumed with different input.
- `409 idempotency_in_progress` after ~15s means another in-flight attempt still holds the reservation; retry with backoff.
