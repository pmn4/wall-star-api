/**
 * Public leaderboard alias for a player in one game.
 * Falls back to a stable pseudonym — never the onboarding claim display_name.
 */

export function fallbackLeaderboardDisplayName(playerProfileId: string): string {
  const compact = playerProfileId.replace(/-/g, "").slice(0, 8).toUpperCase();
  return `WallStar_${compact}`;
}

export function resolveLeaderboardDisplayName(
  playerProfileId: string,
  storedName: string | null | undefined,
): string {
  if (storedName != null && storedName.trim() !== "") {
    return storedName.trim();
  }
  return fallbackLeaderboardDisplayName(playerProfileId);
}