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
  if (!text) return null;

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

export function buildPrivacyReply({ consentStatus, stats, retentionDays, autoPruneExpired, isGroup }) {
  const statusLabel =
    consentStatus === "granted"
      ? "Enabled (Opted In)"
      : consentStatus === "declined"
        ? "Disabled (Stateless Mode)"
        : "Not Set Yet (Stateless until you opt in)";

  const retentionNote =
    retentionDays > 0
      ? autoPruneExpired
        ? `Configured retention: ${retentionDays} days (automatic pruning of older messages is enabled).`
        : `Configured retention window: ${retentionDays} days (${stats.expiredMessages} message(s) older than ${retentionDays} days; never deleted silently — use /export or /prune_mine to manage).`
      : "Retention: Messages are kept in PostgreSQL until you run /forget or /clear (no silent auto-deletion).";

  const groupNote = isGroup
    ? "\n• Group privacy: The bot never silently records group chatter. It only processes explicit commands, @mentions, or direct replies, and stores only messages from users who individually opted in."
    : "";

  return [
    "🔒 Privacy & Conversation Memory",
    "",
    `• Memory status: ${statusLabel}`,
    `• Stored messages for your account: ${stats.totalMessages}`,
    `• Isolation: Your records are strictly isolated by your Telegram user ID and chat ID.`,
    `• What is stored (only with consent): Your messages to the bot, assistant replies, timestamps, and concise tool name/status metadata.`,
    `• Storage notice: Keeping every message forever requires growing PostgreSQL database storage (there is no unlimited storage). A compact rolling summary + bounded recent window is sent to the AI API while your full transcript stays in PostgreSQL.${groupNote}`,
    `• ${retentionNote}`,
    "",
    "Commands:",
    "• /privacy on — Opt in to saving chat history & rolling memory",
    "• /privacy off — Opt out (stateless mode; new chats won't be saved)",
    "• /export — Download all your saved messages & summaries as JSON",
    "• /clear — Clear saved history in this chat only",
    "• /forget — Permanently delete ALL your saved data across all chats",
  ].join("\n");
}

function buildConsentInlineKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: "✅ Enable Memory (Opt In)", callback_data: "consent:grant" },
        { text: "🚫 Stay Stateless (Opt Out)", callback_data: "consent:decline" },
      ],
    ],
  };
}

export function createBotHandler({
  config,
  store,
  aiClient,
  telegram,
  rateLimiter,
  concurrencyLimiter,
  logger,
  botInfo = { id: null, username: "" },
}) {
  let currentBotInfo = { ...botInfo };

  function setBotInfo(info) {
    if (info && typeof info === "object") {
      currentBotInfo = {
        id: info.id ?? currentBotInfo.id,
        username: info.username ?? currentBotInfo.username,
      };
    }
  }

  function isOwner(userId) {
    return config.ownerTelegramIds.has(String(userId));
  }

  async function handleCommand({ command, args, chatId, userId, isGroup, messageId }) {
    const uid = String(userId);
    const cid = String(chatId);

    switch (command) {
      case "start": {
        const consent = await store.getConsent(uid);
        const intro = [
          "👋 Welcome to Nish AI Telegram Bot!",
          "",
          "Send me any message (or use /ask <question> in groups) to chat with Nish AI with live streaming replies and real-time tool status updates.",
          "",
          `Memory status: ${
            consent.status === "granted"
              ? "✅ Enabled"
              : consent.status === "declined"
                ? "🚫 Disabled (Stateless)"
                : "⚙️ Not set yet (Stateless until you opt in)"
          }`,
          "Note: Saving conversation history uses durable PostgreSQL storage (which grows over time and is not unlimited). Choose below or manage anytime via /privacy, /export, and /forget.",
        ].join("\n");

        await telegram.sendMessage(cid, intro, {
          ...(consent.status === "unset" ? { reply_markup: buildConsentInlineKeyboard() } : {}),
          ...(messageId ? { reply_to_message_id: messageId } : {}),
        });
        return;
      }

      case "help": {
        const helpText = [
          "🤖 Nish AI Bot Commands",
          "",
          "• Send any text message in private chat to talk with Nish AI",
          "• /ask <prompt> — Ask Nish AI in a group (or @mention / reply to the bot)",
          "• /new or /clear — Clear saved memory for this chat and start fresh",
          "• /privacy [on|off] — View privacy details or toggle persistent chat memory",
          "• /export — Export your stored transcript & summary as a JSON file",
          "• /forget — Delete all stored messages, summaries, and records for your account",
          ...(config.retentionDays > 0
            ? [`• /prune_mine — Delete your messages older than ${config.retentionDays} days`]
            : []),
          ...(isOwner(uid) ? ["• /admin_stats — View aggregate database & bot stats (Owner only)"] : []),
        ].join("\n");
        await telegram.sendMessage(cid, helpText, messageId ? { reply_to_message_id: messageId } : {});
        return;
      }

      case "privacy":
      case "consent": {
        const sub = String(args || "").trim().toLowerCase();
        if (sub === "on" || sub === "enable" || sub === "optin" || sub === "grant" || sub === "yes") {
          await store.setConsent(uid, "granted");
          await telegram.sendMessage(
            cid,
            "✅ Persistent memory is now ENABLED for your account.\nYour messages, assistant replies, timestamps, and tool status metadata will be saved in PostgreSQL so Nish AI can maintain context. Use /export anytime to download your data or /forget to delete everything.",
            messageId ? { reply_to_message_id: messageId } : {}
          );
          return;
        }
        if (sub === "off" || sub === "disable" || sub === "optout" || sub === "decline" || sub === "no") {
          await store.setConsent(uid, "declined");
          await telegram.sendMessage(
            cid,
            "🚫 Persistent memory is now DISABLED (Stateless Mode).\nNew messages will not be saved to the database. Existing saved data (if any) remains untouched until you run /forget.",
            messageId ? { reply_to_message_id: messageId } : {}
          );
          return;
        }

        const consent = await store.getConsent(uid);
        const stats = await store.getUserStorageStats(uid, config.retentionDays);
        const text = buildPrivacyReply({
          consentStatus: consent.status,
          stats,
          retentionDays: config.retentionDays,
          autoPruneExpired: config.autoPruneExpired,
          isGroup,
        });
        await telegram.sendMessage(cid, text, {
          reply_markup: buildConsentInlineKeyboard(),
          ...(messageId ? { reply_to_message_id: messageId } : {}),
        });
        return;
      }

      case "clear":
      case "new": {
        const result = await store.clearChatHistory(uid, cid);
        await telegram.sendMessage(
          cid,
          `🧹 Cleared this chat's saved conversation context (${result.deletedMessages} message(s) removed).`,
          messageId ? { reply_to_message_id: messageId } : {}
        );
        return;
      }

      case "forget": {
        const result = await store.forgetUser(uid, { keepDeclinedConsent: false });
        await telegram.sendMessage(
          cid,
          `🗑️ Deleted all your saved data across all chats (${result.deletedMessages} message(s) and ${result.deletedSessions} session(s) removed). Your consent state has been reset to stateless.`,
          messageId ? { reply_to_message_id: messageId } : {}
        );
        return;
      }

      case "export": {
        if (isGroup) {
          await telegram.sendMessage(
            cid,
            "🔐 For your privacy, please run /export in a direct private message with me so your transcript is not posted to a group chat.",
            messageId ? { reply_to_message_id: messageId } : {}
          );
          return;
        }
        const exported = await store.exportUserData(uid);
        const jsonBytes = Buffer.from(JSON.stringify(exported, null, 2), "utf8");
        const safeDate = new Date().toISOString().slice(0, 10);
        await telegram.sendDocument(
          cid,
          `nish-ai-export-${uid}-${safeDate}.json`,
          jsonBytes,
          `📦 Exported ${exported.messages.length} message(s) across ${exported.sessions.length} chat session(s).`
        );
        return;
      }

      case "prune_mine": {
        if (config.retentionDays <= 0) {
          await telegram.sendMessage(
            cid,
            "RETENTION_DAYS is currently 0 (no age threshold configured). You can use /export to back up and /clear or /forget to delete history.",
            messageId ? { reply_to_message_id: messageId } : {}
          );
          return;
        }
        const pruned = await store.pruneExpiredMessages(config.retentionDays, { userId: uid });
        await telegram.sendMessage(
          cid,
          `🧹 Deleted ${pruned.deletedMessages} of your message(s) older than ${config.retentionDays} days.`,
          messageId ? { reply_to_message_id: messageId } : {}
        );
        return;
      }

      case "admin_stats": {
        if (!isOwner(uid)) {
          await telegram.sendMessage(cid, "⛔ This command is restricted to bot owners.");
          return;
        }
        const globalStats = await store.getGlobalStats();
        const statsMsg = [
          "📊 Bot Admin Statistics",
          `• Consented users: ${globalStats.consentedUsers}`,
          `• Active chat sessions: ${globalStats.activeSessions}`,
          `• Total stored messages: ${globalStats.storedMessages}`,
          `• Active streams: ${concurrencyLimiter.activeCount} (queued: ${concurrencyLimiter.queuedCount})`,
          `• Retention config: ${config.retentionDays > 0 ? `${config.retentionDays} days (auto-prune: ${config.autoPruneExpired})` : "indefinite (manual /forget)"}`,
        ].join("\n");
        await telegram.sendMessage(cid, statsMsg, messageId ? { reply_to_message_id: messageId } : {});
        return;
      }

      default:
        await telegram.sendMessage(
          cid,
          "Unknown command. Use /help to see available commands.",
          messageId ? { reply_to_message_id: messageId } : {}
        );
    }
  }

  async function handleChatPrompt({ prompt, chatId, userId, chatType, messageId, messageDate }) {
    const uid = String(userId);
    const cid = String(chatId);
    const trimmedPrompt = String(prompt || "").trim();

    if (!trimmedPrompt) {
      await telegram.sendMessage(
        cid,
        "Please include a message after the command (for example: `/ask Explain quantum computing`).",
        messageId ? { reply_to_message_id: messageId } : {}
      );
      return;
    }

    if (trimmedPrompt.length > 8_000) {
      await telegram.sendMessage(
        cid,
        "Your message is over 8,000 characters. Please shorten it or split it into smaller questions.",
        messageId ? { reply_to_message_id: messageId } : {}
      );
      return;
    }

    const rateCheck = rateLimiter.check(uid);
    if (rateCheck.limited) {
      await telegram.sendMessage(
        cid,
        `⏳ Rate limit reached. Please wait ${rateCheck.retryAfterSeconds}s before sending another message.`,
        messageId ? { reply_to_message_id: messageId } : {}
      );
      return;
    }

    const consent = await store.getConsent(uid);
    const persistAllowed = consent.status === "granted";

    let rollingSummary = "";
    let historyMessages = [];
    if (persistAllowed) {
      const ctx = await store.getContextForChat(uid, cid, config.recentMessageWindow);
      rollingSummary = ctx.rollingSummary;
      historyMessages = ctx.recentMessages.map((m) => ({
        role: m.role,
        content: m.content,
      }));
    }

    const apiMessages = [
      ...historyMessages,
      { role: "user", content: trimmedPrompt },
    ];

    let statusMessageId = null;
    let lastSentPreview = "";
    let lastEditAt = 0;
    let pendingEditTimer = null;
    let currentPreviewContent = "";
    let currentToolLines = [];
    let editChain = Promise.resolve();

    const clearPendingTimer = () => {
      if (pendingEditTimer) {
        clearTimeout(pendingEditTimer);
        pendingEditTimer = null;
      }
    };

    const pushTelegramUpdate = (force = false, finished = false) => {
      const rendered = renderStreamingPreview(currentPreviewContent, currentToolLines, { finished });
      if (rendered === lastSentPreview && statusMessageId !== null) {
        return editChain;
      }

      const now = Date.now();
      const elapsed = now - lastEditAt;

      if (!force && statusMessageId !== null && elapsed < config.streamEditIntervalMs) {
        if (!pendingEditTimer) {
          const delay = Math.max(50, config.streamEditIntervalMs - elapsed);
          pendingEditTimer = setTimeout(() => {
            pendingEditTimer = null;
            pushTelegramUpdate(true, false);
          }, delay);
        }
        return editChain;
      }

      clearPendingTimer();
      lastEditAt = now;
      lastSentPreview = rendered;

      editChain = editChain
        .catch(() => {})
        .then(async () => {
          if (statusMessageId === null) {
            const sent = await telegram.sendMessage(
              cid,
              rendered,
              messageId ? { reply_to_message_id: messageId } : {}
            );
            if (sent?.message_id) {
              statusMessageId = sent.message_id;
            }
          } else {
            await telegram.editMessageText(cid, statusMessageId, rendered);
          }
        })
        .catch((err) => {
          logger?.warn("Failed to update streaming Telegram message", { error: err });
        });

      return editChain;
    };

    // Send typing indicator best-effort
    telegram.sendChatAction(cid, "typing").catch(() => {});

    try {
      const result = await concurrencyLimiter.run(async () => {
        // Send initial placeholder so user sees immediate responsiveness
        await pushTelegramUpdate(true, false);

        return await aiClient.streamChat({
          messages: apiMessages,
          memorySummary: rollingSummary,
          onContent: async (accumulatedText) => {
            currentPreviewContent = accumulatedText;
            await pushTelegramUpdate(false, false);
          },
          onToolStatus: async ({ tools }) => {
            currentToolLines = tools.map((t) => formatToolStatusLine(t.name, t.status));
            // Immediately or throttled push tool transitions so user sees running/completed/failed
            await pushTelegramUpdate(true, false);
          },
        });
      });

      clearPendingTimer();
      await editChain;

      const finalTools = result.tools || [];
      const finalToolLines = finalTools.map((t) => formatToolStatusLine(t.name, t.status));
      const toolHeader = finalToolLines.length > 0 ? `${finalToolLines.join("\n")}\n\n` : "";
      const answerBody = result.content || "(No text response returned.)";
      const combinedFinal = `${toolHeader}${answerBody}`;

      const chunks = chunkTelegramMessage(combinedFinal, 4000);

      if (statusMessageId !== null) {
        if (chunks[0] !== lastSentPreview) {
          await telegram.editMessageText(cid, statusMessageId, chunks[0]).catch(async () => {
            await telegram.sendMessage(cid, chunks[0]);
          });
        }
        for (let i = 1; i < chunks.length; i++) {
          await telegram.sendMessage(cid, chunks[i]);
        }
      } else {
        await telegram.sendChunkedMessage(
          cid,
          combinedFinal,
          messageId ? { reply_to_message_id: messageId } : {}
        );
      }

      if (persistAllowed) {
        const userTs = messageDate ? new Date(messageDate * 1000) : new Date();
        const assistantTs = new Date();
        await store.appendTurn({
          userId: uid,
          chatId: cid,
          chatType,
          userContent: trimmedPrompt,
          assistantContent: answerBody,
          toolsMetadata: finalTools,
          userTimestamp: userTs,
          assistantTimestamp: assistantTs,
        });

        // Update rolling summary asynchronously without blocking the user
        store
          .maybeUpdateRollingSummary({
            userId: uid,
            chatId: cid,
            recentWindow: config.recentMessageWindow,
            summaryBatchSize: config.summaryBatchMessages,
            summarizeFn: aiClient.summarizeConversation,
          })
          .catch((err) => {
            logger?.warn("Background summary update failed", { error: err });
          });

        if (config.retentionDays > 0 && config.autoPruneExpired) {
          store.pruneExpiredMessages(config.retentionDays, { userId: uid }).catch((err) => {
            logger?.warn("Auto-prune failed", { error: err });
          });
        }
      } else if (consent.status === "unset" && chatType === "private") {
        // Gentle one-line opt-in prompt via inline buttons on a separate notice only if unset?
        // Actually, let's not spam every turn! Only mention /privacy in /start, or attach inline keyboard on first unset interaction?
        // Wait: if we set consent_status or keep it unset, let's check if we should show an unobtrusive button on the reply if single chunk!
      }
    } catch (err) {
      clearPendingTimer();
      await editChain;

      const safeUserMessage =
        err instanceof NishAiError
          ? err.userMessage
          : err?.code === "QUEUE_FULL"
            ? "⏳ The bot is handling too many simultaneous chats right now. Please try again in a few seconds."
            : "⚠️ Sorry, Nish AI could not complete your request right now. Please try again shortly.";

      logger?.warn("Chat turn failed safely", {
        code: err?.code || "UNKNOWN",
        status: err?.status || 0,
      });

      const errorDisplay =
        currentToolLines.length > 0
          ? `${currentToolLines.join("\n")}\n\n${safeUserMessage}`
          : safeUserMessage;

      if (statusMessageId !== null) {
        await telegram.editMessageText(cid, statusMessageId, errorDisplay).catch(async () => {
          await telegram.sendMessage(cid, safeUserMessage);
        });
      } else {
        await telegram.sendMessage(
          cid,
          errorDisplay,
          messageId ? { reply_to_message_id: messageId } : {}
        ).catch(() => {});
      }
    }
  }

  async function handleCallbackQuery(callbackQuery) {
    const queryId = callbackQuery?.id;
    const data = String(callbackQuery?.data || "");
    const userId = callbackQuery?.from?.id;
    const chatId = callbackQuery?.message?.chat?.id;
    const messageId = callbackQuery?.message?.message_id;

    if (!queryId || userId === undefined || chatId === undefined) return;
    const uid = String(userId);
    const cid = String(chatId);

    if (data === "consent:grant") {
      await store.setConsent(uid, "granted");
      await telegram.answerCallbackQuery(queryId, "Memory enabled!");
      const confirmation =
        "✅ Conversation memory is now ENABLED for your account.\nMessages, replies, timestamps, and tool status metadata will be saved in PostgreSQL. Use /export or /forget anytime.";
      if (messageId) {
        await telegram.editMessageText(cid, messageId, confirmation).catch(async () => {
          await telegram.sendMessage(cid, confirmation);
        });
      } else {
        await telegram.sendMessage(cid, confirmation);
      }
      return;
    }

    if (data === "consent:decline") {
      await store.setConsent(uid, "declined");
      await telegram.answerCallbackQuery(queryId, "Stateless mode active.");
      const confirmation =
        "🚫 Conversation memory is DISABLED (Stateless Mode).\nYour chats will not be saved in the database. Use `/privacy on` anytime if you change your mind.";
      if (messageId) {
        await telegram.editMessageText(cid, messageId, confirmation).catch(async () => {
          await telegram.sendMessage(cid, confirmation);
        });
      } else {
        await telegram.sendMessage(cid, confirmation);
      }
      return;
    }

    await telegram.answerCallbackQuery(queryId);
  }

  async function handleUpdate(update) {
    if (!update || typeof update !== "object") return;

    try {
      if (update.callback_query) {
        await handleCallbackQuery(update.callback_query);
        return;
      }

      const message = update.message;
      if (!message || !message.from || message.from.is_bot) return;

      const chatId = message.chat?.id;
      const userId = message.from?.id;
      if (chatId === undefined || userId === undefined) return;

      const chatType = String(message.chat?.type || "private");
      const isGroup = chatType === "group" || chatType === "supergroup";
      const text = String(message.text || message.caption || "").trim();
      if (!text) return;

      if (isGroup) {
        const extracted = extractGroupPrompt(message, currentBotInfo.username, currentBotInfo.id);
        if (!extracted) return; // Ignore unaddressed group messages completely

        if (extracted.type === "command") {
          await handleCommand({
            command: extracted.command,
            args: extracted.args,
            chatId,
            userId,
            isGroup: true,
            messageId: message.message_id,
          });
          return;
        }

        await handleChatPrompt({
          prompt: extracted.prompt,
          chatId,
          userId,
          chatType,
          messageId: message.message_id,
          messageDate: message.date,
        });
        return;
      }

      // Private chat
      const parsedCmd = parseCommand(text, currentBotInfo.username);
      if (parsedCmd) {
        if (parsedCmd.ignoredForOtherBot) return;
        if (parsedCmd.command === "ask" || parsedCmd.command === "chat") {
          await handleChatPrompt({
            prompt: parsedCmd.args,
            chatId,
            userId,
            chatType,
            messageId: message.message_id,
            messageDate: message.date,
          });
          return;
        }
        await handleCommand({
          command: parsedCmd.command,
          args: parsedCmd.args,
          chatId,
          userId,
          isGroup: false,
          messageId: message.message_id,
        });
        return;
      }

      await handleChatPrompt({
        prompt: text,
        chatId,
        userId,
        chatType,
        messageId: message.message_id,
        messageDate: message.date,
      });
    } catch (err) {
      logger?.error("Unhandled error processing Telegram update", { error: err });
    }
  }

  return {
    handleUpdate,
    setBotInfo,
  };
}
