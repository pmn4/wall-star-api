/**
 * Link feed events to posted sets (idempotent write) and allow one reaction per taunt key per player.
 */

exports.up = (pgm) => {
  pgm.addColumns("feed_events", {
    set_record_id: {
      type: "uuid",
      references: "set_records",
      onDelete: "cascade",
    },
  });
  pgm.createIndex("feed_events", ["set_record_id"], {
    unique: true,
    where: "set_record_id IS NOT NULL",
    name: "feed_events_set_record_id_uq",
  });
  pgm.createIndex("feed_events", ["created_at", "id"]);

  pgm.sql(`
    DROP INDEX IF EXISTS feed_reactions_feed_event_id_reactor_player_profile_id_unique_index;
    DROP INDEX IF EXISTS feed_reactions_feed_event_id_reactor_player_profile_id_unique_i;
    DROP INDEX IF EXISTS feed_reactions_feed_event_id_reactor_player_profile_id_index;
  `);
  pgm.createIndex(
    "feed_reactions",
    ["feed_event_id", "reactor_player_profile_id", "reaction_key"],
    { unique: true, name: "feed_reactions_event_reactor_key_uq" },
  );
};

exports.down = (pgm) => {
  pgm.dropIndex("feed_reactions", ["feed_event_id", "reactor_player_profile_id", "reaction_key"], {
    name: "feed_reactions_event_reactor_key_uq",
    ifExists: true,
  });
  pgm.createIndex("feed_reactions", ["feed_event_id", "reactor_player_profile_id"], {
    unique: true,
    name: "feed_reactions_feed_event_id_reactor_player_profile_id_unique_index",
  });

  pgm.dropIndex("feed_events", ["created_at", "id"], { ifExists: true });
  pgm.dropIndex("feed_events", ["set_record_id"], {
    name: "feed_events_set_record_id_uq",
    ifExists: true,
  });
  pgm.dropColumns("feed_events", ["set_record_id"]);
};