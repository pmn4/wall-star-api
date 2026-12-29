import type { FastifyInstance } from "fastify";

import { requireParentPrincipal } from "../../internal/privacy/parentRouteGuard.js";
import { ApiError, ApiErrorCode, errorBody } from "../errors.js";
import { registerStub } from "./stub.js";

export async function registerV1Routes(app: FastifyInstance): Promise<void> {
  // §4.1 — bootstrap registered separately

  // §4.2 — games, sessions, sets
  registerStub(app, "GET", "/v1/games");
  registerStub(app, "GET", "/v1/games/:gameId");
  registerStub(app, "GET", "/v1/games/:gameId/leaderboard");
  registerStub(app, "POST", "/v1/games/:gameId/sessions");
  registerStub(app, "GET", "/v1/sessions/:sessionId");
  registerStub(app, "GET", "/v1/sets/:setId");

  // §4.3 — routines
  registerStub(app, "GET", "/v1/routines");
  registerStub(app, "GET", "/v1/routines/:routineId");

  // §4.4 — invites & onboarding
  registerStub(app, "POST", "/v1/invites");

  // §4.5 — households & parent zone
  registerStub(app, "POST", "/v1/households");
  registerStub(app, "GET", "/v1/households/me");
  registerStub(
    app,
    "GET",
    "/v1/parent/approvals",
    async (request, reply) => {
      try {
        await requireParentPrincipal(request, reply);
      } catch (err) {
        if (err instanceof ApiError) {
          void reply.status(err.statusCode).send(errorBody(err.code, err.message));
          return;
        }
        throw err;
      }
      void reply.status(501).send(
        errorBody(ApiErrorCode.notImplemented, "Stub: list parent approvals"),
      );
    },
  );
  registerStub(app, "POST", "/v1/parent/approvals/:requestId/deny");
  registerStub(
    app,
    "GET",
    "/v1/parent/settings",
    async (request, reply) => {
      try {
        await requireParentPrincipal(request, reply);
      } catch (err) {
        if (err instanceof ApiError) {
          void reply.status(err.statusCode).send(errorBody(err.code, err.message));
          return;
        }
        throw err;
      }
      void reply.status(501).send(
        errorBody(ApiErrorCode.notImplemented, "Stub: parent settings"),
      );
    },
  );
  registerStub(app, "PATCH", "/v1/parent/settings");

  // §4.6 — communities, feed, badges
  registerStub(app, "GET", "/v1/communities");
  registerStub(app, "GET", "/v1/communities/:communityId");
  registerStub(app, "POST", "/v1/communities/:communityId/join");
  registerStub(app, "GET", "/v1/feed");
  registerStub(app, "POST", "/v1/feed/:eventId/reactions");
  registerStub(app, "GET", "/v1/badges");
  registerStub(app, "GET", "/v1/players/:playerId/badges");
}