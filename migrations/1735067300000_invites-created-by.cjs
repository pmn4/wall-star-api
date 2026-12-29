/* Track which player created an invite (inviter alias resolution). */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.addColumns("invites", {
    created_by_player_profile_id: {
      type: "uuid",
      references: "player_profiles",
      onDelete: "set null",
    },
  });
  pgm.createIndex("invites", "created_by_player_profile_id");
  pgm.createIndex("invites", "household_id");
};

exports.down = (pgm) => {
  pgm.dropIndex("invites", "household_id");
  pgm.dropIndex("invites", "created_by_player_profile_id");
  pgm.dropColumns("invites", ["created_by_player_profile_id"]);
};