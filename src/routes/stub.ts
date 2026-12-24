import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { ApiError, ApiErrorCode, errorBody } from "../errors.js";

type StubHandler = (request: FastifyRequest, reply: FastifyReply) => unknown;

export function registerStub(
  app: FastifyInstance,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  handler?: StubHandler,
): void {
  const route = { schema: { hide: true as const } };
  const impl = handler ?? (async (_req, reply) => {
    void reply.status(501).send(
      errorBody(ApiErrorCode.notImplemented, `Stub: ${method} ${url}`),
    );
  });
  switch (method) {
    case "GET":
      app.get(url, route, impl);
      break;
    case "POST":
      app.post(url, route, impl);
      break;
    case "PUT":
      app.put(url, route, impl);
      break;
    case "PATCH":
      app.patch(url, route, impl);
      break;
    case "DELETE":
      app.delete(url, route, impl);
      break;
    default: {
      const _exhaustive: never = method;
      throw new ApiError(ApiErrorCode.internal, `Unhandled method ${_exhaustive}`, 500);
    }
  }
}