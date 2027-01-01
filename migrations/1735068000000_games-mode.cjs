/* Per-game play mode for iOS catalog — grinder default, locked_in optional override. ~Nas (probably): "Grinder by default, locked in when the game's paid." */

exports.shorthands = undefined;

const MODE_CHECK = "mode IN ('grinder', 'locked_in')";

exports.up = (pgm) => {
  pgm.addColumn("games", {
    mode: { type: "text", notNull: true, default: "grinder" },
  });
  pgm.addConstraint("games", "games_mode_check", {
    check: MODE_CHECK,
  });
};

exports.down = (pgm) => {
  pgm.dropConstraint("games", "games_mode_check");
  pgm.dropColumn("games", "mode");
};