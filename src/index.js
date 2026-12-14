import { createVolumeStore } from "./volumeStore.js";
import { createMemoryStore } from "./memoryStore.js";
import { createBotHandler } from "./bot.js";
import { loadConfig, loadDotEnvFile } from "./config.js";
import { createLogger } from "./logger.js";
import { createNishAiClient } from "./nishAiClient.js";
import { createPollingRunner } from "./poller.js";
import { createConcurrencyLimiter, createUserRateLimiter } from "./rateLimiter.js";
import { createAppServer } from "./server.js";
import { createTelegramClient } from "./telegramClient.js";

const BOT_COMMANDS = [
  { command: "start", description: "Welcome and usage" },
  { command: "help", description: "Chat and file help" },
  { command: "ask", description: "Ask Nish AI" },
  { command: "clear", description: "Clear temporary context" },
  { command: "share", description: "Explicitly share a business record (members only)" },
  { command: "business", description: "Ask using shared business records (members only)" },
  { command: "privacy", description: "Privacy and saved memory consent" },
];

export async function startApplication(env = process.env) {
  loadDotEnvFile();
  const config = loadConfig(env);

  const logger = createLogger({
    secrets: [
      config.telegramBotToken,
      config.apiToken,
      ...config.databaseUrls,
      config.telegramWebhookSecret,
    ].filter(Boolean),
  });

  const store = config.databaseUrls.length ? await createMemoryStore(config.databaseUrls)
    : config.dataVolumePath ? await createVolumeStore(config.dataVolumePath, { maxBytes: config.volumeMaxMb * 1024 * 1024 }) : null;
  logger.info("Memory backend selected", { backend: config.databaseUrls.length ? "postgresql" : config.dataVolumePath ? "volume-sqlite" : "temporary-ram" });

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
      await store?.close();
      logger.info("Graceful shutdown complete");
    } catch (err) {
      logger.error("Error during shutdown", { error: err });
    }
  }

  return {
    config,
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
