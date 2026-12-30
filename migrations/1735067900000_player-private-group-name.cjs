/* Parent-set display name for private group surfaces only — never on public feeds. ~Nas (probably): "Names in the squad, alias in the crowd." */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.addColumn("player_profiles", {
    private_group_name: { type: "text" },
    private_group_name_source: { type: "text" },
    private_group_name_visible: { type: "boolean", notNull: true, default: false },
  });
  pgm.addConstraint("player_profiles", "player_profiles_private_group_name_source_check", {
    check: `(
      (private_group_name IS NULL AND private_group_name_source IS NULL)
      OR (private_group_name_source = 'parent' AND private_group_name IS NOT NULL)
    )`,
  });
  pgm.addConstraint("player_profiles", "player_profiles_private_group_name_visible_check", {
    check: `(
      NOT private_group_name_visible
      OR (
        private_group_name IS NOT NULL
        AND private_group_name_source = 'parent'
      )
    )`,
  });
};

exports.down = (pgm) => {
  pgm.dropConstraint("player_profiles", "player_profiles_private_group_name_visible_check");
  pgm.dropConstraint("player_profiles", "player_profiles_private_group_name_source_check");
  pgm.dropColumn("player_profiles", "private_group_name_visible");
  pgm.dropColumn("player_profiles", "private_group_name_source");
  pgm.dropColumn("player_profiles", "private_group_name");
};
