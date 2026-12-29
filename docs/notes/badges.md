# Player badges

## Catalog

Badge definitions live in `badges` (reference seed + additive migrations). Per-game earnable badges are linked in `game_badges`.

| Badge id | Rule | Scope |
|----------|------|--------|
| `badge_first_set` | Player earns once on any posted set (insert is idempotent; not gated on “exactly one” published set) | Global |
| `badge_rep_25` | Single posted set with `rep_count >= 25` | Global |
| `badge_sixty_second_club` | Posted set with **client-sent** `duration_seconds >= 60` on a game linked in `game_badges` | Per-game (seed: `game-team-wed`) |

**Product default (may change):** If the client omits `duration_seconds`, the server still stores `duration_seconds = 60` on the set row, but duration-based badges (60s club) do **not** use that default—only an explicitly provided `duration_seconds` counts.
| `badge_wolves_member` | *(not awarded via set upload)* | Community |

Awards are stored in `player_badges` with unique `(player_profile_id, badge_id)`.

## When badges are evaluated

- **`posted`** — On `POST /v1/sets` when the response `status` is `posted` (including idempotent replays).
- **`held_for_parent`** — No awards at upload. When a parent approves onboarding and held sets publish, awards run for each newly published set.
- **`rejected`** — Never awards.

Badge logic is best-effort: failures are logged and never fail the set upload or parent approve response.

## `GET /v1/players/:playerId/badges`

**Auth:** `Authorization: Bearer <device_token>` (same as set upload).

- `playerId` must be a UUID and must match the token’s player (`403` otherwise).
- Does not expose `display_name` or household ids.
- `404` if the player row is missing (unexpected for a valid token).

**Response:** `{ "badges": [ { "id", "title", "description", "icon_key", "earned_at", "game" } ] }`

`game` is set when the badge is linked to a game in `game_badges` (seeded catalog badges), otherwise `null`.

## `POST /v1/sets` — `new_badges`

Same shape as one element of the list above. Empty array when nothing new was earned on this request.