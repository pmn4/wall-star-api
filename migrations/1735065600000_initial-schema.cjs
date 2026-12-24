/* Wall Star canonical schema — MVP tables from data model doc. ~Nas (probably): "The schema's the blueprint, the tables hold the truth." */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.createExtension("pgcrypto", { ifNotExists: true });

  pgm.createTable("households", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });

  pgm.createTable("parent_accounts", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    household_id: {
      type: "uuid",
      notNull: true,
      references: "households",
      onDelete: "cascade",
    },
    email: { type: "text" },
    apple_subject: { type: "text" },
    display_name: { type: "text" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("parent_accounts", "household_id");
  pgm.sql(
    `CREATE UNIQUE INDEX parent_accounts_apple_subject_uq ON parent_accounts (apple_subject) WHERE apple_subject IS NOT NULL`,
  );

  pgm.createTable("player_profiles", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    household_id: {
      type: "uuid",
      notNull: true,
      references: "households",
      onDelete: "cascade",
    },
    display_name: { type: "text", notNull: true },
    birth_year: { type: "smallint" },
    is_under_13: { type: "boolean", notNull: true, default: true },
    avatar_emoji: { type: "text" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("player_profiles", "household_id");

  pgm.createTable("player_devices", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    player_profile_id: {
      type: "uuid",
      notNull: true,
      references: "player_profiles",
      onDelete: "cascade",
    },
    device_install_id: { type: "uuid", notNull: true },
    platform: { type: "text", notNull: true },
    last_seen_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("player_devices", "player_profile_id");
  pgm.createIndex("player_devices", ["player_profile_id", "device_install_id"], { unique: true });

  pgm.createTable("parent_settings", {
    household_id: {
      type: "uuid",
      primaryKey: true,
      references: "households",
      onDelete: "cascade",
    },
    taunts_enabled: { type: "boolean", notNull: true, default: false },
    feed_visible_to_friends: { type: "boolean", notNull: true, default: true },
    leaderboard_opt_in: { type: "boolean", notNull: true, default: false },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });

  pgm.createTable("player_game_privacy", {
    player_profile_id: {
      type: "uuid",
      primaryKey: true,
      references: "player_profiles",
      onDelete: "cascade",
    },
    show_on_leaderboard: { type: "boolean", notNull: true, default: false },
    show_display_name_publicly: { type: "boolean", notNull: true, default: false },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });

  pgm.createTable("friend_approvals", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    player_profile_id: {
      type: "uuid",
      notNull: true,
      references: "player_profiles",
      onDelete: "cascade",
    },
    friend_player_profile_id: {
      type: "uuid",
      notNull: true,
      references: "player_profiles",
      onDelete: "cascade",
    },
    approved_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("friend_approvals", ["player_profile_id", "friend_player_profile_id"], {
    unique: true,
  });

  pgm.createType("parent_approval_status", ["pending", "approved", "denied"]);

  pgm.createTable("parent_approval_requests", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    household_id: {
      type: "uuid",
      notNull: true,
      references: "households",
      onDelete: "cascade",
    },
    player_profile_id: {
      type: "uuid",
      notNull: true,
      references: "player_profiles",
      onDelete: "cascade",
    },
    request_type: { type: "text", notNull: true },
    payload: { type: "jsonb", notNull: true, default: "{}" },
    status: { type: "parent_approval_status", notNull: true, default: "pending" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    resolved_at: { type: "timestamptz" },
  });
  pgm.createIndex("parent_approval_requests", ["household_id", "status"]);

  pgm.createTable("routines", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    slug: { type: "text", notNull: true, unique: true },
    title: { type: "text", notNull: true },
    description: { type: "text" },
    published: { type: "boolean", notNull: true, default: false },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });

  pgm.createTable("routine_phases", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    routine_id: {
      type: "uuid",
      notNull: true,
      references: "routines",
      onDelete: "cascade",
    },
    phase_index: { type: "smallint", notNull: true },
    title: { type: "text", notNull: true },
    duration_seconds: { type: "integer" },
    cue_text: { type: "text" },
  });
  pgm.createIndex("routine_phases", ["routine_id", "phase_index"], { unique: true });

  pgm.createTable("games", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    slug: { type: "text", notNull: true, unique: true },
    title: { type: "text", notNull: true },
    description: { type: "text" },
    routine_id: { type: "uuid", references: "routines", onDelete: "set null" },
    published: { type: "boolean", notNull: true, default: false },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });

  pgm.createTable("game_sessions", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    game_id: {
      type: "uuid",
      notNull: true,
      references: "games",
      onDelete: "cascade",
    },
    player_profile_id: {
      type: "uuid",
      notNull: true,
      references: "player_profiles",
      onDelete: "cascade",
    },
    started_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    ended_at: { type: "timestamptz" },
  });
  pgm.createIndex("game_sessions", ["player_profile_id", "started_at"]);

  pgm.createTable("set_records", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    client_set_id: { type: "uuid", notNull: true },
    game_session_id: {
      type: "uuid",
      notNull: true,
      references: "game_sessions",
      onDelete: "cascade",
    },
    rep_count: { type: "integer", notNull: true },
    duration_seconds: { type: "integer", notNull: true },
    published_to_leaderboard: { type: "boolean", notNull: true, default: false },
    uploaded_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    metadata: { type: "jsonb", notNull: true, default: "{}" },
  });
  pgm.createIndex("set_records", "client_set_id", { unique: true });
  pgm.sql(`
    CREATE INDEX set_records_leaderboard_published_idx
    ON set_records (game_session_id, rep_count DESC)
    WHERE published_to_leaderboard = true
  `);

  pgm.createTable("communities", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    slug: { type: "text", notNull: true, unique: true },
    name: { type: "text", notNull: true },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });

  pgm.createTable("community_memberships", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    community_id: {
      type: "uuid",
      notNull: true,
      references: "communities",
      onDelete: "cascade",
    },
    player_profile_id: {
      type: "uuid",
      notNull: true,
      references: "player_profiles",
      onDelete: "cascade",
    },
    role: { type: "text", notNull: true, default: "member" },
    joined_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("community_memberships", ["community_id", "player_profile_id"], {
    unique: true,
  });

  pgm.createTable("community_games", {
    community_id: {
      type: "uuid",
      notNull: true,
      references: "communities",
      onDelete: "cascade",
    },
    game_id: {
      type: "uuid",
      notNull: true,
      references: "games",
      onDelete: "cascade",
    },
  });
  pgm.createIndex("community_games", ["community_id", "game_id"], { unique: true });

  pgm.createTable("invites", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    code: { type: "text", notNull: true },
    household_id: {
      type: "uuid",
      notNull: true,
      references: "households",
      onDelete: "cascade",
    },
    community_id: { type: "uuid", references: "communities", onDelete: "set null" },
    max_uses: { type: "integer" },
    use_count: { type: "integer", notNull: true, default: 0 },
    expires_at: { type: "timestamptz" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.sql(`CREATE UNIQUE INDEX invites_code_upper_uq ON invites (UPPER(code))`);

  pgm.createTable("taunt_catalog", {
    id: { type: "text", primaryKey: true },
    label: { type: "text", notNull: true },
    audio_asset_key: { type: "text" },
    min_age_years: { type: "smallint", notNull: true, default: 0 },
    parent_allowlist_default: { type: "boolean", notNull: true, default: false },
  });

  pgm.createTable("feed_events", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    player_profile_id: {
      type: "uuid",
      notNull: true,
      references: "player_profiles",
      onDelete: "cascade",
    },
    event_type: { type: "text", notNull: true },
    payload: { type: "jsonb", notNull: true, default: "{}" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("feed_events", ["created_at"]);

  pgm.createTable("feed_reactions", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    feed_event_id: {
      type: "uuid",
      notNull: true,
      references: "feed_events",
      onDelete: "cascade",
    },
    reactor_player_profile_id: {
      type: "uuid",
      notNull: true,
      references: "player_profiles",
      onDelete: "cascade",
    },
    reaction_key: { type: "text", notNull: true },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("feed_reactions", ["feed_event_id", "reactor_player_profile_id"], {
    unique: true,
  });

  pgm.createTable("badges", {
    id: { type: "text", primaryKey: true },
    title: { type: "text", notNull: true },
    description: { type: "text", notNull: true },
    icon_key: { type: "text" },
  });

  pgm.createTable("player_badges", {
    player_profile_id: {
      type: "uuid",
      notNull: true,
      references: "player_profiles",
      onDelete: "cascade",
    },
    badge_id: {
      type: "text",
      notNull: true,
      references: "badges",
      onDelete: "cascade",
    },
    earned_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("player_badges", ["player_profile_id", "badge_id"], { unique: true });

  pgm.createTable("game_badges", {
    game_id: {
      type: "uuid",
      notNull: true,
      references: "games",
      onDelete: "cascade",
    },
    badge_id: {
      type: "text",
      notNull: true,
      references: "badges",
      onDelete: "cascade",
    },
  });
  pgm.createIndex("game_badges", ["game_id", "badge_id"], { unique: true });

  pgm.createTable("audit_logs", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    household_id: { type: "uuid", references: "households", onDelete: "set null" },
    actor_type: { type: "text", notNull: true },
    actor_id: { type: "text" },
    action: { type: "text", notNull: true },
    metadata: { type: "jsonb", notNull: true, default: "{}" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("audit_logs", ["household_id", "created_at"]);

  pgm.createTable("idempotency_keys", {
    key: { type: "text", primaryKey: true },
    route: { type: "text", notNull: true },
    response_status: { type: "smallint", notNull: true },
    response_body: { type: "jsonb", notNull: true },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
};

exports.down = (pgm) => {
  pgm.dropTable("idempotency_keys");
  pgm.dropTable("audit_logs");
  pgm.dropTable("game_badges");
  pgm.dropTable("player_badges");
  pgm.dropTable("badges");
  pgm.dropTable("feed_reactions");
  pgm.dropTable("feed_events");
  pgm.dropTable("taunt_catalog");
  pgm.dropTable("invites");
  pgm.dropTable("community_games");
  pgm.dropTable("community_memberships");
  pgm.dropTable("communities");
  pgm.dropTable("set_records");
  pgm.dropTable("game_sessions");
  pgm.dropTable("games");
  pgm.dropTable("routine_phases");
  pgm.dropTable("routines");
  pgm.dropTable("parent_approval_requests");
  pgm.dropType("parent_approval_status");
  pgm.dropTable("friend_approvals");
  pgm.dropTable("player_game_privacy");
  pgm.dropTable("parent_settings");
  pgm.dropTable("player_devices");
  pgm.dropTable("player_profiles");
  pgm.dropTable("parent_accounts");
  pgm.dropTable("households");
};