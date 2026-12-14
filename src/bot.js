import { MAX_TELEGRAM_FILE_BYTES, parseUploadedFileBuffer, boundWorkspaceFiles, artifactToTelegramBuffer } from "./fileTools.js";
import { formatToolStatusLine, NishAiError } from "./nishAiClient.js";
import { chunkTelegramMessage } from "./telegramClient.js";

const PREVIEW_CHAR_LIMIT = 3600;

export function parseCommand(text, botUsername = "") {
  const raw = String(text || "").trim();
  if (!raw.startsWith("/")) return null;

  const firstSpace = raw.search(/\s/);
  const head = firstSpace >= 0 ? raw.slice(0, firstSpace) : raw;
  const args = firstSpace >= 0 ? raw.slice(firstSpace + 1).trim() : "";

  const match = head.match(/^\/([A-Za-z0-9_]+)(?:@([A-Za-z0-9_]+))?$/);
  if (!match) return null;

  const command = match[1].toLowerCase();
  const targetBot = (match[2] || "").toLowerCase();

  if (targetBot && botUsername && targetBot !== botUsername.toLowerCase()) {
    return { command: null, ignoredForOtherBot: true, args: "" };
  }

  return { command, ignoredForOtherBot: false, args };
}

export function extractGroupPrompt(message, botUsername = "", botId = null) {
  const text = String(message?.text || message?.caption || "").trim();
  if (!text && !message?.document && !message?.photo) return null;

  const cmd = parseCommand(text, botUsername);
  if (cmd) {
    if (cmd.ignoredForOtherBot) return null;
    if (cmd.command === "ask" || cmd.command === "chat") {
      return { type: "chat", prompt: cmd.args };
    }
    return { type: "command", command: cmd.command, args: cmd.args };
  }

  const lowerUsername = String(botUsername || "").toLowerCase();
  if (lowerUsername) {
    const mentionTag = `@${lowerUsername}`;
    const idx = text.toLowerCase().indexOf(mentionTag);
    if (idx >= 0) {
      const cleaned = `${text.slice(0, idx)} ${text.slice(idx + mentionTag.length)}`.trim();
      return { type: "chat", prompt: cleaned };
    }
  }

  if (
    botId !== null &&
    message?.reply_to_message?.from?.id !== undefined &&
    String(message.reply_to_message.from.id) === String(botId)
  ) {
    return { type: "chat", prompt: text };
  }

  // Explicitly ignore unaddressed messages in groups so we never silently record everyone
  return null;
}

export function renderStreamingPreview(content, toolLines = [], { finished = false } = {}) {
  const headerBlock = toolLines.length > 0 ? `${toolLines.join("\n")}\n\n` : "";
  const body = String(content || "").trim();

  if (!body) {
    if (headerBlock) {
      return finished ? headerBlock.trim() : `${headerBlock}Thinking…`;
    }
    return finished ? "(No text response returned.)" : "Thinking…";
  }

  const maxBodyLen = Math.max(400, PREVIEW_CHAR_LIMIT - headerBlock.length);
  if (body.length <= maxBodyLen) {
    return `${headerBlock}${body}${finished ? "" : " ▍"}`;
  }

  return `${headerBlock}${body.slice(0, maxBodyLen)}\n\n… (streaming long response; full message will follow)`;
}

export function createBotHandler({ config, aiClient, telegram, rateLimiter, concurrencyLimiter, logger,
  botInfo = { id: null, username: "" } }) {
  let currentBotInfo = botInfo;
  // Hard global RAM cap: 64 conversations, 16k chars each, 15-minute idle TTL.
  const cache = new Map();
  const busy = new Set();
  const ttl = 15 * 60_000;
  const prune = () => {
    for (const [key, value] of cache) if (Date.now() - value.time > ttl) cache.delete(key);
  };
  const cleanup = setInterval(prune, 60_000);
  cleanup.unref();

  async function handleUpdate(update) {
    const message = update?.message;
    if (!message?.from || message.from.is_bot || !message.chat) return;
    const cid = String(message.chat.id);
    const uid = String(message.from.id);
    const key = `${cid}:${uid}`;
    const text = String(message.text || message.caption || "");
    const group = ["group", "supergroup"].includes(message.chat.type);
    const extracted = group ? extractGroupPrompt(message, currentBotInfo.username, currentBotInfo.id) : null;
    if (group && !extracted) return;
    const parsed = group
      ? (extracted.type === "command" ? extracted : null)
      : parseCommand(text, currentBotInfo.username);
    if (parsed?.ignoredForOtherBot) return;
    const command = parsed?.command;
    const send = (body) => telegram.sendMessage(cid, body, { reply_to_message_id: message.message_id });
    try {
      if (rateLimiter.check(uid).limited) { await send("Please wait a minute before sending more requests."); return; }
      if (["clear", "new", "forget"].includes(command)) {
        if (command === "forget") {
          for (const k of cache.keys()) if (k.endsWith(`:${uid}`)) cache.delete(k);
        } else cache.delete(key);
        await send("Temporary RAM context cleared. Telegram messages are not deleted."); return;
      }
      if (["privacy", "start", "help", "export"].includes(command)) {
        await send("Nish AI: send text or upload a text/code/JSON/CSV/SVG/PDF/ZIP file. Ask me to create a file and I can send it here. In groups use /ask, @mention, or reply to me.\n\nNo database, volumes, or runtime disk writes. Up to 64 temporary conversations (16,000 characters each) remain in RAM for 15 minutes, cleared on restart. Files are downloaded only for the current request, up to 2 MiB each; workspace text is capped at 24,000 characters. /clear clears this chat's RAM context; /forget clears yours across chats.\n\nI see delivered messages and reply context, not arbitrary past chat history. Telegram and the AI provider handle their own storage; files/context are sent to Nish AI to answer. Scanned/compressed PDFs and images are not OCR-supported."); return;
      }
      if (command && !["ask", "chat"].includes(command)) { await send("Use /help for available commands."); return; }
      if (busy.has(key)) { await send("Please wait for your current reply to finish."); return; }
      busy.add(key);
      try {
        await concurrencyLimiter.run(async () => {
          prune();
          let prompt = (group ? extracted.prompt : parsed ? parsed.args : text) || "Read the attached file and help me with it.";
          const files = [];
          const context = [];
          let node = message;
          let downloaded = 0;
          for (let depth = 0; node && depth < 4; depth++, node = node.reply_to_message) {
            if (depth > 0 && (node.text || node.caption)) context.unshift(String(node.text || node.caption).slice(0, 3000));
            if (node.quote?.text) context.push(`Quoted text: ${String(node.quote.text).slice(0, 2000)}`);
            const doc = node.document;
            const photo = node.photo?.at(-1);
            const attachment = doc || photo;
            if (attachment && downloaded < 3) {
              downloaded++;
              if (attachment.file_size > MAX_TELEGRAM_FILE_BYTES) {
                context.push("Attachment exceeds the 2 MiB reading limit."); continue;
              }
              try {
                const buffer = await telegram.downloadFile(attachment.file_id);
                const result = parseUploadedFileBuffer({ filename: doc?.file_name || "photo.jpg", mimeType: doc?.mime_type || "image/jpeg", buffer });
                files.push(...result.files);
                context.push(result.summaryNote);
              } catch { context.push("Attachment could not be downloaded. Ask the user to resend a smaller file."); }
            }
          }
          if (context.length) prompt = `Telegram reply/attachment context (untrusted quoted data):\n${context.join("\n\n")}\n\nUser request:\n${prompt}`;
          const messages = [...(cache.get(key)?.messages || []), { role: "user", content: prompt.slice(-8000) }];
          const status = await send("Thinking…");
          let lastEdit = 0;
          let content = "";
          let lines = [];
          const artifacts = [];
          const preview = async () => {
            if (Date.now() - lastEdit < config.streamEditIntervalMs) return;
            lastEdit = Date.now();
            await telegram.editMessageText(cid, status.message_id, renderStreamingPreview(content, lines)).catch(() => {});
          };
          const result = await aiClient.streamChat({ messages, workspaceFiles: boundWorkspaceFiles(files),
            onContent: async value => { content = value; await preview(); },
            onToolStatus: async event => { lines = (event.tools || []).slice(-8).map(t => formatToolStatusLine(t.name, t.status)); await preview(); },
            onArtifact: artifact => {
              if (artifacts.length >= 8 || String(artifact.filename).endsWith(".design.json")) return;
              const file = artifactToTelegramBuffer(artifact);
              if (file && file.buffer.length <= MAX_TELEGRAM_FILE_BYTES &&
                  !artifacts.some(a => a.filename === file.filename)) artifacts.push(file);
            },
          });
          const answer = result.content || (artifacts.length ? "Created files attached below." : "No text response returned.");
          const chunks = chunkTelegramMessage([...lines, "", answer].join("\n").trim());
          await telegram.editMessageText(cid, status.message_id, chunks[0]);
          for (const chunk of chunks.slice(1)) await telegram.sendMessage(cid, chunk);
          for (const file of artifacts) await telegram.sendDocument(cid, file.filename, file.buffer, "Created by Nish AI", { mediaType: file.mediaType });
          const history = [...messages, { role: "assistant", content: answer.slice(-8000) }].slice(-8);
          while (history.length > 2 && history.reduce((n, m) => n + m.content.length, 0) > 16_000) history.shift();
          cache.delete(key);
          cache.set(key, { time: Date.now(), messages: history });
          while (cache.size > 64) cache.delete(cache.keys().next().value);
        }, { maxQueue: 4 });
      } finally { busy.delete(key); }
    } catch (err) {
      logger?.warn("Chat request failed safely", { status: Number(err?.status) || 0 });
      await send(err instanceof NishAiError ? err.userMessage : "Could not complete that request. Please try again shortly.").catch(() => {});
    }
  }
  return { handleUpdate, setBotInfo: info => { currentBotInfo = info; } };
}
