import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { canonicalJsonString } from "../src/middleware/canonicalJson.js";

/** Same digest the idempotency middleware uses for request-body binding. */
function bodyHash(body: unknown): string {
  return createHash("sha256").update(canonicalJsonString(body)).digest("hex");
}

describe("canonicalJsonString", () => {
  it("sorts object keys recursively for stable hashing", () => {
    const a = { reaction_key: "cheer", z: 1, nested: { b: 2, a: 1 } };
    const b = { nested: { a: 1, b: 2 }, z: 1, reaction_key: "cheer" };
    expect(bodyHash(a)).toBe(bodyHash(b));
    expect(bodyHash(undefined)).toBe(bodyHash(undefined));
  });

  it("hashes set-upload-shaped bodies equally when top-level keys are reordered", () => {
    const clientSetId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const clientPlayerId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const first = {
      client_set_id: clientSetId,
      client_player_id: clientPlayerId,
      game_id: "game-team-wed",
      total_reps: 7,
      duration_seconds: 20,
    };
    const reordered = {
      duration_seconds: 20,
      game_id: "game-team-wed",
      total_reps: 7,
      client_player_id: clientPlayerId,
      client_set_id: clientSetId,
    };
    expect(bodyHash(first)).toBe(bodyHash(reordered));
  });

  it("hashes nested objects equally when inner keys are reordered", () => {
    const a = {
      reaction_key: "taunt_keep_going",
      metadata: { inner_b: 2, inner_a: { y: 9, x: 8 } },
    };
    const b = {
      metadata: { inner_a: { x: 8, y: 9 }, inner_b: 2 },
      reaction_key: "taunt_keep_going",
    };
    expect(bodyHash(a)).toBe(bodyHash(b));
  });

  it("hashes different values differently", () => {
    const a = { reaction_key: "taunt_nice_hands", total_reps: 7 };
    const b = { reaction_key: "taunt_nice_hands", total_reps: 8 };
    expect(bodyHash(a)).not.toBe(bodyHash(b));

    const c = { reaction_key: "taunt_nice_hands" };
    const d = { reaction_key: "taunt_wall_warrior" };
    expect(bodyHash(c)).not.toBe(bodyHash(d));
  });
});