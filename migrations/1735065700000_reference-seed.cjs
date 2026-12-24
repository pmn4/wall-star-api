/* Reference seed (§6): Wolves squad, taunts, badges, sample games/routines. */

exports.shorthands = undefined;

const WOLVES_COMMUNITY_ID = "a1111111-1111-4111-8111-111111111111";
const WOLVES_HOUSEHOLD_ID = "b2222222-2222-4222-8222-222222222222";
const ROUTINE_WALL_BALL_ID = "c3333333-3333-4333-8333-333333333333";
const GAME_BEAT_THE_CLOCK_ID = "d4444444-4444-4444-8444-444444444444";

exports.up = (pgm) => {
  pgm.sql(`
    INSERT INTO communities (id, slug, name) VALUES
      ('${WOLVES_COMMUNITY_ID}', 'wolves', 'Wolves Squad');

    INSERT INTO households (id) VALUES ('${WOLVES_HOUSEHOLD_ID}');

    INSERT INTO parent_settings (household_id) VALUES ('${WOLVES_HOUSEHOLD_ID}');

    INSERT INTO routines (id, slug, title, description, published) VALUES
      ('${ROUTINE_WALL_BALL_ID}', 'wall-ball-basics', 'Wall Ball Basics', 'Foundational quick-stick and spacing reps.', true);

    INSERT INTO routine_phases (routine_id, phase_index, title, duration_seconds, cue_text) VALUES
      ('${ROUTINE_WALL_BALL_ID}', 0, 'Warm-up', 30, 'Soft hands, eyes up.'),
      ('${ROUTINE_WALL_BALL_ID}', 1, 'Quick stick', 60, 'Catch and release at the wall.'),
      ('${ROUTINE_WALL_BALL_ID}', 2, 'Finisher', 30, 'Pick up the pace.');

    INSERT INTO games (id, slug, title, description, routine_id, published) VALUES
      ('${GAME_BEAT_THE_CLOCK_ID}', 'beat-the-clock-60', 'Beat the Clock (60s)', 'Max reps in one timed set.', '${ROUTINE_WALL_BALL_ID}', true);

    INSERT INTO community_games (community_id, game_id) VALUES
      ('${WOLVES_COMMUNITY_ID}', '${GAME_BEAT_THE_CLOCK_ID}');

    INSERT INTO taunt_catalog (id, label, audio_asset_key, min_age_years, parent_allowlist_default) VALUES
      ('taunt_nice_hands', 'Nice hands!', 'audio/v1/nice_hands', 0, true),
      ('taunt_wall_warrior', 'Wall warrior!', 'audio/v1/wall_warrior', 0, true),
      ('taunt_keep_going', 'Keep going!', 'audio/v1/keep_going', 0, true);

    INSERT INTO badges (id, title, description, icon_key) VALUES
      ('badge_first_set', 'First Set', 'Logged your first uploaded set.', 'badge_first_set'),
      ('badge_wolves_member', 'Wolves Member', 'Joined the Wolves squad community.', 'badge_wolves'),
      ('badge_sixty_second_club', '60 Second Club', 'Completed a full 60-second timed set.', 'badge_60');

    INSERT INTO game_badges (game_id, badge_id) VALUES
      ('${GAME_BEAT_THE_CLOCK_ID}', 'badge_sixty_second_club');

    INSERT INTO invites (code, household_id, community_id, max_uses) VALUES
      ('WOLVES26', '${WOLVES_HOUSEHOLD_ID}', '${WOLVES_COMMUNITY_ID}', 100);
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DELETE FROM invites WHERE UPPER(code) = 'WOLVES26';
    DELETE FROM game_badges WHERE badge_id IN ('badge_sixty_second_club');
    DELETE FROM badges WHERE id IN ('badge_first_set', 'badge_wolves_member', 'badge_sixty_second_club');
    DELETE FROM taunt_catalog WHERE id LIKE 'taunt_%';
    DELETE FROM community_games;
    DELETE FROM games WHERE slug = 'beat-the-clock-60';
    DELETE FROM routine_phases WHERE routine_id = '${ROUTINE_WALL_BALL_ID}';
    DELETE FROM routines WHERE slug = 'wall-ball-basics';
    DELETE FROM parent_settings WHERE household_id = '${WOLVES_HOUSEHOLD_ID}';
    DELETE FROM households WHERE id = '${WOLVES_HOUSEHOLD_ID}';
    DELETE FROM communities WHERE slug = 'wolves';
  `);
};