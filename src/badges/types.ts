/** Badge payload returned on set upload and in list responses. */
export type EarnedBadgePayload = {
  id: string;
  title: string;
  description: string;
  icon_key: string | null;
  earned_at: string;
  game: {
    id: string;
    slug: string;
    client_game_id: string | null;
  } | null;
};