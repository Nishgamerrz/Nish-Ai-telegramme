import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();

const requiredFiles = [
  "package.json",
  ".env.example",
  ".gitignore",
  "README.md",
  "migrations/001_initial.sql",
  "src/index.js",
  "src/bot.js",
  "src/nishAiClient.js",
  "src/sse.js",
  "src/db.js",
  "src/telegramClient.js",
  "src/server.js",
  "src/config.js",
];

for (const relPath of requiredFiles) {
  const full = join(ROOT, relPath);
  if (!existsSync(full)) {
    console.error(`Build check failed: missing required file ${relPath}`);
    process.exit(1);
  }
}

const migrations = readdirSync(join(ROOT, "migrations")).filter((f) => f.endsWith(".sql"));
if (migrations.length === 0) {
  console.error("Build check failed: no SQL migration files found in migrations/.");
  process.exit(1);
}

for (const m of migrations) {
  const sql = readFileSync(join(ROOT, "migrations", m), "utf8").trim();
  if (!sql) {
    console.error(`Build check failed: empty migration file migrations/${m}`);
    process.exit(1);
  }
}

// Verify all primary ESM modules import cleanly without side effects
await import("../src/config.js");
await import("../src/logger.js");
await import("../src/sse.js");
await import("../src/nishAiClient.js");
await import("../src/telegramClient.js");
await import("../src/rateLimiter.js");
await import("../src/db.js");
await import("../src/bot.js");
await import("../src/server.js");
await import("../src/poller.js");

console.log("Build check passed: all ESM modules and SQL migrations verified (no compile step required).");
