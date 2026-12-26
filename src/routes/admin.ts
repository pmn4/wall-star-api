import { timingSafeEqual } from "node:crypto";

import cookie from "@fastify/cookie";
import formbody from "@fastify/formbody";
import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  adminCookieOptions,
  createAdminSessionToken,
  verifyAdminSessionToken,
} from "../admin/session.js";
import { registerAdminApiRoutes } from "../admin/adminApi.js";
import { fetchAdminStats } from "../admin/stats.js";
import { readAdminStatic } from "../admin/staticAssets.js";
import {
  adminNotConfiguredPage,
  auditLogsListPage,
  chartsPage,
  communitiesListPage,
  communityDetailPage,
  dashboardPage,
  devicesListPage,
  gameDetailPage,
  gamesListPage,
  inviteDetailPage,
  invitesListPage,
  loginPage,
  playerDetailPage,
  playersListPage,
  setDetailPage,
  setsListPage,
} from "../admin/templates.js";
import { adminAuthEnabled, config, getAdminCreds } from "../config.js";

function safeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

function getSessionFromRequest(request: FastifyRequest): string | undefined {
  const cookies = request.cookies as Record<string, string | undefined>;
  return cookies[config.admin.cookieName];
}

export function isAdminSessionValid(request: FastifyRequest): boolean {
  return verifyAdminSessionToken(getSessionFromRequest(request));
}

async function requireAdmin(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  if (!adminAuthEnabled()) {
    await reply.status(503).type("text/html").send(adminNotConfiguredPage());
    return;
  }
  if (!isAdminSessionValid(request)) {
    if (request.headers.accept?.includes("application/json")) {
      await reply.status(401).send({ error: "unauthorized" });
      return;
    }
    await reply.redirect("/admin/login");
  }
}

type LoginBody = { username?: string; password?: string };

export async function registerAdminRoutes(app: FastifyInstance): Promise<void> {
  // Browsers request icons without session cookies — keep these public under /admin.
  app.get("/admin/favicon.ico", async (_request, reply) => {
    void reply.type("image/x-icon").send(await readAdminStatic("favicon.ico"));
  });
  app.get("/admin/apple-touch-icon.png", async (_request, reply) => {
    void reply.type("image/png").send(await readAdminStatic("apple-touch-icon.png"));
  });

  await app.register(cookie);
  await app.register(formbody);

  await app.register(
    async (loginScope) => {
      await loginScope.register(rateLimit, {
        max: 10,
        timeWindow: "15 minutes",
        allowList: (request) => config.nodeEnv !== "production" && request.ip === "127.0.0.1",
      });

      loginScope.get("/login", async (request, reply) => {
        if (!adminAuthEnabled()) {
          void reply.type("text/html").send(adminNotConfiguredPage());
          return;
        }
        if (isAdminSessionValid(request)) {
          void reply.redirect("/admin");
          return;
        }
        void reply.type("text/html").send(loginPage());
      });

      loginScope.post("/login", async (request, reply) => {
        if (!adminAuthEnabled()) {
          void reply.status(503).type("text/html").send(adminNotConfiguredPage());
          return;
        }
        const body = request.body as LoginBody;
        const username = body.username?.trim() ?? "";
        const password = body.password ?? "";
        const creds = getAdminCreds();
        if (
          !creds ||
          !safeEqualString(username, creds.username) ||
          !safeEqualString(password, creds.password)
        ) {
          void reply.status(401).type("text/html").send(loginPage("Invalid username or password"));
          return;
        }
        const token = createAdminSessionToken();
        void reply
          .setCookie(config.admin.cookieName, token, adminCookieOptions())
          .redirect("/admin");
      });

      loginScope.post("/logout", async (_request, reply) => {
        void reply
          .clearCookie(config.admin.cookieName, { path: "/admin" })
          .redirect("/admin/login");
      });
    },
    { prefix: "/admin" },
  );

  app.get("/admin", { preHandler: requireAdmin }, async (_request, reply) => {
    void reply.type("text/html").send(dashboardPage());
  });

  app.get("/admin/charts", { preHandler: requireAdmin }, async (_request, reply) => {
    void reply.type("text/html").send(chartsPage());
  });

  app.get("/admin/games", { preHandler: requireAdmin }, async (_request, reply) => {
    void reply.type("text/html").send(gamesListPage());
  });
  app.get("/admin/games/:id", { preHandler: requireAdmin }, async (_request, reply) => {
    void reply.type("text/html").send(gameDetailPage());
  });

  app.get("/admin/communities", { preHandler: requireAdmin }, async (_request, reply) => {
    void reply.type("text/html").send(communitiesListPage());
  });
  app.get("/admin/communities/:id", { preHandler: requireAdmin }, async (_request, reply) => {
    void reply.type("text/html").send(communityDetailPage());
  });

  app.get("/admin/invites", { preHandler: requireAdmin }, async (_request, reply) => {
    void reply.type("text/html").send(invitesListPage());
  });
  app.get("/admin/invites/:id", { preHandler: requireAdmin }, async (_request, reply) => {
    void reply.type("text/html").send(inviteDetailPage());
  });

  app.get("/admin/sets", { preHandler: requireAdmin }, async (_request, reply) => {
    void reply.type("text/html").send(setsListPage());
  });
  app.get("/admin/sets/:id", { preHandler: requireAdmin }, async (_request, reply) => {
    void reply.type("text/html").send(setDetailPage());
  });

  app.get("/admin/players", { preHandler: requireAdmin }, async (_request, reply) => {
    void reply.type("text/html").send(playersListPage());
  });
  app.get("/admin/players/:id", { preHandler: requireAdmin }, async (_request, reply) => {
    void reply.type("text/html").send(playerDetailPage());
  });

  app.get("/admin/devices", { preHandler: requireAdmin }, async (_request, reply) => {
    void reply.type("text/html").send(devicesListPage());
  });

  app.get("/admin/audit-logs", { preHandler: requireAdmin }, async (_request, reply) => {
    void reply.type("text/html").send(auditLogsListPage());
  });

  app.get(
    "/admin/api/stats",
    { preHandler: requireAdmin },
    async (_request, reply) => {
      const stats = await fetchAdminStats();
      void reply.send(stats);
    },
  );

  registerAdminApiRoutes(app, requireAdmin);
}