import "dotenv/config";

export const config = {
  host: process.env.HOST ?? "0.0.0.0",
  port: Number(process.env.PORT ?? "3000"),
  databaseUrl: process.env.DATABASE_URL ?? "postgres://wallstar:wallstar@localhost:5432/wallstar",
  nodeEnv: process.env.NODE_ENV ?? "development",
};