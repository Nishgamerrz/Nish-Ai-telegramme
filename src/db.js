import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const { Pool } = pg;
const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_MIGRATIONS_DIR = join(__dirname, "..", "migrations");
const MAX_LOCAL_SUMMARY_CHARS = 6_000;

export function createPgPool({ databaseUrl, max = 4, logger }) {
  const needsSsl =
    /sslmode=require/i.test(databaseUrl) &&
    !/localhost|127\.0\.0\.1|@postgres:/i.test(databaseUrl);

  const pool = new Pool({
    connectionString: databaseUrl,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : {}),
  });

  pool.on("error", (err) => {
    logger?.error("Unexpected idle PostgreSQL pool error", { error: err });
  });

  return pool;
}

export async function runMigrations(pool, migrationsDir = DEFAULT_MIGRATIONS_DIR) {
  const tableExistsRes = await pool.query(`
    SELECT EXISTS (
      SELECT 1
      FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'schema_migrations'
    ) AS exists;
  `);

  if (!tableExistsRes.rows[0]?.exists) {
    await pool.query(`
      CREATE TABLE schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
  }

  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  const appliedResult = await pool.query("SELECT version FROM schema_migrations");
  const applied = new Set(appliedResult.rows.map((r) => String(r.version)));

  const newlyApplied = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(join(migrationsDir, file), "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (version) VALUES ($1)", [file]);
      await client.query("COMMIT");
      newlyApplied.push(file);
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  return newlyApplied;
}

export function buildCompactDeterministicSummary(previousSummary, batchMessages) {
  const lines = [];
  if (previousSummary && previousSummary.trim()) {
    lines.push(previousSummary.trim());
  }
  for (const msg of batchMessages) {
    const roleLabel = msg.role === "assistant" ? "Assistant" : "User";
    const snippet = String(msg.content || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 220);
    if (snippet) {
      lines.push(`- ${roleLabel}: ${snippet}`);
    }
  }
  const merged = lines.join("\n");
  if (merged.length <= MAX_LOCAL_SUMMARY_CHARS) return merged;
  return merged.slice(merged.length - MAX_LOCAL_SUMMARY_CHARS);
}

export function createStore(pool) {
  async function getConsent(userId) {
    const uid = String(userId);
    const res = await pool.query(
      "SELECT consent_status, updated_at FROM user_consent WHERE telegram_user_id = $1",
      [uid]
    );
    if (!res.rows.length) {
      return { status: "unset", updatedAt: null };
    }
    return {
      status: res.rows[0].consent_status,
      updatedAt: res.rows[0].updated_at,
    };
  }

  async function setConsent(userId, status) {
    const uid = String(userId);
    if (!["unset", "granted", "declined"].includes(status)) {
      throw new Error(`Invalid consent status: ${status}`);
    }
    await pool.query(
      `INSERT INTO user_consent (telegram_user_id, consent_status, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (telegram_user_id)
       DO UPDATE SET consent_status = EXCLUDED.consent_status, updated_at = NOW()`,
      [uid, status]
    );
    return { status };
  }

  async function ensureSession(userId, chatId, chatType = "private") {
    const uid = String(userId);
    const cid = String(chatId);
    await pool.query(
      `INSERT INTO chat_sessions (telegram_user_id, telegram_chat_id, chat_type, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (telegram_user_id, telegram_chat_id)
       DO UPDATE SET chat_type = EXCLUDED.chat_type, updated_at = NOW()`,
      [uid, cid, String(chatType || "private")]
    );
  }

  async function appendTurn({
    userId,
    chatId,
    chatType = "private",
    userContent,
    assistantContent,
    toolsMetadata = [],
    userTimestamp = new Date(),
    assistantTimestamp = new Date(),
  }) {
    const uid = String(userId);
    const cid = String(chatId);
    const safeTools = Array.isArray(toolsMetadata)
      ? toolsMetadata.slice(0, 40).map((t) => ({
          name: String(t?.name || "tool").slice(0, 64),
          status: ["running", "completed", "failed"].includes(t?.status) ? t.status : "completed",
          ...(t?.updatedAt ? { updatedAt: String(t.updatedAt).slice(0, 40) } : {}),
        }))
      : [];

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO chat_sessions (telegram_user_id, telegram_chat_id, chat_type, updated_at)
         VALUES ($1, $2, $3, NOW())
         ON CONFLICT (telegram_user_id, telegram_chat_id)
         DO UPDATE SET chat_type = EXCLUDED.chat_type, updated_at = NOW()`,
        [uid, cid, String(chatType || "private")]
      );

      const userInsert = await client.query(
        `INSERT INTO chat_messages (telegram_user_id, telegram_chat_id, role, content, tools_metadata, created_at)
         VALUES ($1, $2, 'user', $3, '[]'::jsonb, $4)
         RETURNING id`,
        [uid, cid, String(userContent || ""), userTimestamp]
      );

      const assistantInsert = await client.query(
        `INSERT INTO chat_messages (telegram_user_id, telegram_chat_id, role, content, tools_metadata, created_at)
         VALUES ($1, $2, 'assistant', $3, $4::jsonb, $5)
         RETURNING id`,
        [uid, cid, String(assistantContent || ""), JSON.stringify(safeTools), assistantTimestamp]
      );

      await client.query("COMMIT");
      return {
        userMessageId: Number(userInsert.rows[0].id),
        assistantMessageId: Number(assistantInsert.rows[0].id),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async function getContextForChat(userId, chatId, recentLimit = 16) {
    const uid = String(userId);
    const cid = String(chatId);

    const sessionRes = await pool.query(
      `SELECT rolling_summary, summarized_through_id
       FROM chat_sessions
       WHERE telegram_user_id = $1 AND telegram_chat_id = $2`,
      [uid, cid]
    );

    const rollingSummary = sessionRes.rows[0]?.rolling_summary || "";
    const summarizedThroughId = Number(sessionRes.rows[0]?.summarized_through_id || 0);

    const msgRes = await pool.query(
      `SELECT id, role, content, tools_metadata, created_at
       FROM chat_messages
       WHERE telegram_user_id = $1 AND telegram_chat_id = $2
       ORDER BY id DESC
       LIMIT $3`,
      [uid, cid, recentLimit]
    );

    const recentMessages = msgRes.rows.reverse().map((row) => ({
      id: Number(row.id),
      role: row.role,
      content: row.content,
      toolsMetadata: row.tools_metadata || [],
      createdAt: row.created_at,
    }));

    return {
      rollingSummary,
      summarizedThroughId,
      recentMessages,
    };
  }

  async function maybeUpdateRollingSummary({
    userId,
    chatId,
    recentWindow = 16,
    summaryBatchSize = 12,
    summarizeFn,
  }) {
    const uid = String(userId);
    const cid = String(chatId);

    const sessionRes = await pool.query(
      `SELECT rolling_summary, summarized_through_id
       FROM chat_sessions
       WHERE telegram_user_id = $1 AND telegram_chat_id = $2`,
      [uid, cid]
    );
    if (!sessionRes.rows.length) return false;

    const previousSummary = sessionRes.rows[0].rolling_summary || "";
    const summarizedThroughId = Number(sessionRes.rows[0].summarized_through_id || 0);

    const unsummarizedRes = await pool.query(
      `SELECT id, role, content
       FROM chat_messages
       WHERE telegram_user_id = $1
         AND telegram_chat_id = $2
         AND id > $3
       ORDER BY id ASC`,
      [uid, cid, summarizedThroughId]
    );

    const unsummarized = unsummarizedRes.rows;
    if (unsummarized.length <= recentWindow + summaryBatchSize) {
      return false;
    }

    const toSummarizeCount = unsummarized.length - recentWindow;
    const batch = unsummarized.slice(0, Math.min(toSummarizeCount, summaryBatchSize));
    if (batch.length < 2) return false;

    const newThroughId = Number(batch.at(-1).id);
    let nextSummary = null;

    if (typeof summarizeFn === "function") {
      nextSummary = await summarizeFn({
        previousSummary,
        messages: batch.map((m) => ({ role: m.role, content: m.content })),
      }).catch(() => null);
    }

    if (!nextSummary) {
      nextSummary = buildCompactDeterministicSummary(previousSummary, batch);
    }

    await pool.query(
      `UPDATE chat_sessions
       SET rolling_summary = $3,
           summarized_through_id = $4,
           updated_at = NOW()
       WHERE telegram_user_id = $1 AND telegram_chat_id = $2`,
      [uid, cid, String(nextSummary).slice(0, 12_000), newThroughId]
    );

    return true;
  }

  async function clearChatHistory(userId, chatId) {
    const uid = String(userId);
    const cid = String(chatId);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const delMsg = await client.query(
        "DELETE FROM chat_messages WHERE telegram_user_id = $1 AND telegram_chat_id = $2",
        [uid, cid]
      );
      await client.query(
        "DELETE FROM chat_sessions WHERE telegram_user_id = $1 AND telegram_chat_id = $2",
        [uid, cid]
      );
      await client.query("COMMIT");
      return { deletedMessages: delMsg.rowCount || 0 };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async function forgetUser(userId, { keepDeclinedConsent = false } = {}) {
    const uid = String(userId);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const delMessages = await client.query(
        "DELETE FROM chat_messages WHERE telegram_user_id = $1",
        [uid]
      );
      const delSessions = await client.query(
        "DELETE FROM chat_sessions WHERE telegram_user_id = $1",
        [uid]
      );
      if (keepDeclinedConsent) {
        await client.query(
          `INSERT INTO user_consent (telegram_user_id, consent_status, updated_at)
           VALUES ($1, 'declined', NOW())
           ON CONFLICT (telegram_user_id)
           DO UPDATE SET consent_status = 'declined', updated_at = NOW()`,
          [uid]
        );
      } else {
        await client.query("DELETE FROM user_consent WHERE telegram_user_id = $1", [uid]);
      }
      await client.query("COMMIT");
      return {
        deletedMessages: delMessages.rowCount || 0,
        deletedSessions: delSessions.rowCount || 0,
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async function exportUserData(userId) {
    const uid = String(userId);
    const consent = await getConsent(uid);
    const sessionsRes = await pool.query(
      `SELECT telegram_chat_id, chat_type, rolling_summary, summarized_through_id, created_at, updated_at
       FROM chat_sessions
       WHERE telegram_user_id = $1
       ORDER BY updated_at DESC`,
      [uid]
    );
    const messagesRes = await pool.query(
      `SELECT id, telegram_chat_id, role, content, tools_metadata, created_at
       FROM chat_messages
       WHERE telegram_user_id = $1
       ORDER BY id ASC`,
      [uid]
    );

    return {
      exportedAt: new Date().toISOString(),
      telegramUserId: uid,
      consent,
      sessions: sessionsRes.rows.map((s) => ({
        telegramChatId: s.telegram_chat_id,
        chatType: s.chat_type,
        rollingSummary: s.rolling_summary,
        summarizedThroughId: Number(s.summarized_through_id),
        createdAt: s.created_at,
        updatedAt: s.updated_at,
      })),
      messages: messagesRes.rows.map((m) => ({
        id: Number(m.id),
        telegramChatId: m.telegram_chat_id,
        role: m.role,
        content: m.content,
        toolsMetadata: m.tools_metadata || [],
        createdAt: m.created_at,
      })),
    };
  }

  async function getUserStorageStats(userId, retentionDays = 0) {
    const uid = String(userId);
    const totalRes = await pool.query(
      `SELECT COUNT(*) AS count
       FROM chat_messages
       WHERE telegram_user_id = $1`,
      [uid]
    );
    const totalMessages = Number(totalRes.rows[0]?.count || 0);

    let expiredMessages = 0;
    if (retentionDays > 0) {
      const cutoff = new Date(Date.now() - retentionDays * 86_400_000);
      const expRes = await pool.query(
        `SELECT COUNT(*) AS count
         FROM chat_messages
         WHERE telegram_user_id = $1 AND created_at < $2`,
        [uid, cutoff]
      );
      expiredMessages = Number(expRes.rows[0]?.count || 0);
    }

    return { totalMessages, expiredMessages };
  }

  async function pruneExpiredMessages(retentionDays, { userId = null } = {}) {
    if (!Number.isInteger(retentionDays) || retentionDays <= 0) {
      return { deletedMessages: 0 };
    }
    const cutoff = new Date(Date.now() - retentionDays * 86_400_000);
    const res = userId
      ? await pool.query(
          "DELETE FROM chat_messages WHERE telegram_user_id = $1 AND created_at < $2",
          [String(userId), cutoff]
        )
      : await pool.query("DELETE FROM chat_messages WHERE created_at < $1", [cutoff]);
    return { deletedMessages: res.rowCount || 0 };
  }

  async function getGlobalStats() {
    const usersRes = await pool.query(
      "SELECT COUNT(*) AS count FROM user_consent WHERE consent_status = 'granted'"
    );
    const msgRes = await pool.query("SELECT COUNT(*) AS count FROM chat_messages");
    const sessRes = await pool.query("SELECT COUNT(*) AS count FROM chat_sessions");
    return {
      consentedUsers: Number(usersRes.rows[0]?.count || 0),
      storedMessages: Number(msgRes.rows[0]?.count || 0),
      activeSessions: Number(sessRes.rows[0]?.count || 0),
    };
  }

  async function healthCheck() {
    await pool.query("SELECT 1");
    return true;
  }

  return {
    getConsent,
    setConsent,
    ensureSession,
    appendTurn,
    getContextForChat,
    maybeUpdateRollingSummary,
    clearChatHistory,
    forgetUser,
    exportUserData,
    getUserStorageStats,
    pruneExpiredMessages,
    getGlobalStats,
    healthCheck,
  };
}
