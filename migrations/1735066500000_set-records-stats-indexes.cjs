/** Indexes for POST /v1/sets personal-best and streak aggregates. */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.createIndex("set_records", "game_session_id", {
    name: "set_records_game_session_id_idx",
    ifNotExists: true,
  });
  pgm.createIndex("game_sessions", ["player_profile_id", "game_id"], {
    name: "game_sessions_player_profile_game_id_idx",
    ifNotExists: true,
  });
};

exports.down = (pgm) => {
  pgm.dropIndex("game_sessions", ["player_profile_id", "game_id"], {
    name: "game_sessions_player_profile_game_id_idx",
    ifExists: true,
  });
  pgm.dropIndex("set_records", "game_session_id", {
    name: "set_records_game_session_id_idx",
    ifExists: true,
  });
};