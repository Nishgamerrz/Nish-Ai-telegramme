import { createBotHandler } from "./bot.js";
import { loadConfig, loadDotEnvFile } from "./config.js";
import { createPgPool, createStore, runMigrations } from "./db.js";
import { createLogger } from "./logger.js";
import { createNishAiClient } from "./nishAiClient.js";
import { createPollingRunner } from "./poller.js";
import { createConcurrencyLimiter, createUserRateLimiter } from "./rateLimiter.js";
import { createAppServer } from "./server.js";
import { createTelegramClient } from "./telegramClient.js";

const BOT_COMMANDS = [
  { command: "start", description: "Welcome & opt-in settings" },
  { command: "help", description: "Show bot usage & commands" },
  { command: "ask", description: "Ask Nish AI (useful in groups)" },
  { command: "clear", description: "Clear saved memory for this chat" },
  { command: "privacy", description: "View privacy policy & toggle memory" },
  { command: "export", description: "Export your saved data as JSON" },
  { command: "forget", description: "Delete all your stored data" },
];

export async function startApplication(env = process.env) {
  loadDotEnvFile();
  const config = loadConfig(env);

  const logger = createLogger({
    secrets: [
      config.telegramBotToken,
      config.apiToken,
      config.databaseUrl,
      config.telegramWebhookSecret,
    ].filter(Boolean),
  });

  const pool = createPgPool({
    databaseUrl: config.databaseUrl,
    max: config.pgPoolMax,
    logger,
  });

  const appliedMigrations = await runMigrations(pool);
  logger.info("PostgreSQL connected and migrations checked", { appliedMigrations });

  const store = createStore(pool);

  const telegram = createTelegramClient({
    botToken: config.telegramBotToken,
    apiBase: config.telegramApiBase,
    logger,
  });

  const aiClient = createNishAiClient({
    apiUrl: config.apiUrl,
    apiToken: config.apiToken,
    firstByteTimeoutMs: config.requestFirstByteTimeoutMs,
    idleTimeoutMs: config.requestIdleTimeoutMs,
    totalTimeoutMs: config.requestTotalTimeoutMs,
    logger,
  });

  const rateLimiter = createUserRateLimiter({
    maxPerMinute: config.userRateLimitPerMinute,
  });

  const concurrencyLimiter = createConcurrencyLimiter({
    maxConcurrent: config.maxConcurrentChats,
  });

  const botHandler = createBotHandler({
    config,
    store,
    aiClient,
    telegram,
    rateLimiter,
    concurrencyLimiter,
    logger,
  });

  const me = await telegram.getMe();
  botHandler.setBotInfo({ id: me?.id, username: me?.username || "" });
  logger.info("Authenticated with Telegram Bot API", {
    botId: me?.id,
    username: me?.username,
  });

  await telegram.setMyCommands(BOT_COMMANDS).catch((err) => {
    logger.warn("Could not register bot command menu", { error: err });
  });

  let webhookPath = "/telegram/webhook";
  if (config.telegramMode === "webhook" && config.telegramWebhookUrl) {
    try {
      const parsed = new URL(config.telegramWebhookUrl);
      if (parsed.pathname && parsed.pathname !== "/") {
        webhookPath = parsed.pathname;
      }
    } catch {
      // Validated in loadConfig
    }
  }

  const appServer = createAppServer({
    config,
    store,
    botHandler,
    logger,
    webhookPath,
  });

  await appServer.listen();

  let poller = null;
  if (config.telegramMode === "webhook") {
    await telegram.setWebhook({
      url: config.telegramWebhookUrl,
      secretToken: config.telegramWebhookSecret,
    });
    logger.info("Telegram webhook registered", { webhookPath });
  } else {
    poller = createPollingRunner({
      telegram,
      botHandler,
      logger,
    });
    await poller.start();
  }

  let shuttingDown = false;
  async function shutdown(signalName = "SIGTERM") {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info("Graceful shutdown initiated", { signal: signalName });
    try {
      if (poller) {
        await poller.stop();
      }
      await appServer.close();
      await pool.end();
      logger.info("Graceful shutdown complete");
    } catch (err) {
      logger.error("Error during shutdown", { error: err });
    }
  }

  return {
    config,
    pool,
    store,
    appServer,
    poller,
    shutdown,
  };
}

const isDirectRun =
  process.argv[1] &&
  import.meta.url === new URL(`file://${process.argv[1]}`).href;

if (isDirectRun) {
  startApplication().then((app) => {
    const onSignal = (sig) => {
      app.shutdown(sig).finally(() => process.exit(0));
    };
    process.once("SIGINT", () => onSignal("SIGINT"));
    process.once("SIGTERM", () => onSignal("SIGTERM"));
  }).catch((err) => {
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: "error",
        msg: "Failed to start Nish AI Telegram Bot",
        error: String(err?.message || "Startup error").slice(0, 300),
      })
    );
    process.exit(1);
  });
}
