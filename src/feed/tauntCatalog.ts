/** Server-owned reaction keys (rows in taunt_catalog). No free-text reactions. */
export const ALLOWED_FEED_REACTION_KEYS = [
  "taunt_nice_hands",
  "taunt_wall_warrior",
  "taunt_keep_going",
] as const;

export type FeedReactionKey = (typeof ALLOWED_FEED_REACTION_KEYS)[number];

const ALLOWED_SET = new Set<string>(ALLOWED_FEED_REACTION_KEYS);

export function isAllowedFeedReactionKey(key: string): key is FeedReactionKey {
  return ALLOWED_SET.has(key);
}