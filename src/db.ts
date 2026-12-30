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
  const shared: pg.PoolConfig = needsSsl
    ? { connectionString, ssl: { rejectUnauthorized: false } }
    : { connectionString };
  if (config.nodeEnv === "test") {
    return {
      ...shared,
      max: Number(process.env.PG_POOL_MAX ?? "30"),
    };
  }
  return shared;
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
