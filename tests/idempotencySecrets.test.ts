import { describe, expect, it } from "vitest";

import { responsePayloadContainsSecrets } from "../src/middleware/idempotencySecrets.js";

describe("responsePayloadContainsSecrets", () => {
  it("detects device tokens and nested invite codes", () => {
    expect(responsePayloadContainsSecrets({ device_token: "wst_abc" })).toBe(true);
    expect(responsePayloadContainsSecrets({ claim_secret: "secret" })).toBe(true);
    expect(responsePayloadContainsSecrets({ invite: { code: "WOLVES26" } })).toBe(true);
    expect(responsePayloadContainsSecrets({ ok: true, id: "abc" })).toBe(false);
  });

  it("allows normal API error bodies with a code field", () => {
    expect(responsePayloadContainsSecrets({ code: "validation_error", message: "bad input" })).toBe(
      false,
    );
  });

  it("flags serialized wst_ bearer patterns", () => {
    expect(responsePayloadContainsSecrets("prefix wst_abcdefghijklmnopqrstuvwxyz suffix")).toBe(true);
  });

  it("flags nested claim_secret, non-prefixed device_token, and invite_code", () => {
    expect(responsePayloadContainsSecrets({ envelope: { claim_secret: "x" } })).toBe(true);
    expect(responsePayloadContainsSecrets({ meta: { device_token: "raw_install_token_value" } })).toBe(true);
    expect(responsePayloadContainsSecrets({ invite_code: "WOLVES99" })).toBe(true);
  });

  it("flags parent_token and serialized wsp_ bearer patterns", () => {
    expect(
      responsePayloadContainsSecrets({ parent_token: "wsp_abcdefghijklmnopqrstuvwxyz" }),
    ).toBe(true);
    expect(responsePayloadContainsSecrets("issued wsp_abcdefghijklmnopqrstuvwxyz")).toBe(true);
    expect(responsePayloadContainsSecrets({ parent_account_id: "uuid-only" })).toBe(false);
  });
});