/** Allowlisted tokens for server-generated leaderboard aliases (no free text). */

export const LEADERBOARD_ALIAS_WORDS = [
  "Stick",
  "Wall",
  "Bolt",
  "Quick",
  "Lax",
  "Star",
  "Cradle",
  "Rip",
  "Feed",
  "Dodge",
  "Mesh",
  "Cage",
] as const;

/** e.g. Stick427 — must match server generation for future write-route validation. */
export const GENERATED_LEADERBOARD_ALIAS_PATTERN = /^[A-Z][a-z]+[0-9]{2,4}$/;