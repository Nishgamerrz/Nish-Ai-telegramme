import {chatPasswordReusesCredential} from './credentialSafety.js';
import {createResourceBudget} from './resourceBudget.js';
import {startupDiagnostics} from './startupDiagnostics.js';
import {createMediaProviders} from './mediaProviders.js';
import {createProviderRegistry,observedFetch} from './providers.js';
import { createBusiness } from './business.js';
import { createStatelessApi } from "./statelessApi.js";
import { createWorkspaces, createSessions } from "./workspace.js";
import { createVirtualCli } from "./virtualCli.js";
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
  { command: "clear", description: "Clear temporary context" },
  { command: "cancel", description: "Cancel current reply" },
  { command: "logout", description: "Lock this chat" },
];

export async function startApplication(env = process.env, { telegramFactory = createTelegramClient, aiFactory = createNishAiClient, serverFactory = createAppServer, businessFactory = createBusiness } = {}) {
  loadDotEnvFile();
  env={...env,BOT_CHAT_PASSWORD:env.BOT_CHAT_PASSWORD||env.CHAT_KEY};
  const config = loadConfig(env);

  const logger = createLogger({
    secrets: [
      ...Object.entries(env).filter(([key])=>/(TOKEN|SECRET|API_KEY|DATABASE_URL(?:_?\d+)?|PASSWORD)$/.test(key)).map(([,value])=>value),
      env.GOOGLE_DOCS_ACCESS_TOKEN,
      env.BOT_CHAT_PASSWORD,
      env.BOT_OWNER_PASSWORD,
      env.OPENAI_API_KEY,
      env.GOOGLE_OAUTH_CLIENT_SECRET,
      env.GOOGLE_OAUTH_REFRESH_TOKEN,
      config.telegramBotToken,
      config.apiToken,
      config.clientApiToken,
      config.apiResumeSecret,
      config.virtualCliToken,
      env.CLOUDFLARE_TUNNEL_TOKEN,
      config.telegramWebhookSecret,
    ].filter(Boolean),
  });

  if(chatPasswordReusesCredential(env))logger.warn("Chat password reuses a service credential. Startup is allowed, but use a separate password to avoid exposing a provider credential in Telegram.");
  let business;
  const providers=createProviderRegistry({env});
  const providerFetch=observedFetch(fetch,providers,'nish',()=>business?.pause());
  const statelessApi = createStatelessApi({ providerRegistry:providers,fetchImpl:providerFetch, resumeSecret:config.apiResumeSecret, token:config.clientApiToken, apiUrl:config.apiUrl, apiToken:config.apiToken });
  const workspaces = createWorkspaces({ ttlMs:config.workspaceTtlMs, perFile:config.uploadMaxBytes, perChat:config.workspaceChatBytes, total:config.workspaceTotalBytes });
  const sessions = createSessions({ token:config.virtualCliToken, allowedIds:config.virtualCliIds });
  const virtualCli = createVirtualCli({ sessions, workspaces, hosts:config.curlHosts,
    secrets:[config.virtualCliToken, config.telegramBotToken, config.apiToken, env.CLOUDFLARE_TUNNEL_TOKEN].filter(Boolean) });
  if (config.tunnelConfigured) logger.warn("Tunnel configuration ignored: internal CLI requires no tunnel; no tunnel process is started");

  const telegram = telegramFactory({
    botToken: config.telegramBotToken,
    apiBase: config.telegramApiBase,
    logger,
  });

  const media=createMediaProviders({env,registry:providers,onCooldown:()=>business?.pause()});
  try{business=await businessFactory({env,telegram,providers,media});}catch(error){error.startupStage='BUSINESS_INITIALIZATION';throw error;}
  if(!business)throw new Error("Bot startup requires BOT_CHAT_PASSWORD (or CHAT_KEY); storage and owner password are optional");

  let appServer, poller, botHandler;
  let startupStage='BOT_INITIALIZATION';
  try {
  const aiClient = aiFactory({
    fetchImpl:providerFetch,
    apiUrl: config.apiUrl,
    apiToken: config.apiToken,
    firstByteTimeoutMs: config.requestFirstByteTimeoutMs,
    idleTimeoutMs: config.requestIdleTimeoutMs,
    totalTimeoutMs: config.requestTotalTimeoutMs,
    logger,
  });

  business.attachDailyAi?.(aiClient);

  const rateLimiter = createUserRateLimiter({
    maxPerMinute: config.userRateLimitPerMinute,
  });

  const concurrencyLimiter = createConcurrencyLimiter({
    maxConcurrent: config.maxConcurrentChats,
  });

  botHandler = createBotHandler({
    config,
    resourceBudget:createResourceBudget({env}),
    workspaces, sessions, virtualCli, business, media,
    secrets:[...Object.entries(env).filter(([key])=>/(TOKEN|SECRET|API_KEY|DATABASE_URL(?:_?\d+)?|PASSWORD)$/.test(key)).map(([,value])=>value), env.GOOGLE_DOCS_ACCESS_TOKEN, env.BOT_CHAT_PASSWORD, env.BOT_OWNER_PASSWORD, env.OPENAI_API_KEY, env.GOOGLE_OAUTH_CLIENT_SECRET, env.GOOGLE_OAUTH_REFRESH_TOKEN, config.telegramBotToken, config.apiToken, config.virtualCliToken, env.CLOUDFLARE_TUNNEL_TOKEN].filter(Boolean),
    aiClient,
    telegram,
    rateLimiter,
    concurrencyLimiter,
    logger,
  });

    startupStage='TELEGRAM_AUTH';
    const me = await telegram.getMe();
    botHandler.setBotInfo({ id: me?.id, username: me?.username || "" });
    logger.info("Authenticated with Telegram Bot API", {
      botId: me?.id,
      username: me?.username,
    });

    await telegram.setMyCommands(BOT_COMMANDS).catch((err) => {
      logger.warn("Could not register bot command menu", { status:Number(err?.status) || 0 });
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

    appServer = serverFactory({
      config:{...config,businessStorage:Boolean(business),storageStatus:()=>business.storageMode||'memory'},
      botHandler,
      statelessApi,
      logger,
      webhookPath,
    });

    startupStage='HTTP_LISTENER';
    await appServer.listen();

    poller = null;
    if (config.telegramMode === "webhook") {
      startupStage='TELEGRAM_WEBHOOK';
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
      startupStage='TELEGRAM_POLLING';
      await poller.start();
    }

    business?.start();
    let shuttingDown = false;
    async function shutdown(signalName = "SIGTERM") {
      if (shuttingDown) return;
      shuttingDown = true;
      logger.info("Graceful shutdown initiated", { signal: signalName });
      botHandler.close();
      statelessApi.close();
      await business?.close();
      try {
        if (poller) {
          await poller.stop();
        }
        await appServer.close();

        logger.info("Graceful shutdown complete");
      } catch (err) {
        logger.error("Error during shutdown", { status:Number(err?.status) || 0 });
      }
    }

    return {
      config,
      appServer,
      poller,
      shutdown,
    };
  } catch (error) {
    botHandler?.close();
    statelessApi.close();
    await business?.close();
    await appServer?.close().catch(() => {});
    throw Object.assign(new Error('Bot startup failed; check safe startup diagnostics'),{startupStage,status:Number(error?.status)||0});
  }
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
        issues: startupDiagnostics(process.env,err),
      })
    );
    process.exit(1);
  });
}
