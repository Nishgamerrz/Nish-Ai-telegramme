import { loadConfig, loadDotEnvFile } from "./config.js";
import { createPgPool, runMigrations } from "./db.js";
import { createLogger } from "./logger.js";

async function main() {
  loadDotEnvFile();
  const databaseUrl = String(process.env.DATABASE_URL || "").trim();
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required to run migrations.");
  }

  let poolMax = 2;
  try {
    const cfg = loadConfig(process.env);
    poolMax = cfg.pgPoolMax;
  } catch {
    // Allow running migrations with only DATABASE_URL set
  }

  const logger = createLogger({ secrets: [databaseUrl] });
  const pool = createPgPool({ databaseUrl, max: poolMax, logger });
  try {
    const applied = await runMigrations(pool);
    logger.info("Database migrations completed", { applied });
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Migration failed:", err?.message || "Unknown error");
  process.exit(1);
});
