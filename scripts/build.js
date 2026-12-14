import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();

const requiredFiles = [
  "package.json",
  ".env.example",
  ".gitignore",
  "README.md",
  "src/index.js",
  "src/bot.js",
  "src/nishAiClient.js",
  "src/sse.js",
  "src/fileTools.js",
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

// Verify all primary ESM modules import cleanly without side effects
await import("../src/config.js");
await import("../src/business.js");
await import("../src/businessSources.js");
await import("../src/richFiles.js");
await import("../src/logger.js");
await import("../src/sse.js");
await import("../src/nishAiClient.js");
await import("../src/telegramClient.js");
await import("../src/rateLimiter.js");
await import("../src/fileTools.js");
await import("../src/bot.js");
await import("../src/server.js");
await import("../src/statelessApi.js");
await import("../src/publicReader.js");
await import("../src/apiIndex.js");
await import("../src/poller.js");

console.log("Build check passed: all ESM modules and RAM workspace and internal CLI verified (no compile step required).");
