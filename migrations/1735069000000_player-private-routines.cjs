/* Player-owned private routines: sets, runs, and results (system routines keep routine_phases). */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.addColumn("routines", {
    owner_player_profile_id: {
      type: "uuid",
      references: "player_profiles",
      onDelete: "cascade",
    },
  });
  pgm.createIndex("routines", ["owner_player_profile_id"]);

  pgm.createTable("routine_sets", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    routine_id: {
      type: "uuid",
      notNull: true,
      references: "routines",
      onDelete: "cascade",
    },
    position: { type: "smallint", notNull: true },
    hand: { type: "text", notNull: true },
    style: { type: "text", notNull: true, default: "standard" },
    goal_type: { type: "text", notNull: true },
    target_reps: { type: "integer" },
    duration_seconds: { type: "integer" },
    streak_target: { type: "integer" },
    retired_at: { type: "timestamptz" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("routine_sets", ["routine_id", "position"], {
    unique: true,
    where: "retired_at IS NULL",
    name: "routine_sets_active_position_unique",
  });
  pgm.sql(`
    ALTER TABLE routine_sets ADD CONSTRAINT routine_sets_hand_check
      CHECK (hand IN ('right', 'left', 'alternating', 'switch'));
    ALTER TABLE routine_sets ADD CONSTRAINT routine_sets_style_check
      CHECK (style IN ('standard', 'quick_sticks', 'btb', 'backhand_grip', 'switch_in_air', 'on_the_run'));
    ALTER TABLE routine_sets ADD CONSTRAINT routine_sets_goal_type_check
      CHECK (goal_type IN ('for_time', 'max_reps', 'streak'));
    ALTER TABLE routine_sets ADD CONSTRAINT routine_sets_goal_fields_check
      CHECK (
        (goal_type = 'for_time'
          AND target_reps IS NOT NULL AND target_reps >= 5 AND target_reps <= 100 AND MOD(target_reps, 5) = 0
          AND duration_seconds IS NULL AND streak_target IS NULL)
        OR (goal_type = 'max_reps'
          AND duration_seconds IS NOT NULL AND duration_seconds IN (30, 60, 90, 120, 180, 300)
          AND target_reps IS NULL AND streak_target IS NULL)
        OR (goal_type = 'streak'
          AND streak_target IS NOT NULL AND streak_target >= 5 AND streak_target <= 50 AND MOD(streak_target, 5) = 0
          AND target_reps IS NULL AND duration_seconds IS NULL)
      );
  `);

  pgm.createTable("routine_runs", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    routine_id: {
      type: "uuid",
      notNull: true,
      references: "routines",
      onDelete: "cascade",
    },
    player_profile_id: {
      type: "uuid",
      notNull: true,
      references: "player_profiles",
      onDelete: "cascade",
    },
    started_at: { type: "timestamptz", notNull: true },
    completed_at: { type: "timestamptz" },
    total_elapsed_ms: { type: "bigint" },
    client_run_id: { type: "uuid", notNull: true },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("routine_runs", ["player_profile_id", "client_run_id"], { unique: true });
  pgm.createIndex("routine_runs", ["routine_id", "player_profile_id"]);

  pgm.createTable("routine_set_results", {
    run_id: {
      type: "uuid",
      notNull: true,
      references: "routine_runs",
      onDelete: "cascade",
    },
    routine_set_id: {
      type: "uuid",
      notNull: true,
      references: "routine_sets",
      onDelete: "cascade",
    },
    elapsed_ms: { type: "bigint" },
    reps: { type: "integer" },
    longest_streak: { type: "integer" },
    completed: { type: "boolean", notNull: true },
  });
  pgm.addConstraint("routine_set_results", "routine_set_results_pkey", {
    primaryKey: ["run_id", "routine_set_id"],
  });
  pgm.sql(`
    ALTER TABLE routine_set_results ADD CONSTRAINT routine_set_results_value_shape_check
      CHECK (
        (elapsed_ms IS NOT NULL AND reps IS NULL AND longest_streak IS NULL)
        OR (elapsed_ms IS NULL AND reps IS NOT NULL AND longest_streak IS NULL)
        OR (elapsed_ms IS NULL AND reps IS NULL AND longest_streak IS NOT NULL)
        OR (elapsed_ms IS NULL AND reps IS NULL AND longest_streak IS NULL AND completed = false)
      );
    ALTER TABLE routine_runs ADD CONSTRAINT routine_runs_total_elapsed_ms_nonneg
      CHECK (total_elapsed_ms IS NULL OR total_elapsed_ms >= 0);
    ALTER TABLE routine_set_results ADD CONSTRAINT routine_set_results_elapsed_ms_nonneg
      CHECK (elapsed_ms IS NULL OR elapsed_ms >= 0);
    ALTER TABLE routine_set_results ADD CONSTRAINT routine_set_results_reps_nonneg
      CHECK (reps IS NULL OR reps >= 0);
    ALTER TABLE routine_set_results ADD CONSTRAINT routine_set_results_longest_streak_nonneg
      CHECK (longest_streak IS NULL OR longest_streak >= 0);
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.dropTable("routine_set_results");
  pgm.dropTable("routine_runs");
  pgm.dropTable("routine_sets");
  pgm.dropColumn("routines", "owner_player_profile_id");
};
