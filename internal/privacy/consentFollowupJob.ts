import type { Pool } from "pg";

import { consentFollowupDelayMs } from "../../src/config/consentFollowup.js";
import { mintConsentRevokeToken } from "./consentSecrets.js";
import type { ConsentFollowupDelivery, ConsentMessageSender } from "./consentMessageSender.js";

export { consentFollowupDelayMs };

type DueRow = {
  id: string;
  channel: "email" | "sms";
  destination: string;
  revoke_token_hash: string | null;
};

/**
 * Send each due follow-up exactly once; assigns revoke_token_hash when missing.
 */
export async function sendDueConsentFollowups(
  pool: Pool,
  sender: ConsentMessageSender,
  now: Date,
): Promise<number> {
  if (!sender.available) {
    return 0;
  }

  const due = await pool.query<{ id: string }>(
    `SELECT id::text
     FROM parent_consent_requests
     WHERE confirmed_at IS NOT NULL
       AND revoked_at IS NULL
       AND followup_due_at IS NOT NULL
       AND followup_due_at <= $1::timestamptz
       AND followup_sent_at IS NULL
     ORDER BY followup_due_at ASC`,
    [now],
  );

  let sent = 0;
  for (const row of due.rows) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const locked = await client.query<DueRow>(
        `SELECT id::text, channel::text AS channel, destination, revoke_token_hash
         FROM parent_consent_requests
         WHERE id = $1::uuid
           AND followup_sent_at IS NULL
           AND revoked_at IS NULL
           AND followup_due_at <= $2::timestamptz
         FOR UPDATE`,
        [row.id, now],
      );
      const current = locked.rows[0];
      if (!current) {
        await client.query("ROLLBACK");
        continue;
      }

      const { revokeToken, revokeTokenHash } = mintConsentRevokeToken();
      await client.query(
        `UPDATE parent_consent_requests SET revoke_token_hash = $2 WHERE id = $1::uuid`,
        [current.id, revokeTokenHash],
      );

      const delivery: ConsentFollowupDelivery = {
        requestId: current.id,
        channel: current.channel as "email" | "sms",
        destination: current.destination,
        revokeToken,
      };
      await sender.sendFollowup(delivery);

      const updated = await client.query(
        `UPDATE parent_consent_requests
         SET followup_sent_at = $2::timestamptz
         WHERE id = $1::uuid AND followup_sent_at IS NULL
         RETURNING id`,
        [current.id, now],
      );
      await client.query("COMMIT");
      if ((updated.rowCount ?? 0) > 0) {
        sent += 1;
      }
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  return sent;
}
