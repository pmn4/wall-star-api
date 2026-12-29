/* Unique alias per game + backfill generated names for existing published leaderboard players. */

exports.shorthands = undefined;

const WORDS = ["Stick", "Wall", "Bolt", "Quick", "Lax", "Star", "Cradle", "Rip", "Feed", "Dodge", "Mesh", "Cage"];

exports.up = (pgm) => {
  pgm.sql(`DELETE FROM player_game_leaderboard_names WHERE display_name LIKE 'WallStar_%'`);

  pgm.createIndex("player_game_leaderboard_names", ["game_id", "display_name"], {
    unique: true,
    name: "player_game_leaderboard_names_game_display_uq",
  });

  const wordArray = `ARRAY[${WORDS.map((w) => `'${w}'`).join(", ")}]`;
  pgm.sql(`
    INSERT INTO player_game_leaderboard_names (player_profile_id, game_id, display_name)
    SELECT
      pairs.player_profile_id,
      pairs.game_id,
      (${wordArray})[1 + floor(random() * ${WORDS.length})::int]
        || (100 + floor(random() * 9000))::int
    FROM (
      SELECT DISTINCT gs.player_profile_id, gs.game_id
      FROM set_records sr
      JOIN game_sessions gs ON gs.id = sr.game_session_id
      WHERE sr.published_to_leaderboard = true
    ) pairs
    WHERE NOT EXISTS (
      SELECT 1 FROM player_game_leaderboard_names pgl
      WHERE pgl.player_profile_id = pairs.player_profile_id
        AND pgl.game_id = pairs.game_id
    )
    ON CONFLICT DO NOTHING
  `);
};

exports.down = (pgm) => {
  pgm.dropIndex("player_game_leaderboard_names", ["game_id", "display_name"], {
    name: "player_game_leaderboard_names_game_display_uq",
  });
};