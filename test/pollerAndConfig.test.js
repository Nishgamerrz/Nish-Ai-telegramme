import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.js";
import { createPollingRunner } from "../src/poller.js";

describe("Configuration Validation & Long-Polling Runner", () => {
  it("validates required environment variables and safe bounds", () => {
    assert.throws(
      () => loadConfig({}),
      /TELEGRAM_BOT_TOKEN is required/
    );

    assert.throws(
      () =>
        loadConfig({
          TELEGRAM_BOT_TOKEN: "123:abc",
          TEMPAICHAT_API_TOKEN: "",
          DATABASE_URL: "postgresql://localhost/db",
        }),
      /TEMPAICHAT_API_TOKEN is required/
    );

    assert.throws(
      () =>
        loadConfig({
          TELEGRAM_BOT_TOKEN: "123:abc",
          TEMPAICHAT_API_TOKEN: "short_ok",
          DATABASE_URL: "",
        }),
      /DATABASE_URL is required/
    );

    // Accepts non-empty TEMPAICHAT_API_TOKEN shorter than 32 chars (matching deployed API behavior)
    const cfg = loadConfig({
      TELEGRAM_BOT_TOKEN: "123:abc",
      TEMPAICHAT_API_TOKEN: "short_token_ok",
      DATABASE_URL: "postgresql://localhost:5432/db",
      OWNER_TELEGRAM_IDS: "111, 222",
    });
    assert.equal(cfg.apiToken, "short_token_ok");
    assert.ok(cfg.ownerTelegramIds.has("111"));
    assert.ok(cfg.ownerTelegramIds.has("222"));
    assert.equal(cfg.telegramMode, "polling");
  });

  it("polls getUpdates, advances offset, and shuts down gracefully", async () => {
    let webhookDeleted = false;
    const seenOffsets = [];
    const handledIds = [];

    const mockTelegram = {
      deleteWebhook: async () => {
        webhookDeleted = true;
        return true;
      },
      getUpdates: async ({ offset }, { signal }) => {
        seenOffsets.push(offset);
        if (seenOffsets.length === 1) {
          return [{ update_id: 500 }, { update_id: 501 }];
        }
        await new Promise((resolve) => {
          const t = setTimeout(resolve, 200);
          signal?.addEventListener("abort", () => {
            clearTimeout(t);
            resolve();
          }, { once: true });
        });
        return [];
      },
    };

    const runner = createPollingRunner({
      telegram: mockTelegram,
      botHandler: {
        handleUpdate: async (u) => {
          handledIds.push(u.update_id);
        },
      },
      pollTimeoutSec: 1,
    });

    await runner.start();
    await new Promise((r) => setTimeout(r, 60));
    await runner.stop();

    assert.equal(webhookDeleted, true);
    assert.deepEqual(handledIds, [500, 501]);
    assert.equal(seenOffsets[0], 0);
    assert.equal(seenOffsets[1], 502);
  });
});
