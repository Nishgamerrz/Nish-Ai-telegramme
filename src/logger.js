const BEARER_PATTERN = /\bBearer\s+[^\s"',;)]+/gi;
const TELEGRAM_TOKEN_PATTERN = /\b\d{6,14}:[A-Za-z0-9_-]{25,64}\b/g;
const DB_URL_PATTERN = /\bpostgres(?:ql)?:\/\/[^\s"',;)]+/gi;
const AUTH_HEADER_KEY_PATTERN = /^(authorization|x-telegram-bot-api-secret-token|cookie|set-cookie|x-database-connection-key)$/i;
const SECRET_KEY_PATTERN = /(token|secret|password|authorization|connection_key|api_key|database_url)/i;

export function redactText(input, extraSecrets = []) {
  let text = String(input ?? "");
  for (const secret of extraSecrets) {
    if (typeof secret === "string" && secret.trim().length >= 1) {
      text = text.split(secret.trim()).join("[REDACTED]");
    }
  }
  return text
    .replace(BEARER_PATTERN, "Bearer [REDACTED]")
    .replace(TELEGRAM_TOKEN_PATTERN, "[REDACTED_TELEGRAM_TOKEN]")
    .replace(DB_URL_PATTERN, "postgresql://[REDACTED]");
}

function sanitizeValue(value, extraSecrets = [], depth = 0) {
  if (depth > 4) return "[Truncated]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return redactText(value, extraSecrets).slice(0, 1000);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Error) {
    return {
      name: redactText(value.name || "Error", extraSecrets).slice(0, 80),
      message: redactText(value.message || "Unexpected error", extraSecrets).slice(0, 500),
      ...(value.code ? { code: String(value.code).slice(0, 80) } : {}),
      ...(Number.isInteger(value.status) ? { status: value.status } : {}),
    };
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeValue(item, extraSecrets, depth + 1));
  }
  if (typeof value === "object") {
    const out = {};
    for (const [key, val] of Object.entries(value).slice(0, 30)) {
      if (AUTH_HEADER_KEY_PATTERN.test(key) || SECRET_KEY_PATTERN.test(key)) {
        out[key] = "[REDACTED]";
      } else {
        out[key] = sanitizeValue(val, extraSecrets, depth + 1);
      }
    }
    return out;
  }
  return String(value).slice(0, 200);
}

export function createLogger({ secrets = [], sink = console } = {}) {
  const emit = (level, message, meta) => {
    const entry = {
      ts: new Date().toISOString(),
      level,
      msg: redactText(message, secrets).slice(0, 500),
      ...(meta !== undefined ? { meta: sanitizeValue(meta, secrets) } : {}),
    };
    const line = JSON.stringify(entry);
    if (level === "error") sink.error(line);
    else if (level === "warn") sink.warn(line);
    else sink.log(line);
  };

  return {
    info: (message, meta) => emit("info", message, meta),
    warn: (message, meta) => emit("warn", message, meta),
    error: (message, meta) => emit("error", message, meta),
  };
}
