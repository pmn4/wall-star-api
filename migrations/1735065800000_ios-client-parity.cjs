/* iOS SeedData parity: client_game_id, invites TONYLOWE / OLDCHALL, sample player. */

exports.shorthands = undefined;

const GAME_BEAT_THE_CLOCK_ID = "d4444444-4444-4444-8444-444444444444";
const WOLVES_COMMUNITY_ID = "a1111111-1111-4111-8111-111111111111";
const WOLVES_HOUSEHOLD_ID = "b2222222-2222-4222-8222-222222222222";
const IOS_DEMO_PLAYER_ID = "e6666666-6666-4666-8666-666666666666";

exports.up = (pgm) => {
  pgm.sql(`
    ALTER TABLE games ADD COLUMN IF NOT EXISTS client_game_id text;
    UPDATE games SET client_game_id = 'game-team-wed' WHERE id = '${GAME_BEAT_THE_CLOCK_ID}';

    INSERT INTO player_profiles (id, household_id, display_name, is_under_13, avatar_emoji)
    VALUES ('${IOS_DEMO_PLAYER_ID}', '${WOLVES_HOUSEHOLD_ID}', 'WallBolt_24', true, 'figure.lacrosse')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO invites (code, household_id, community_id, max_uses)
    SELECT 'TONYLOWE', '${WOLVES_HOUSEHOLD_ID}', NULL, 50
    WHERE NOT EXISTS (SELECT 1 FROM invites WHERE UPPER(code) = 'TONYLOWE');

    INSERT INTO invites (code, household_id, community_id, max_uses, expires_at)
    SELECT 'OLDCHALL', '${WOLVES_HOUSEHOLD_ID}', '${WOLVES_COMMUNITY_ID}', 0, now() - interval '3 days'
    WHERE NOT EXISTS (SELECT 1 FROM invites WHERE UPPER(code) = 'OLDCHALL');
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DELETE FROM invites WHERE UPPER(code) IN ('TONYLOWE', 'OLDCHALL');
    DELETE FROM player_profiles WHERE id = '${IOS_DEMO_PLAYER_ID}';
    UPDATE games SET client_game_id = NULL WHERE id = '${GAME_BEAT_THE_CLOCK_ID}';
    ALTER TABLE games DROP COLUMN IF EXISTS client_game_id;
  `);
};