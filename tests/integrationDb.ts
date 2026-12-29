import { checkDatabase } from "../src/db.js";

/** In CI, integration tests must run against Postgres; locally they skip when DB is down. */
export async function requireIntegrationDatabase(): Promise<boolean> {
  let ready = false;
  try {
    ready = await checkDatabase();
  } catch {
    ready = false;
  }
  if (process.env.CI === "true" && !ready) {
    throw new Error("CI requires Postgres (DATABASE_URL); connection check failed");
  }
  return ready;
}