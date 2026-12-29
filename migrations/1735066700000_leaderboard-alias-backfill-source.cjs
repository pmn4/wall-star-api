/* Mark server backfill aliases as generated — migration 1735066300000 inserted allowlist-shaped names before `source` existed; 1735066600000 labeled every row legacy. ~Nas (probably): "Prove the word, flip what you heard." */

exports.shorthands = undefined;

const WORDS = ["Stick", "Wall", "Bolt", "Quick", "Lax", "Star", "Cradle", "Rip", "Feed", "Dodge", "Mesh", "Cage"];

exports.up = (pgm) => {
  const wordArray = `ARRAY[${WORDS.map((w) => `'${w}'`).join(", ")}]::text[]`;
  pgm.sql(`
    UPDATE player_game_leaderboard_names AS pgl
    SET source = 'generated'
    WHERE pgl.source = 'legacy'
      AND (regexp_match(pgl.display_name, '^([A-Z][a-z]+)([0-9]{2,4})$')) IS NOT NULL
      AND (regexp_match(pgl.display_name, '^([A-Z][a-z]+)([0-9]{2,4})$'))[1] = ANY (${wordArray})
      AND ((regexp_match(pgl.display_name, '^([A-Z][a-z]+)([0-9]{2,4})$'))[2])::int BETWEEN 100 AND 9999
      AND EXISTS (
        SELECT 1
        FROM set_records sr
        JOIN game_sessions gs ON gs.id = sr.game_session_id
        WHERE gs.player_profile_id = pgl.player_profile_id
          AND gs.game_id = pgl.game_id
          AND sr.published_to_leaderboard = true
      )
  `);
};

exports.down = (pgm) => {
  const wordArray = `ARRAY[${WORDS.map((w) => `'${w}'`).join(", ")}]::text[]`;
  pgm.sql(`
    UPDATE player_game_leaderboard_names AS pgl
    SET source = 'legacy'
    WHERE pgl.source = 'generated'
      AND (regexp_match(pgl.display_name, '^([A-Z][a-z]+)([0-9]{2,4})$')) IS NOT NULL
      AND (regexp_match(pgl.display_name, '^([A-Z][a-z]+)([0-9]{2,4})$'))[1] = ANY (${wordArray})
      AND ((regexp_match(pgl.display_name, '^([A-Z][a-z]+)([0-9]{2,4})$'))[2])::int BETWEEN 100 AND 9999
      AND EXISTS (
        SELECT 1
        FROM set_records sr
        JOIN game_sessions gs ON gs.id = sr.game_session_id
        WHERE gs.player_profile_id = pgl.player_profile_id
          AND gs.game_id = pgl.game_id
          AND sr.published_to_leaderboard = true
      )
  `);
};