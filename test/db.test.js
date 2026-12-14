import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { newDb } from "pg-mem";
import { createStore, runMigrations } from "../src/db.js";

function createTestPool() {
  const mem = newDb();
  const { Pool } = mem.adapters.createPg();
  return new Pool();
}

describe("PostgreSQL Store: Migrations, Isolation, Rolling Summary, Consent, Deletion & Export", () => {
  let pool;
  let store;

  beforeEach(async () => {
    pool = createTestPool();
    await runMigrations(pool);
    store = createStore(pool);
  });

  it("applies migrations idempotently", async () => {
    const secondRun = await runMigrations(pool);
    assert.deepEqual(secondRun, []);
  });

  it("strictly isolates users and chats, persists messages, timestamps, and tool metadata", async () => {
    await store.setConsent("1001", "granted");
    await store.setConsent("2002", "granted");

    const t1 = new Date("2026-12-14T08:00:00.000Z");
    const t2 = new Date("2026-12-14T08:00:05.000Z");

    await store.appendTurn({
      userId: "1001",
      chatId: "chat_A",
      chatType: "private",
      userContent: "Alice secret project Alpha",
      assistantContent: "Noted Alpha.",
      toolsMetadata: [{ name: "search_web", status: "completed", updatedAt: t2.toISOString() }],
      userTimestamp: t1,
      assistantTimestamp: t2,
    });

    await store.appendTurn({
      userId: "2002",
      chatId: "chat_B",
      chatType: "private",
      userContent: "Bob private plan Beta",
      assistantContent: "Noted Beta.",
      toolsMetadata: [],
    });

    // Same group chat ID, two different users -> isolated!
    await store.appendTurn({
      userId: "1001",
      chatId: "group_999",
      chatType: "supergroup",
      userContent: "Alice group question",
      assistantContent: "Alice group reply",
    });

    await store.appendTurn({
      userId: "2002",
      chatId: "group_999",
      chatType: "supergroup",
      userContent: "Bob group question",
      assistantContent: "Bob group reply",
    });

    const alicePrivate = await store.getContextForChat("1001", "chat_A", 10);
    assert.equal(alicePrivate.recentMessages.length, 2);
    assert.equal(alicePrivate.recentMessages[0].content, "Alice secret project Alpha");
    assert.equal(alicePrivate.recentMessages[1].toolsMetadata[0].name, "search_web");
    assert.equal(alicePrivate.recentMessages[1].toolsMetadata[0].status, "completed");

    const aliceGroup = await store.getContextForChat("1001", "group_999", 10);
    assert.equal(aliceGroup.recentMessages.length, 2);
    assert.ok(aliceGroup.recentMessages.every((m) => !m.content.includes("Bob")));

    const bobExport = await store.exportUserData("2002");
    assert.equal(bobExport.telegramUserId, "2002");
    assert.equal(bobExport.messages.length, 4);
    assert.ok(bobExport.messages.every((m) => !m.content.includes("Alice")));
  });

  it("maintains full transcript in DB while generating a rolling summary and bounded recent window", async () => {
    await store.setConsent("555", "granted");

    // Insert 7 turns = 14 messages
    for (let i = 1; i <= 7; i++) {
      await store.appendTurn({
        userId: "555",
        chatId: "555",
        userContent: `User turn ${i}`,
        assistantContent: `Assistant turn ${i}`,
      });
    }

    const updated = await store.maybeUpdateRollingSummary({
      userId: "555",
      chatId: "555",
      recentWindow: 6,
      summaryBatchSize: 4,
      summarizeFn: async ({ messages }) => `Summary of ${messages.length} older messages`,
    });

    assert.equal(updated, true);

    const ctx = await store.getContextForChat("555", "555", 6);
    assert.equal(ctx.rollingSummary, "Summary of 4 older messages");
    assert.equal(ctx.recentMessages.length, 6);
    assert.equal(ctx.recentMessages[0].content, "User turn 5");
    assert.equal(ctx.recentMessages[5].content, "Assistant turn 7");

    // Full transcript (all 14 messages) is preserved in the database!
    const exported = await store.exportUserData("555");
    assert.equal(exported.messages.length, 14);
  });

  it("deletes all user records on forgetUser without affecting other users", async () => {
    await store.setConsent("777", "granted");
    await store.setConsent("888", "granted");

    await store.appendTurn({
      userId: "777",
      chatId: "777",
      userContent: "Delete me",
      assistantContent: "Will be deleted",
    });
    await store.appendTurn({
      userId: "888",
      chatId: "888",
      userContent: "Keep me",
      assistantContent: "Still here",
    });

    const del = await store.forgetUser("777");
    assert.equal(del.deletedMessages, 2);
    assert.equal(del.deletedSessions, 1);

    const consent777 = await store.getConsent("777");
    assert.equal(consent777.status, "unset");

    const exp777 = await store.exportUserData("777");
    assert.equal(exp777.messages.length, 0);
    assert.equal(exp777.sessions.length, 0);

    const exp888 = await store.exportUserData("888");
    assert.equal(exp888.messages.length, 2);
  });
});
