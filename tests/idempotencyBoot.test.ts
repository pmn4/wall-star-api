import Fastify from "fastify";
import { describe, expect, it } from "vitest";

import { registerIdempotency } from "../src/middleware/idempotency.js";

describe("idempotency route registration", () => {
  it("throws at boot when headerIdempotency omits responseIsSecretFree", async () => {
    const app = Fastify();
    await registerIdempotency(app);
    expect(() => {
      app.post(
        "/v1/test-idempotency-boot",
        {
          config: {
            headerIdempotency: {
              resolvePrincipalId: async () => "principal-fixture",
            } as import("../src/middleware/idempotencyConfig.js").HeaderIdempotencyConfig,
          },
        },
        async () => ({ ok: true }),
      );
    }).toThrow(/responseIsSecretFree: true/);
    await app.close();
  });
});