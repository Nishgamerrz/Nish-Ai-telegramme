export const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;
const DEFAULT_CHUNK_LIMIT = 4000;

export function chunkTelegramMessage(text, maxLength = DEFAULT_CHUNK_LIMIT) {
  const limit = Math.max(64, Math.min(TELEGRAM_MAX_MESSAGE_LENGTH, Number(maxLength) || DEFAULT_CHUNK_LIMIT));
  const normalized = String(text ?? "").replace(/\r\n/g, "\n");
  if (!normalized) return [""];
  if (normalized.length <= limit) return [normalized];

  const chunks = [];
  let remaining = normalized;

  while (remaining.length > limit) {
    let splitAt = -1;

    // Prefer paragraph break
    const doubleNewline = remaining.lastIndexOf("\n\n", limit);
    if (doubleNewline >= Math.floor(limit * 0.4)) {
      splitAt = doubleNewline;
    }

    // Fallback to line break
    if (splitAt < 0) {
      const singleNewline = remaining.lastIndexOf("\n", limit);
      if (singleNewline >= Math.floor(limit * 0.4)) {
        splitAt = singleNewline;
      }
    }

    // Fallback to space break
    if (splitAt < 0) {
      const spaceIdx = remaining.lastIndexOf(" ", limit);
      if (spaceIdx >= Math.floor(limit * 0.4)) {
        splitAt = spaceIdx;
      }
    }

    // Hard split avoiding UTF-16 surrogate pair split
    if (splitAt <= 0) {
      splitAt = limit;
      const code = remaining.charCodeAt(splitAt - 1);
      if (code >= 0xd800 && code <= 0xdbff && splitAt > 1) {
        splitAt -= 1;
      }
    }

    const part = remaining.slice(0, splitAt).trimEnd();
    if (part) chunks.push(part);
    remaining = remaining.slice(splitAt).replace(/^\n+/, "");
  }

  if (remaining.length > 0) {
    chunks.push(remaining);
  }

  return chunks.length ? chunks : [""];
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason || new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export class TelegramApiError extends Error {
  constructor(method, status, description = "", retryAfter = 0) {
    super(`Telegram API ${method} failed (${status}): ${description || "Request error"}`);
    this.name = "TelegramApiError";
    this.method = method;
    this.status = status;
    this.description = description;
    this.retryAfter = retryAfter;
  }
}

export function createTelegramClient({
  botToken,
  apiBase = "https://api.telegram.org",
  fetchImpl = fetch,
  logger,
}) {
  if (!botToken) throw new Error("Telegram client requires botToken.");
  const baseUrl = `${apiBase.replace(/\/+$/, "")}/bot${botToken}`;

  async function callApi(method, payload = {}, { timeoutMs = 35_000, signal, maxRetries = 2 } = {}) {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const controller = new AbortController();
      const onCallerAbort = () => controller.abort(signal?.reason);
      if (signal?.aborted) onCallerAbort();
      else signal?.addEventListener("abort", onCallerAbort, { once: true });

      const timer = setTimeout(() => controller.abort(new Error(`Telegram ${method} timed out`)), timeoutMs);

      try {
        const response = await fetchImpl(`${baseUrl}/${method}`, {
          method: "POST",
          redirect: "error",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        const data = await response.json().catch(() => null);
        if (response.ok && data?.ok === true) {
          return data.result;
        }

        const status = response.status || Number(data?.error_code) || 500;
        const description = typeof data?.description === "string" ? data.description.slice(0, 240) : "";
        const retryAfter = Number(data?.parameters?.retry_after) || 0;

        if (status === 400 && /message is not modified/i.test(description)) {
          return null;
        }

        if (status === 429 && attempt < maxRetries) {
          const waitSec = Math.min(Math.max(1, retryAfter || 2), 15);
          logger?.warn("Telegram rate limited; backing off", { method, waitSec });
          await sleep(waitSec * 1000, signal);
          continue;
        }

        throw new TelegramApiError(method, status, "Request rejected", retryAfter);
      } catch (err) {
        if (err instanceof TelegramApiError) throw err;
        throw new TelegramApiError(method, 0, "Network request failed or timed out");
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onCallerAbort);
      }
    }
    throw new TelegramApiError(method, 429, "Rate limit retries exhausted");
  }

  async function sendAttachment(method,field,chatId, filename, contentBuffer, caption = "", { signal, mediaType = "application/octet-stream" } = {}) {
    if (!Buffer.isBuffer(contentBuffer) || contentBuffer.length > 2 * 1024 * 1024 || !/^[A-Za-z0-9_. -]{1,120}$/.test(filename)) {
      throw new TelegramApiError(method, 400, "Invalid or oversized output file");
    }
    const controller = new AbortController();
    const onCallerAbort = () => controller.abort(signal?.reason);
    if (signal?.aborted) onCallerAbort();
    else signal?.addEventListener("abort", onCallerAbort, { once: true });
    const timer = setTimeout(() => controller.abort(new Error("Telegram sendDocument timed out")), 35_000);

    try {
      const form = new FormData();
      form.append("chat_id", String(chatId));
      if (caption) form.append("caption", String(caption).slice(0, 1000));
      const blob = new Blob([contentBuffer], { type: mediaType });
      form.append(field, blob, filename);

      const response = await fetchImpl(`${baseUrl}/${method}`, {
        method: "POST",
        redirect: "error",
        body: form,
        signal: controller.signal,
      });
      const data = await response.json().catch(() => null);
      if (response.ok && data?.ok === true) {
        return data.result;
      }
      const status = response.status || Number(data?.error_code) || 500;
      const description = typeof data?.description === "string" ? data.description.slice(0, 240) : "";
      throw new TelegramApiError(method, status, "Request rejected");
    } catch (err) {
      if (err instanceof TelegramApiError) throw err;
      throw new TelegramApiError(method, 0, "Network request failed or timed out");
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onCallerAbort);
    }
  }

  const sendDocument=(...args)=>sendAttachment("sendDocument","document",...args);
  const sendPhoto=(...args)=>sendAttachment("sendPhoto","photo",...args);

  async function downloadFile(fileId, maxBytes = 2 * 1024 * 1024, { signal } = {}) {
    const chunks = [];
    try {
      const info = await callApi("getFile", { file_id: fileId }, { signal });
      if (!info?.file_path || info.file_size > maxBytes) throw new Error();
      const path = String(info.file_path);
      if (path.startsWith("/") || path.includes("..") || !/^[A-Za-z0-9_./-]+$/.test(path)) throw new Error();
      const downloadSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000);
      const response = await fetchImpl(`${apiBase}/file/bot${botToken}/${path}`, {
        signal: downloadSignal, redirect: "error",
      });
      if (!response.ok || Number(response.headers.get("content-length")) > maxBytes) {
        await response.body?.cancel(); throw new Error();
      }
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > maxBytes) { chunk.fill(0); throw new Error(); }
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks);
    } catch {
      throw new TelegramApiError("downloadFile", 400, "File unavailable, too large, or download timed out");
    } finally { for (const chunk of chunks) chunk.fill(0); chunks.length = 0; }
  }

  return {
    downloadFile,
    callApi,
    getMe: (opts) => callApi("getMe", {}, opts),
    getUpdates: ({ offset = 0, timeout = 25, allowedUpdates = ["message", "callback_query"] } = {}, opts = {}) =>
      callApi(
        "getUpdates",
        { offset, timeout, limit:16, allowed_updates: allowedUpdates },
        { ...opts, timeoutMs: (timeout + 10) * 1000 }
      ),
    setWebhook: ({ url, secretToken, allowedUpdates = ["message", "callback_query"] }, opts) =>
      callApi(
        "setWebhook",
        {
          url,
          ...(secretToken ? { secret_token: secretToken } : {}),
          allowed_updates: allowedUpdates,
        },
        opts
      ),
    deleteWebhook: ({ dropPendingUpdates = false } = {}, opts) =>
      callApi("deleteWebhook", { drop_pending_updates: dropPendingUpdates }, opts),
    setMyCommands: (commands, opts) => callApi("setMyCommands", { commands }, opts),
    sendChatAction: (chatId, action = "typing", opts) =>
      callApi("sendChatAction", { chat_id: chatId, action }, { ...opts, maxRetries: 0 }),
    deleteMessage: (chatId, messageId,opts) => callApi("deleteMessage", {chat_id:chatId,message_id:messageId},{timeoutMs:5000,maxRetries:0,...opts}),
    sendMessage: (chatId, text, extra = {}, opts) =>
      callApi(
        "sendMessage",
        {
          chat_id: chatId,
          text: String(text || "").slice(0, TELEGRAM_MAX_MESSAGE_LENGTH),
          ...extra,
        },
        opts
      ),
    editMessageText: (chatId, messageId, text, extra = {}, opts) =>
      callApi(
        "editMessageText",
        {
          chat_id: chatId,
          message_id: messageId,
          text: String(text || "").slice(0, TELEGRAM_MAX_MESSAGE_LENGTH),
          ...extra,
        },
        opts
      ),
    answerCallbackQuery: (callbackQueryId, text = "", opts) =>
      callApi(
        "answerCallbackQuery",
        {
          callback_query_id: callbackQueryId,
          ...(text ? { text: String(text).slice(0, 190) } : {}),
        },
        opts
      ),
    sendChunkedMessage: async (chatId, text, extra = {}, opts) => {
      const chunks = chunkTelegramMessage(text);
      const sent = [];
      for (let i = 0; i < chunks.length; i++) {
        const msgExtra = i === 0 ? extra : { ...extra, reply_markup: undefined, reply_to_message_id: undefined };
        const res = await callApi(
          "sendMessage",
          {
            chat_id: chatId,
            text: chunks[i],
            ...msgExtra,
          },
          opts
        );
        if (res) sent.push(res);
      }
      return sent;
    },
    sendDocument,
    sendPhoto,
  };
}
