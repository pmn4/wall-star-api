import "dotenv/config";

import pg from "pg";

import { sendDueConsentFollowups } from "../internal/privacy/consentFollowupJob.js";
import { createConsentMessageSenderFromEnv } from "../internal/privacy/consentMessageSender.js";
import { config } from "../src/config.js";

async function main(): Promise<void> {
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  try {
    const sender = createConsentMessageSenderFromEnv();
    const sent = await sendDueConsentFollowups(pool, sender, new Date());
    console.log(JSON.stringify({ sent, at: new Date().toISOString() }));
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
