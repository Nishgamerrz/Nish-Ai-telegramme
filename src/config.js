import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const DEFAULT_API_URL = "https://nishproductions.pages.dev/nishaichat/api/";

export function loadDotEnvFile(filePath = resolve(process.cwd(), ".env"), targetEnv = process.env) {
  if (!existsSync(filePath)) return;
  const content = readFileSync(filePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (targetEnv[key] !== undefined) continue;
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    } else {
      const commentIdx = value.indexOf(" #");
      if (commentIdx >= 0) value = value.slice(0, commentIdx).trim();
    }
    targetEnv[key] = value;
  }
}

function parseBoundedInt(raw, fallback, min, max, name) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const parsed = Number.parseInt(String(raw).trim(), 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return parsed;
}

function parseOwnerIds(raw) {
  if (!raw || !String(raw).trim()) return new Set();
  const ids = new Set();
  for (const part of String(raw).split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (!/^-?\d{1,20}$/.test(trimmed)) {
      throw new Error("OWNER_TELEGRAM_IDS must be a comma-separated list of numeric Telegram user IDs.");
    }
    ids.add(trimmed);
  }
  return ids;
}

export function loadConfig(env = process.env) {
  const telegramBotToken = String(env.TELEGRAM_BOT_TOKEN || "").trim();
  if (!telegramBotToken || /\s/.test(telegramBotToken)) {
    throw new Error("TELEGRAM_BOT_TOKEN is required and must not contain whitespace.");
  }

  const apiUrlRaw = String(env.TEMPAICHAT_API_URL || DEFAULT_API_URL).trim();
  let parsedApiUrl;
  try {
    parsedApiUrl = new URL(apiUrlRaw);
  } catch {
    throw new Error("TEMPAICHAT_API_URL must be a valid URL.");
  }
  if (!["https:", "http:"].includes(parsedApiUrl.protocol) || parsedApiUrl.username || parsedApiUrl.password) {
    throw new Error("TEMPAICHAT_API_URL must be an HTTP(S) URL without embedded credentials.");
  }

  const apiToken = String(env.TEMPAICHAT_API_TOKEN || "").trim();
  if (!apiToken || apiToken.length > 4096 || /\s/.test(apiToken)) {
    throw new Error("TEMPAICHAT_API_TOKEN is required (1-4096 non-whitespace characters) and must match Cloudflare Pages.");
  }

  const webhookUrl = String(env.TELEGRAM_WEBHOOK_URL || "").trim();
  if (webhookUrl) {
    let parsedWebhook;
    try {
      parsedWebhook = new URL(webhookUrl);
    } catch {
      throw new Error("TELEGRAM_WEBHOOK_URL must be a valid HTTPS URL.");
    }
    if (parsedWebhook.protocol !== "https:") {
      throw new Error("TELEGRAM_WEBHOOK_URL must use https://.");
    }
  }

  const modeRaw = String(env.TELEGRAM_MODE || (webhookUrl ? "webhook" : "polling")).trim().toLowerCase();
  if (!["polling", "webhook"].includes(modeRaw)) {
    throw new Error('TELEGRAM_MODE must be either "polling" or "webhook".');
  }
  if (modeRaw === "webhook" && !webhookUrl) {
    throw new Error("TELEGRAM_WEBHOOK_URL is required when TELEGRAM_MODE=webhook.");
  }

  const webhookSecret = String(env.TELEGRAM_WEBHOOK_SECRET || "").trim();
  if (webhookSecret && !/^[A-Za-z0-9_-]{1,256}$/.test(webhookSecret)) {
    throw new Error("TELEGRAM_WEBHOOK_SECRET may only contain A-Z, a-z, 0-9, _ and - (1-256 chars).");
  }

  if (modeRaw === "webhook" && !webhookSecret) throw new Error("TELEGRAM_WEBHOOK_SECRET is required for webhook mode.");

  return Object.freeze({
    workspaceTtlMs: parseBoundedInt(env.WORKSPACE_TTL_SECONDS, 900, 60, 900, "WORKSPACE_TTL_SECONDS") * 1000,
    uploadMaxBytes: parseBoundedInt(env.UPLOAD_MAX_BYTES, 262144, 1024, 262144, "UPLOAD_MAX_BYTES"),
    workspaceChatBytes: parseBoundedInt(env.WORKSPACE_CHAT_BYTES, 524288, 262144, 524288, "WORKSPACE_CHAT_BYTES"),
    workspaceTotalBytes: parseBoundedInt(env.WORKSPACE_TOTAL_BYTES, 8388608, 524288, 8388608, "WORKSPACE_TOTAL_BYTES"),
    globalRateLimit: parseBoundedInt(env.GLOBAL_RATE_LIMIT_PER_MINUTE, 30, 1, 60, "GLOBAL_RATE_LIMIT_PER_MINUTE"),
    // Internal capability only: generated afresh for each application startup if unset.
    apiResumeSecret: String(env.NISH_API_RESUME_SECRET || "").trim() || undefined,
    clientApiToken: String(env.NISH_CLIENT_API_TOKEN || "").trim(),
    virtualCliToken: String(env.VIRTUAL_CLI_API_TOKEN || "").trim() || randomBytes(32).toString("hex"),
    // No extra env is required. An optional nonempty list restricts access further.
    virtualCliIds: String(env.VIRTUAL_CLI_ALLOWED_TELEGRAM_IDS || "").trim()
      ? parseOwnerIds(env.VIRTUAL_CLI_ALLOWED_TELEGRAM_IDS) : null,
    curlHosts: new Set(String(env.VIRTUAL_CLI_CURL_HOSTS || "").split(",").map(s => s.trim().toLowerCase()).filter(s => /^[a-z0-9.-]+$/.test(s))),
    tunnelConfigured: Boolean(env.CLOUDFLARE_TUNNEL_TOKEN),
    telegramBotToken,
    telegramApiBase: String(env.TELEGRAM_API_BASE || "https://api.telegram.org").replace(/\/+$/, ""),
    telegramMode: modeRaw,
    telegramWebhookUrl: webhookUrl,
    telegramWebhookSecret: webhookSecret,
    apiUrl: parsedApiUrl.toString(),
    apiToken,
    ownerTelegramIds: parseOwnerIds(env.OWNER_TELEGRAM_IDS),
    host: String(env.HOST || "0.0.0.0").trim() || "0.0.0.0",
    port: parseBoundedInt(env.PORT, 3000, 0, 65535, "PORT"),
    maxConcurrentChats: parseBoundedInt(env.MAX_CONCURRENT_CHATS, 1, 1, 2, "MAX_CONCURRENT_CHATS"),
    userRateLimitPerMinute: parseBoundedInt(env.USER_RATE_LIMIT_PER_MINUTE, 10, 1, 120, "USER_RATE_LIMIT_PER_MINUTE"),
    recentMessageWindow: parseBoundedInt(env.RECENT_MESSAGE_WINDOW, 16, 4, 60, "RECENT_MESSAGE_WINDOW"),
    streamEditIntervalMs: parseBoundedInt(env.STREAM_EDIT_INTERVAL_MS, 1200, 400, 10000, "STREAM_EDIT_INTERVAL_MS"),
    requestFirstByteTimeoutMs: parseBoundedInt(env.AI_FIRST_BYTE_TIMEOUT_MS, 30000, 2000, 120000, "AI_FIRST_BYTE_TIMEOUT_MS"),
    requestIdleTimeoutMs: parseBoundedInt(env.AI_IDLE_TIMEOUT_MS, 45000, 2000, 180000, "AI_IDLE_TIMEOUT_MS"),
    requestTotalTimeoutMs: parseBoundedInt(env.AI_TOTAL_TIMEOUT_MS, 180000, 5000, 300000, "AI_TOTAL_TIMEOUT_MS"),
  });
}
