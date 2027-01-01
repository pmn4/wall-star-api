import type { FastifyInstance } from "fastify";

import { registerStub } from "./stub.js";

export async function registerV1Routes(app: FastifyInstance): Promise<void> {
  // §4.1 — bootstrap registered separately

  // §4.2 — games, sessions, sets
  registerStub(app, "GET", "/v1/games");
  // GET /v1/games/:gameId and leaderboard — registerGameRoutes in app.ts
  registerStub(app, "POST", "/v1/games/:gameId/sessions");
  registerStub(app, "GET", "/v1/sessions/:sessionId");
  registerStub(app, "GET", "/v1/sets/:setId");

  // §4.3 — routines
  registerStub(app, "GET", "/v1/routines");
  registerStub(app, "GET", "/v1/routines/:routineId");

  // §4.4 — invites list/create in registerInviteRoutes; onboarding below

  // §4.5 — households & parent zone
  registerStub(app, "POST", "/v1/households");
  registerStub(app, "GET", "/v1/households/me");

  // §4.6 — communities (registerCommunityRoutes), feed (registerFeedRoutes), badges
  registerStub(app, "GET", "/v1/badges");
}
