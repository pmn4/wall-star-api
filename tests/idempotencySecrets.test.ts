import { describe, expect, it } from "vitest";

import { responsePayloadContainsSecrets } from "../src/middleware/idempotencySecrets.js";

describe("responsePayloadContainsSecrets", () => {
  it("detects device tokens and nested invite codes", () => {
    expect(responsePayloadContainsSecrets({ device_token: "wst_abc" })).toBe(true);
    expect(responsePayloadContainsSecrets({ claim_secret: "secret" })).toBe(true);
    expect(responsePayloadContainsSecrets({ invite: { code: "WOLVES26" } })).toBe(true);
    expect(responsePayloadContainsSecrets({ ok: true, id: "abc" })).toBe(false);
    expect(responsePayloadContainsSecrets({ code: "validation_error", message: "bad" })).toBe(false);
  });

  it("flags serialized wst_ bearer patterns", () => {
    expect(responsePayloadContainsSecrets("prefix wst_abcdefghijklmnopqrstuvwxyz suffix")).toBe(true);
  });
});