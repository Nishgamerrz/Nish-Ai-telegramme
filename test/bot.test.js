import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { newDb } from "pg-mem";
import { createBotHandler } from "../src/bot.js";
import { loadConfig } from "../src/config.js";
import { createStore, runMigrations } from "../src/db.js";
import { createNishAiClient } from "../src/nishAiClient.js";
import { createConcurrencyLimiter, createUserRateLimiter } from "../src/rateLimiter.js";
import { createAppServer } from "../src/server.js";
import { chunkTelegramMessage, TELEGRAM_MAX_MESSAGE_LENGTH } from "../src/telegramClient.js";

function createMockTelegram() {
  let nextMsgId = 100;
  const sentMessages = [];
  const editedMessages = [];
  const sentDocuments = [];
  const callbackAnswers = [];

  return {
    sentMessages,
    editedMessages,
    sentDocuments,
    callbackAnswers,
    sendChatAction: async () => true,
    sendMessage: async (chatId, text, extra = {}) => {
      const msg = { message_id: nextMsgId++, chatId: String(chatId), text, extra };
      sentMessages.push(msg);
      return msg;
    },
    editMessageText: async (chatId, messageId, text, extra = {}) => {
      const edit = { chatId: String(chatId), messageId, text, extra };
      editedMessages.push(edit);
      return edit;
    },
    sendChunkedMessage: async (chatId, text, extra = {}) => {
      const chunks = chunkTelegramMessage(text, 4000);
      return chunks.map((chunk) => {
        const msg = { message_id: nextMsgId++, chatId: String(chatId), text: chunk, extra };
        sentMessages.push(msg);
        return msg;
      });
    },
    sendDocument: async (chatId, filename, contentBuffer, caption = "") => {
      const doc = {
        chatId: String(chatId),
        filename,
        content: contentBuffer.toString("utf8"),
        caption,
      };
      sentDocuments.push(doc);
      return doc;
    },
    answerCallbackQuery: async (id, text = "") => {
      callbackAnswers.push({ id, text });
      return true;
    },
  };
}

function createSseMockFetch(events) {
  return async () => {
    const encoder = new TextEncoder();
    let idx = 0;
    const stream = new ReadableStream({
      pull(controller) {
        if (idx >= events.length) {
          controller.close();
          return;
        }
        const ev = events[idx++];
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(ev)}\n\n`));
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  };
}

describe("Telegram Bot End-to-End Flows, Chunking, Consent, Groups & Rate Limits", () => {
  let store;
  let config;
  let telegram;

  beforeEach(async () => {
    const mem = newDb();
    const { Pool } = mem.adapters.createPg();
    const pool = new Pool();
    await runMigrations(pool);
    store = createStore(pool);

    config = loadConfig({
      TELEGRAM_BOT_TOKEN: "123456:mock_bot_token_for_tests_only",
      TEMPAICHAT_API_URL: "https://nishproductions.pages.dev/nishaichat/api/",
      TEMPAICHAT_API_TOKEN: "mock_tempaichat_token_placeholder",
      DATABASE_URL: "postgresql://localhost:5432/testdb",
      OWNER_TELEGRAM_IDS: "999999",
      USER_RATE_LIMIT_PER_MINUTE: "2",
      STREAM_EDIT_INTERVAL_MS: "500",
      RETENTION_DAYS: "30",
    });

    telegram = createMockTelegram();
  });

  it("chunks oversized messages cleanly within Telegram's 4096-character limit", () => {
    const longParagraphs = Array.from({ length: 40 }, (_, i) =>
      `Section ${i + 1}: ${"A".repeat(220)}`
    ).join("\n\n");

    const chunks = chunkTelegramMessage(longParagraphs, 4000);
    assert.ok(chunks.length >= 3);
    for (const chunk of chunks) {
      assert.ok(chunk.length <= TELEGRAM_MAX_MESSAGE_LENGTH);
      assert.ok(chunk.length <= 4000);
    }
  });

  it("stays stateless until user consents, then persists messages & tool statuses, exports JSON, and deletes on /forget", async () => {
    const aiClient = createNishAiClient({
      apiUrl: config.apiUrl,
      apiToken: config.apiToken,
      fetchImpl: createSseMockFetch([
        { type: "tool", id: 1, name: "search_web", state: "running" },
        { type: "tool", id: 1, name: "search_web", state: "complete" },
        { type: "content", delta: "First answer from Nish AI." },
        { type: "done" },
      ]),
    });

    const bot = createBotHandler({
      config,
      store,
      aiClient,
      telegram,
      rateLimiter: createUserRateLimiter({ maxPerMinute: 10 }),
      concurrencyLimiter: createConcurrencyLimiter({ maxConcurrent: 4 }),
      botInfo: { id: 42, username: "NishAiTestBot" },
    });

    // 1. User sends message BEFORE opting in -> answered, NOT persisted in DB
    await bot.handleUpdate({
      update_id: 1,
      message: {
        message_id: 10,
        date: 1700000000,
        from: { id: 501, is_bot: false },
        chat: { id: 501, type: "private" },
        text: "Stateless hello",
      },
    });

    const beforeConsentExport = await store.exportUserData("501");
    assert.equal(beforeConsentExport.messages.length, 0);

    // Check tool status appeared in Telegram updates
    const allTexts = [
      ...telegram.sentMessages.map((m) => m.text),
      ...telegram.editedMessages.map((m) => m.text),
    ];
    assert.ok(allTexts.some((t) => t.includes("Tool: search_web — running")));
    assert.ok(allTexts.some((t) => t.includes("Tool: search_web — completed")));
    assert.ok(allTexts.some((t) => t.includes("First answer from Nish AI.")));

    // 2. User opts in via /privacy on
    await bot.handleUpdate({
      update_id: 2,
      message: {
        message_id: 11,
        from: { id: 501, is_bot: false },
        chat: { id: 501, type: "private" },
        text: "/privacy on",
      },
    });

    // 3. User sends message AFTER opting in -> persisted with tool metadata
    await bot.handleUpdate({
      update_id: 3,
      message: {
        message_id: 12,
        date: 1700000100,
        from: { id: 501, is_bot: false },
        chat: { id: 501, type: "private" },
        text: "Remember this consented question",
      },
    });

    // 4. User exports via /export
    await bot.handleUpdate({
      update_id: 4,
      message: {
        message_id: 13,
        from: { id: 501, is_bot: false },
        chat: { id: 501, type: "private" },
        text: "/export",
      },
    });

    assert.equal(telegram.sentDocuments.length, 1);
    const exportedJson = JSON.parse(telegram.sentDocuments[0].content);
    assert.equal(exportedJson.messages.length, 2);
    assert.equal(exportedJson.messages[0].content, "Remember this consented question");
    assert.equal(exportedJson.messages[1].toolsMetadata[0].name, "search_web");
    assert.equal(exportedJson.messages[1].toolsMetadata[0].status, "completed");

    // 5. User runs /forget -> everything wiped
    await bot.handleUpdate({
      update_id: 5,
      message: {
        message_id: 14,
        from: { id: 501, is_bot: false },
        chat: { id: 501, type: "private" },
        text: "/forget",
      },
    });

    const afterForget = await store.exportUserData("501");
    assert.equal(afterForget.messages.length, 0);
    assert.equal(afterForget.consent.status, "unset");
  });

  it("does not silently record or reply to unaddressed group messages, only commands/mentions", async () => {
    let aiCallCount = 0;
    const aiClient = createNishAiClient({
      apiUrl: config.apiUrl,
      apiToken: config.apiToken,
      fetchImpl: async () => {
        aiCallCount += 1;
        return createSseMockFetch([
          { type: "content", delta: "Group answer!" },
          { type: "done" },
        ])();
      },
    });

    await store.setConsent("701", "granted");

    const bot = createBotHandler({
      config,
      store,
      aiClient,
      telegram,
      rateLimiter: createUserRateLimiter({ maxPerMinute: 10 }),
      concurrencyLimiter: createConcurrencyLimiter({ maxConcurrent: 4 }),
      botInfo: { id: 42, username: "NishAiTestBot" },
    });

    // Unaddressed group message -> completely ignored, not stored, no AI call
    await bot.handleUpdate({
      update_id: 10,
      message: {
        message_id: 50,
        from: { id: 701, is_bot: false },
        chat: { id: -10012345, type: "supergroup" },
        text: "Hey everyone in the group, casual chat here",
      },
    });

    assert.equal(aiCallCount, 0);
    const groupDataBefore = await store.exportUserData("701");
    assert.equal(groupDataBefore.messages.length, 0);

    // Explicit @mention -> processed!
    await bot.handleUpdate({
      update_id: 11,
      message: {
        message_id: 51,
        from: { id: 701, is_bot: false },
        chat: { id: -10012345, type: "supergroup" },
        text: "@NishAiTestBot What is 2+2?",
      },
    });

    assert.equal(aiCallCount, 1);
    const groupDataAfter = await store.exportUserData("701");
    assert.equal(groupDataAfter.messages.length, 2);
    assert.equal(groupDataAfter.messages[0].content, "What is 2+2?");

    // /export in group is refused so private history isn't leaked to the group
    const docCountBefore = telegram.sentDocuments.length;
    await bot.handleUpdate({
      update_id: 12,
      message: {
        message_id: 52,
        from: { id: 701, is_bot: false },
        chat: { id: -10012345, type: "supergroup" },
        text: "/export@NishAiTestBot",
      },
    });
    assert.equal(telegram.sentDocuments.length, docCountBefore);
    assert.match(telegram.sentMessages.at(-1).text, /private message/i);
  });

  it("enforces per-user rate limits and splits >4096 char final replies into multiple Telegram messages", async () => {
    const hugeReply = "Paragraph content. ".repeat(300); // ~5700 chars > 4096 limit
    const aiClient = createNishAiClient({
      apiUrl: config.apiUrl,
      apiToken: config.apiToken,
      fetchImpl: createSseMockFetch([
        { type: "content", delta: hugeReply },
        { type: "done" },
      ]),
    });

    let fakeNow = 1_000_000;
    const rateLimiter = createUserRateLimiter({
      maxPerMinute: 2,
      nowFn: () => fakeNow,
    });

    const bot = createBotHandler({
      config,
      store,
      aiClient,
      telegram,
      rateLimiter,
      concurrencyLimiter: createConcurrencyLimiter({ maxConcurrent: 4 }),
      botInfo: { id: 42, username: "NishAiTestBot" },
    });

    // Request 1: huge reply -> initial status message edited + 2nd overflow message sent
    await bot.handleUpdate({
      update_id: 20,
      message: {
        message_id: 60,
        from: { id: 801, is_bot: false },
        chat: { id: 801, type: "private" },
        text: "Write a long essay",
      },
    });

    assert.ok(telegram.sentMessages.length >= 2);
    for (const msg of telegram.sentMessages) {
      assert.ok(msg.text.length <= TELEGRAM_MAX_MESSAGE_LENGTH);
    }
    for (const edit of telegram.editedMessages) {
      assert.ok(edit.text.length <= TELEGRAM_MAX_MESSAGE_LENGTH);
    }

    // Request 2 (allowed, maxPerMinute = 2)
    fakeNow += 1000;
    await bot.handleUpdate({
      update_id: 21,
      message: {
        message_id: 61,
        from: { id: 801, is_bot: false },
        chat: { id: 801, type: "private" },
        text: "Second message",
      },
    });

    // Request 3 (rate-limited for user 801, while user 802 is NOT limited)
    fakeNow += 1000;
    await bot.handleUpdate({
      update_id: 22,
      message: {
        message_id: 62,
        from: { id: 801, is_bot: false },
        chat: { id: 801, type: "private" },
        text: "Third message too fast",
      },
    });
    assert.match(telegram.sentMessages.at(-1).text, /Rate limit reached/i);

    await bot.handleUpdate({
      update_id: 23,
      message: {
        message_id: 63,
        from: { id: 802, is_bot: false },
        chat: { id: 802, type: "private" },
        text: "Other user unaffected",
      },
    });
    assert.ok(!/Rate limit reached/i.test(telegram.sentMessages.at(-1).text));
  });

  it("verifies HTTP health endpoint and webhook secret authentication", async () => {
    const webhookConfig = loadConfig({
      TELEGRAM_BOT_TOKEN: "123456:mock_bot_token_for_tests_only",
      TEMPAICHAT_API_URL: "https://nishproductions.pages.dev/nishaichat/api/",
      TEMPAICHAT_API_TOKEN: "mock_tempaichat_token_placeholder",
      DATABASE_URL: "postgresql://localhost:5432/testdb",
      TELEGRAM_MODE: "webhook",
      TELEGRAM_WEBHOOK_URL: "https://example.suga.run/telegram/webhook",
      TELEGRAM_WEBHOOK_SECRET: "webhook_secret_token_123",
      HOST: "127.0.0.1",
      PORT: "0",
    });

    const receivedUpdates = [];
    const appServer = createAppServer({
      config: webhookConfig,
      store,
      botHandler: {
        handleUpdate: async (u) => {
          receivedUpdates.push(u);
        },
      },
    });

    const addr = await appServer.listen();
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const healthRes = await fetch(`${baseUrl}/health`);
      assert.equal(healthRes.status, 200);
      const healthBody = await healthRes.json();
      assert.equal(healthBody.ok, true);
      assert.equal(healthBody.db, "connected");

      // Missing/wrong secret -> 401
      const unauthRes = await fetch(`${baseUrl}/telegram/webhook`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": "wrong_secret",
        },
        body: JSON.stringify({ update_id: 99 }),
      });
      assert.equal(unauthRes.status, 401);
      assert.equal(receivedUpdates.length, 0);

      // Valid secret -> 200 & dispatched
      const authRes = await fetch(`${baseUrl}/telegram/webhook`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": "webhook_secret_token_123",
        },
        body: JSON.stringify({ update_id: 100 }),
      });
      assert.equal(authRes.status, 200);
      assert.equal(receivedUpdates.length, 1);
      assert.equal(receivedUpdates[0].update_id, 100);
    } finally {
      await appServer.close();
    }
  });
});
