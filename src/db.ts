import pg from "pg";

import { config } from "./config.js";

let pool: pg.Pool | undefined;

function poolOptions(): pg.PoolConfig {
  const connectionString = config.databaseUrl;
  // Heroku Postgres requires TLS; connect without encryption and you get bounced. ~Nas (probably)
  const needsSsl =
    config.nodeEnv === "production" &&
    !connectionString.includes("localhost") &&
    !connectionString.includes("127.0.0.1");
  return needsSsl
    ? { connectionString, ssl: { rejectUnauthorized: false } }
    : { connectionString };
}

export function getPool(): pg.Pool {
  if (!pool) {
    pool = new pg.Pool(poolOptions());
  }
  return pool;
}

export async function checkDatabase(): Promise<boolean> {
  const client = await getPool().connect();
  try {
    await client.query("SELECT 1");
    return true;
  } finally {
    client.release();
  }
}
