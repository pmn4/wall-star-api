import type { FastifyInstance } from "fastify";

import { config } from "../config.js";
import { consentFollowupDelayMs } from "../config/consentFollowup.js";
import { getPool } from "../db.js";
import { ApiError, ApiErrorCode, errorBody } from "../errors.js";
import {
  CONSENT_CODE_TTL_MS,
  hashConsentCode,
  hashConsentLinkToken,
  hashConsentRevokeToken,
  mintConsentCode,
  mintConsentLinkToken,
} from "../../internal/privacy/consentSecrets.js";
import { validateConsentDestination } from "../../internal/privacy/consentDestination.js";
import type { ConsentMessageSender } from "../../internal/privacy/consentMessageSender.js";
import { ConsentMethod } from "../../internal/privacy/parentConsent.js";
import { requireParentPrincipal } from "../../internal/privacy/parentRouteGuard.js";
import { clearLobbyStatsCache } from "../bootstrap/gameLobbyStats.js";
import { clearLeaderboardOptInForParentAccount } from "./parentSettingsRoutes.js";
import { endUnder13PrivateGroupMembershipsForHousehold } from "../../internal/privacy/revokePrivateMemberships.js";
import { clearPrivateGroupNamesForParentAccount } from "./privateGroupNameRoutes.js";
import { parentConsentStartParentRateLimitPreHandler } from "../middleware/parentConsentRateLimit.js";
import { parentConsentStartRateLimitByIp } from "../middleware/publicRateLimit.js";

type AdultSignalBody = {
  source?: unknown;
  age_range?: unknown;
};

function parseAdultSignal(raw: unknown): { ok: true } | { ok: false; message: string } {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: "adult_signal is required" };
  }
  const body = raw as AdultSignalBody;
  if (body.source !== "apple_declared_age_range") {
    return { ok: false, message: "adult_signal.source must be apple_declared_age_range" };
  }
  if (body.age_range !== "18+") {
    return { ok: false, message: "adult_signal.age_range must be 18+" };
  }
  return { ok: true };
}

function consentMethodForChannel(channel: "email" | "sms"): typeof ConsentMethod.emailPlus | typeof ConsentMethod.textPlus {
  return channel === "email" ? ConsentMethod.emailPlus : ConsentMethod.textPlus;
}

function parentConsentConfirmMaxAttempts(): number {
  return Number(
    process.env.PARENT_CONSENT_CONFIRM_MAX_ATTEMPTS ??
      String(config.rateLimit.parentConsentConfirmMaxAttempts),
  );
}

export function registerParentConsentRoutes(
  app: FastifyInstance,
  senderProvider: () => ConsentMessageSender,
): void {
  app.post(
    "/v1/parent/consent/start",
    {
      config: { rateLimit: parentConsentStartRateLimitByIp() },
      preHandler: parentConsentStartParentRateLimitPreHandler,
    },
    async (request, reply) => {
      let principal;
      try {
        principal = await requireParentPrincipal(request, reply);
      } catch (err) {
        if (err instanceof ApiError) {
          void reply.status(err.statusCode).send(errorBody(err.code, err.message));
          return;
        }
        throw err;
      }

      const sender = senderProvider();
      if (!sender.available) {
        void reply
          .status(503)
          .send(errorBody(ApiErrorCode.consentDeliveryUnavailable, "Consent delivery is not configured"));
        return;
      }

      const raw = request.body;
      if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "Request body must be a JSON object"));
        return;
      }
      const body = raw as {
        channel?: unknown;
        destination?: unknown;
        adult_signal?: unknown;
      };

      const channelRaw = body.channel;
      if (channelRaw !== "email" && channelRaw !== "sms") {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, "channel must be email or sms"));
        return;
      }
      const channel = channelRaw;

      const destCheck = validateConsentDestination(channel, String(body.destination ?? ""));
      if (!destCheck.ok) {
        void reply.status(400).send(errorBody(ApiErrorCode.validation, destCheck.message));
        return;
      }

      const adult = parseAdultSignal(body.adult_signal);
      if (!adult.ok) {
        void reply.status(422).send(errorBody(ApiErrorCode.validation, adult.message));
        return;
      }

      const { code, codeHash } = mintConsentCode();
      const { linkToken, linkTokenHash } = mintConsentLinkToken();
      const expiresAt = new Date(Date.now() + CONSENT_CODE_TTL_MS);
      const adultSignalAt = new Date();

      const pool = getPool();
      const client = await pool.connect();
      let requestId: string;
      try {
        await client.query("BEGIN");

        await client.query(
          `UPDATE parent_consent_requests
           SET revoked_at = COALESCE(revoked_at, now())
           WHERE parent_account_id = $1::uuid
             AND confirmed_at IS NULL
             AND revoked_at IS NULL`,
          [principal.parentAccountId],
        );

        const inserted = await client.query<{ id: string }>(
          `INSERT INTO parent_consent_requests (
             household_id, parent_account_id, channel, destination,
             code_hash, link_token_hash, expires_at,
             adult_signal_source, adult_signal_value, adult_signal_at
           ) VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7::timestamptz, $8, $9, $10::timestamptz)
           RETURNING id::text`,
          [
            principal.householdId,
            principal.parentAccountId,
            channel,
            destCheck.normalized,
            codeHash,
            linkTokenHash,
            expiresAt,
            "apple_declared_age_range",
            "18+",
            adultSignalAt,
          ],
        );
        requestId = inserted.rows[0]?.id ?? "";
        if (!requestId) {
          await client.query("ROLLBACK");
          void reply.status(503).send(errorBody(ApiErrorCode.internal, "Consent start unavailable"));
          return;
        }

        await client.query("COMMIT");
      } catch {
        await client.query("ROLLBACK");
        void reply.status(503).send(errorBody(ApiErrorCode.internal, "Consent start unavailable"));
        return;
      } finally {
        client.release();
      }

      try {
        await sender.sendConsentRequest({
          requestId,
          channel,
          destination: destCheck.normalized,
          code,
          linkToken,
        });
      } catch {
        void reply
          .status(503)
          .send(errorBody(ApiErrorCode.consentDeliveryUnavailable, "Consent delivery failed"));
        return;
      }

      void reply.status(201).send({
        expires_at: expiresAt.toISOString(),
      });
    },
  );

  app.post("/v1/parent/consent/confirm", async (request, reply) => {
    const raw = request.body;
    if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "Request body must be a JSON object"));
      return;
    }
    const body = raw as { code?: unknown; link_token?: unknown };
    const code = typeof body.code === "string" ? body.code : undefined;
    const linkToken = typeof body.link_token === "string" ? body.link_token : undefined;

    if ((code && linkToken) || (!code && !linkToken)) {
      void reply
        .status(400)
        .send(errorBody(ApiErrorCode.validation, "Provide exactly one of code or link_token"));
      return;
    }

    let parentAccountId: string | null = null;
    if (code) {
      try {
        const principal = await requireParentPrincipal(request, reply);
        parentAccountId = principal.parentAccountId;
      } catch (err) {
        if (err instanceof ApiError) {
          void reply.status(err.statusCode).send(errorBody(err.code, err.message));
          return;
        }
        throw err;
      }
    }

    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const now = new Date();
      const followupDue = new Date(now.getTime() + consentFollowupDelayMs());

      const lookup = code
        ? {
            sql: `SELECT id::text, parent_account_id::text, channel::text AS channel, household_id::text
                  FROM parent_consent_requests
                  WHERE code_hash = $1
                    AND expires_at > $2::timestamptz
                    AND confirmed_at IS NULL
                    AND revoked_at IS NULL
                    ${parentAccountId ? "AND parent_account_id = $3::uuid" : ""}
                  FOR UPDATE`,
            params: parentAccountId
              ? [hashConsentCode(code), now, parentAccountId]
              : [hashConsentCode(code), now],
          }
        : {
            sql: `SELECT id::text, parent_account_id::text, channel::text AS channel, household_id::text
                  FROM parent_consent_requests
                  WHERE link_token_hash = $1
                    AND expires_at > $2::timestamptz
                    AND confirmed_at IS NULL
                    AND revoked_at IS NULL
                  FOR UPDATE`,
            params: [hashConsentLinkToken(linkToken!), now],
          };

      const pending = await client.query<{
        id: string;
        parent_account_id: string;
        channel: string;
        household_id: string;
      }>(lookup.sql, lookup.params);

      const row = pending.rows[0];
      if (!row) {
        if (code) {
          const replay = await client.query<{ id: string }>(
            `SELECT id::text FROM parent_consent_requests
             WHERE code_hash = $1 AND confirmed_at IS NOT NULL
             ${parentAccountId ? "AND parent_account_id = $2::uuid" : ""}
             LIMIT 1`,
            parentAccountId ? [hashConsentCode(code), parentAccountId] : [hashConsentCode(code)],
          );
          if (replay.rows[0]) {
            await client.query("ROLLBACK");
            void reply.status(409).send(errorBody(ApiErrorCode.conflict, "Consent request already confirmed"));
            return;
          }

          if (parentAccountId) {
            const maxAttempts = parentConsentConfirmMaxAttempts();
            const activePending = await client.query<{ id: string; confirm_failed_attempts: number }>(
              `SELECT id::text, confirm_failed_attempts
               FROM parent_consent_requests
               WHERE parent_account_id = $1::uuid
                 AND expires_at > $2::timestamptz
                 AND confirmed_at IS NULL
                 AND revoked_at IS NULL
               ORDER BY created_at DESC
               LIMIT 1
               FOR UPDATE`,
              [parentAccountId, now],
            );
            const pendingRow = activePending.rows[0];
            if (pendingRow) {
              const nextFailures = pendingRow.confirm_failed_attempts + 1;
              if (nextFailures >= maxAttempts) {
                await client.query(
                  `UPDATE parent_consent_requests
                   SET revoked_at = $2::timestamptz, confirm_failed_attempts = $3
                   WHERE id = $1::uuid`,
                  [pendingRow.id, now, nextFailures],
                );
                await client.query("COMMIT");
                void reply
                  .status(403)
                  .send(
                    errorBody(
                      ApiErrorCode.consentConfirmExhausted,
                      "Too many incorrect codes; start consent again from the parent app",
                    ),
                  );
                return;
              }
              await client.query(
                `UPDATE parent_consent_requests SET confirm_failed_attempts = $2 WHERE id = $1::uuid`,
                [pendingRow.id, nextFailures],
              );
              await client.query("COMMIT");
              const attemptsRemaining = Math.max(0, maxAttempts - nextFailures);
              void reply.status(401).send({
                ...errorBody(ApiErrorCode.unauthorized, "Invalid or expired consent request"),
                attempts_remaining: attemptsRemaining,
              });
              return;
            }
          }
        }
        await client.query("ROLLBACK");
        void reply.status(401).send(errorBody(ApiErrorCode.unauthorized, "Invalid or expired consent request"));
        return;
      }

      const method = consentMethodForChannel(row.channel as "email" | "sms");
      const confirmed = await client.query<{ id: string }>(
        `UPDATE parent_consent_requests
         SET confirmed_at = $2::timestamptz, followup_due_at = $3::timestamptz
         WHERE id = $1::uuid AND confirmed_at IS NULL
         RETURNING id::text`,
        [row.id, now, followupDue],
      );
      if ((confirmed.rowCount ?? 0) === 0) {
        await client.query("ROLLBACK");
        void reply.status(409).send(errorBody(ApiErrorCode.conflict, "Consent request already confirmed"));
        return;
      }

      await client.query(
        `UPDATE parent_accounts
         SET consent_method = $2, consent_verified_at = $3::timestamptz, consent_revoked_at = NULL
         WHERE id = $1::uuid`,
        [row.parent_account_id, method, now],
      );

      await client.query("COMMIT");
      void reply.send({
        consent_method: method,
        consent_verified_at: now.toISOString(),
        followup_due_at: followupDue.toISOString(),
      });
    } catch {
      await client.query("ROLLBACK");
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Consent confirm unavailable"));
    } finally {
      client.release();
    }
  });

  app.post("/v1/parent/consent/revoke", async (request, reply) => {
    const raw = request.body;
    if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "Request body must be a JSON object"));
      return;
    }
    const revokeToken = (raw as { revoke_token?: unknown }).revoke_token;
    if (typeof revokeToken !== "string" || !revokeToken.trim()) {
      void reply.status(400).send(errorBody(ApiErrorCode.validation, "revoke_token is required"));
      return;
    }

    const tokenHash = hashConsentRevokeToken(revokeToken);
    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const now = new Date();
      const match = await client.query<{ parent_account_id: string; revoked_at: Date | null }>(
        `SELECT parent_account_id::text, revoked_at
         FROM parent_consent_requests
         WHERE revoke_token_hash = $1
         FOR UPDATE`,
        [tokenHash],
      );
      const row = match.rows[0];
      if (!row) {
        await client.query("ROLLBACK");
        void reply.status(404).send(errorBody(ApiErrorCode.notFound, "Unknown revoke token"));
        return;
      }

      if (!row.revoked_at) {
        await client.query(
          `UPDATE parent_consent_requests SET revoked_at = $2::timestamptz WHERE revoke_token_hash = $1`,
          [tokenHash, now],
        );
        await client.query(
          `UPDATE parent_accounts
           SET consent_method = $2, consent_verified_at = NULL, consent_revoked_at = $3::timestamptz
           WHERE id = $1::uuid`,
          [row.parent_account_id, ConsentMethod.revoked, now],
        );
        // Lock order: parent_settings before player_profiles (matches PATCH /v1/parent/settings).
        await clearLeaderboardOptInForParentAccount(client, row.parent_account_id);
        const householdRes = await client.query<{ household_id: string }>(
          `SELECT household_id::text FROM parent_accounts WHERE id = $1::uuid`,
          [row.parent_account_id],
        );
        const householdId = householdRes.rows[0]?.household_id;
        if (householdId) {
          await endUnder13PrivateGroupMembershipsForHousehold(client, householdId);
        }
        await clearPrivateGroupNamesForParentAccount(client, row.parent_account_id);
      }

      await client.query("COMMIT");
      clearLobbyStatsCache();
      void reply.send({ revoked: true, consent_method: ConsentMethod.revoked });
    } catch {
      await client.query("ROLLBACK");
      void reply.status(503).send(errorBody(ApiErrorCode.internal, "Consent revoke unavailable"));
    } finally {
      client.release();
    }
  });
}
