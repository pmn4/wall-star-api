/* Per-game play mode for the iOS catalog: 'grinder' (default) or 'locked_in'. */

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
