import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

const MAX_WEBHOOK_BYTES = 262_144;

function safeSecretEqual(supplied, expected) {
  if (!expected) return true;
  const a = createHash("sha256").update(String(supplied || ""), "utf8").digest();
  const b = createHash("sha256").update(String(expected), "utf8").digest();
  return timingSafeEqual(a, b) && String(supplied || "").length === String(expected).length;
}

function readBodyLimited(req, maxBytes = MAX_WEBHOOK_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new RangeError("Payload too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", reject);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

export function createAppServer({
  config,
  botHandler,
  statelessApi,
  logger,
  webhookPath = "/telegram/webhook",
}) {
  const normalizedWebhookPath = webhookPath.startsWith("/") ? webhookPath : `/${webhookPath}`;

  const server = createServer(async (req, res) => {
    const method = String(req.method || "GET").toUpperCase();
    let pathname = "/";
    try {
      pathname = new URL(req.url || "/", "http://localhost").pathname;
    } catch {
      sendJson(res, 400, { ok: false, error: "Bad request" });
      return;
    }

    if(method==="GET"&&pathname==="/v1/providers"&&statelessApi){statelessApi.status(req,res);return;}

    if (method === "POST" && pathname === "/v1/chat" && statelessApi) {
      await statelessApi.handle(req,res); return;
    }

    if (method === "GET" && (pathname === "/" || pathname === "/health" || pathname === "/healthz")) {
      sendJson(res, 200, { ok: true, service: "nish-ai-telegramme", mode: config.telegramMode, storage: config.storageStatus?config.storageStatus():(config.businessStorage ? "bounded-sqlite-and-memory" : "memory-only") });
      return;
    }

    if (config.telegramMode === "webhook" && method === "POST" && pathname === normalizedWebhookPath) {
      if (config.telegramWebhookSecret) {
        const headerToken = req.headers["x-telegram-bot-api-secret-token"];
        if (!safeSecretEqual(headerToken, config.telegramWebhookSecret)) {
          sendJson(res, 401, { ok: false, error: "Unauthorized" });
          return;
        }
      }

      let rawBody;
      try {
        rawBody = await readBodyLimited(req);
      } catch (err) {
        const status = err instanceof RangeError ? 413 : 400;
        sendJson(res, status, { ok: false, error: "Invalid request body" });
        return;
      }

      let update;
      try {
        update = JSON.parse(rawBody);
      } catch {
        sendJson(res, 400, { ok: false, error: "Invalid JSON" });
        return;
      }

      // Acknowledge webhook promptly so Telegram doesn't retry while streaming AI reply
      sendJson(res, 200, { ok: true });
      void botHandler.handleUpdate(update).catch((err) => {
        logger?.error("Webhook update processing error", { status:Number(err?.status) || 0 });
      });
      return;
    }

    sendJson(res, 404, { ok: false, error: "Not found" });
  });

  function listen() {
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(config.port, config.host, () => {
        server.removeListener("error", reject);
        const addr = server.address();
        logger?.info("HTTP server listening", {
          host: config.host,
          port: typeof addr === "object" && addr ? addr.port : config.port,
          mode: config.telegramMode,
        });
        resolve(addr);
      });
    });
  }

  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  server.maxConnections = 32;

  function close() {
    return new Promise((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
    });
  }

  return {
    server,
    listen,
    close,
  };
}
