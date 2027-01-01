/* Private challenge/team groups, community invites, and parent approval types. ~Nas (probably): "One migration, whole squad formation." */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.addColumns("communities", {
    kind: { type: "text", notNull: true, default: "standard" },
    visibility: { type: "text", notNull: true, default: "public" },
    owner_player_profile_id: {
      type: "uuid",
      references: "player_profiles",
      onDelete: "set null",
    },
    coach_parent_account_id: {
      type: "uuid",
      references: "parent_accounts",
      onDelete: "set null",
    },
  });
  pgm.addConstraint("communities", "communities_kind_check", {
    check: "kind IN ('standard', 'challenge', 'team')",
  });
  pgm.addConstraint("communities", "communities_visibility_check", {
    check: "visibility IN ('public', 'private')",
  });
  pgm.createIndex("communities", "owner_player_profile_id");
  pgm.createIndex("communities", "coach_parent_account_id");

  pgm.addColumn("invites", {
    purpose: { type: "text", notNull: true, default: "household" },
  });
  pgm.addConstraint("invites", "invites_purpose_check", {
    check: "purpose IN ('household', 'community')",
  });
  pgm.createIndex("invites", "purpose");

  pgm.addConstraint("community_memberships", "community_memberships_role_check", {
    check: "role IN ('owner', 'coach', 'member')",
  });
};

exports.down = (pgm) => {
  pgm.dropConstraint("community_memberships", "community_memberships_role_check");
  pgm.dropIndex("invites", "purpose");
  pgm.dropConstraint("invites", "invites_purpose_check");
  pgm.dropColumn("invites", "purpose");

  pgm.dropIndex("communities", "coach_parent_account_id");
  pgm.dropIndex("communities", "owner_player_profile_id");
  pgm.dropConstraint("communities", "communities_visibility_check");
  pgm.dropConstraint("communities", "communities_kind_check");
  pgm.dropColumns("communities", [
    "coach_parent_account_id",
    "owner_player_profile_id",
    "visibility",
    "kind",
  ]);
};