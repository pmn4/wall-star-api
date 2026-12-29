/** Additive badge definition: 25 reps in one posted set. */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.sql(`
    INSERT INTO badges (id, title, description, icon_key) VALUES
      ('badge_rep_25', '25 Rep Club', 'Logged 25 reps in a single posted set.', 'badge_rep_25')
    ON CONFLICT (id) DO NOTHING;
  `);
};

exports.down = (pgm) => {
  pgm.sql(`DELETE FROM player_badges WHERE badge_id = 'badge_rep_25'`);
  pgm.sql(`DELETE FROM badges WHERE id = 'badge_rep_25'`);
};