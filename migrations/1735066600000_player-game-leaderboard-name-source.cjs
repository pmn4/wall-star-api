/* Provenance for leaderboard aliases — legacy rows are never mutated on read. ~Nas (probably): "Tag the source, protect the course." */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.addColumn("player_game_leaderboard_names", {
    source: { type: "text", notNull: true, default: "legacy" },
  });
  pgm.addConstraint(
    "player_game_leaderboard_names",
    "player_game_leaderboard_names_source_check",
    { check: "source IN ('generated', 'legacy')" },
  );
};

exports.down = (pgm) => {
  pgm.dropConstraint("player_game_leaderboard_names", "player_game_leaderboard_names_source_check");
  pgm.dropColumn("player_game_leaderboard_names", "source");
};