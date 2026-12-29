import type { FastifyRequest } from "fastify";

/**
 * Opt-in header idempotency for a route. The route handler must only return responses
 * that are free of tokens, invite codes, and other secrets (enforced at cache-write time).
 */
export type HeaderIdempotencyConfig = {
  responseIsSecretFree: true;
  resolvePrincipalId: (request: FastifyRequest) => Promise<string>;
};

declare module "fastify" {
  interface FastifyContextConfig {
    headerIdempotency?: HeaderIdempotencyConfig;
  }
}

export {};