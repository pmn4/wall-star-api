import Fastify from "fastify";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";

import { ApiError, errorBody, ApiErrorCode } from "./errors.js";
import { registerIdempotency } from "./middleware/idempotency.js";
import { registerPublicRateLimitPlugin } from "./middleware/publicRateLimit.js";
import { registerBadgeRoutes } from "./routes/badges.js";
import { registerBootstrapRoutes } from "./routes/bootstrap.js";
import { registerGameRoutes } from "./routes/games.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerInviteRoutes } from "./routes/invites.js";
import { registerOnboardingRoutes } from "./routes/onboarding.js";
import { registerParentRoutes } from "./routes/parent.js";
import { registerSetRoutes } from "./routes/sets.js";
import { registerAdminRoutes } from "./routes/admin.js";
import { registerV1Routes } from "./routes/v1.js";
import { registerAdminRequestLog } from "./middleware/adminRequestLog.js";

export async function buildApp() {
  // Heroku: trust the immediate peer (router) so request.ip comes from X-Forwarded-For. Fastify v5
  // no longer accepts trustProxy as a hop count number; verify request.ip on a review app before deploy.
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
  await registerBadgeRoutes(app);
  await registerOnboardingRoutes(app);
  await registerParentRoutes(app);
  await registerV1Routes(app);
  await registerAdminRoutes(app);

  return app;
}