import Fastify from "fastify";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";

import { ApiError, errorBody, ApiErrorCode } from "./errors.js";
import { registerIdempotency } from "./middleware/idempotency.js";
import { registerPublicRateLimitPlugin } from "./middleware/publicRateLimit.js";
import { registerBadgeRoutes } from "./routes/badges.js";
import { registerBootstrapRoutes } from "./routes/bootstrap.js";
import { registerCommunityRoutes } from "./routes/communities.js";
import { registerCommunityGroupRoutes } from "./routes/communityGroups.js";
import { registerHouseholdRoutes } from "./routes/households.js";
import { registerGameRoutes } from "./routes/games.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerFeedRoutes } from "./routes/feed.js";
import { registerInviteRoutes } from "./routes/invites.js";
import { registerOnboardingRoutes } from "./routes/onboarding.js";
import { registerParentRoutes } from "./routes/parent.js";
import { registerRoutineRoutes } from "./routes/routines.js";
import { registerSetRoutes } from "./routes/sets.js";
import { registerAdminRoutes } from "./routes/admin.js";
import { registerV1Routes } from "./routes/v1.js";
import { registerAdminRequestLog } from "./middleware/adminRequestLog.js";

export async function buildApp() {
  // Heroku: trust exactly one proxy hop (the router). hop === 0 is the socket peer; hop === 1 is
  // the client in X-Forwarded-For, which becomes request.ip. A numeric trustProxy count is only
  // excluded from TypeScript types — at runtime Fastify ignores it and falls back to the socket
  // address instead of parsing X-Forwarded-For.
  const app = Fastify({
    logger: true,
    trustProxy: (_address, hop) => hop === 0,
  });

  await app.register(swagger, {
    openapi: {
      info: {
        title: "Wall Star API",
        version: "0.1.0",
        description: "COPPA-safe lacrosse wall-ball backend (MVP scaffold)",
      },
      tags: [{ name: "v1" }],
    },
  });
  await app.register(swaggerUi, { routePrefix: "/docs" });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ApiError) {
      if (error.headers) {
        for (const [name, value] of Object.entries(error.headers)) {
          void reply.header(name, value);
        }
      }
      void reply.status(error.statusCode).send(errorBody(error.code, error.message));
      return;
    }
    app.log.error(error);
    void reply.status(500).send(errorBody(ApiErrorCode.internal, "Internal server error"));
  });

  await registerIdempotency(app);
  await registerPublicRateLimitPlugin(app);
  await registerAdminRequestLog(app);
  await registerHealthRoutes(app);
  await registerBootstrapRoutes(app);
  await registerGameRoutes(app);
  await registerInviteRoutes(app);
  await registerSetRoutes(app);
  await registerRoutineRoutes(app);
  await registerBadgeRoutes(app);
  await registerCommunityRoutes(app);
  await registerCommunityGroupRoutes(app);
  await registerOnboardingRoutes(app);
  await registerHouseholdRoutes(app);
  await registerParentRoutes(app);
  await registerFeedRoutes(app);
  await registerV1Routes(app);
  await registerAdminRoutes(app);

  return app;
}
