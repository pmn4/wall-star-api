/* Per-game public leaderboard aliases — never expose claim display_name on leaderboards. ~Nas (probably): "Alias on the wall, keep the real name in the hall." */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.createTable("player_game_leaderboard_names", {
    player_profile_id: {
      type: "uuid",
      notNull: true,
      references: "player_profiles",
      onDelete: "cascade",
    },
    game_id: {
      type: "uuid",
      notNull: true,
      references: "games",
      onDelete: "cascade",
    },
    display_name: { type: "text", notNull: true },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("player_game_leaderboard_names", ["player_profile_id", "game_id"], {
    unique: true,
  });
  pgm.createIndex("player_game_leaderboard_names", "game_id");
};

exports.down = (pgm) => {
  pgm.dropTable("player_game_leaderboard_names");
};