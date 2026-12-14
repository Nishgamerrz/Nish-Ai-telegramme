import pg from 'pg';
import { randomUUID } from 'node:crypto';

export function databaseUrls(env) {
  const keys = Object.keys(env).filter(k => /^DATABASE_URL_[1-9]\d*$/.test(k))
    .sort((a, b) => Number(a.split('_').at(-1)) - Number(b.split('_').at(-1)));
  const urls = [env.DATABASE_URL, ...keys.map(k => env[k])].filter(v => typeof v === 'string' && v.trim()).map(v => v.trim());
  for (const value of urls) {
    let url;
    try { url = new URL(value); } catch { throw new Error('Invalid PostgreSQL connection configuration'); }
    if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('Use PostgreSQL connection URLs');
  }
  if (new Set(urls).size !== urls.length) throw new Error('Each database URL must be unique');
  return urls;
}

const schema = `
CREATE TABLE IF NOT EXISTS bot_consent (user_id TEXT PRIMARY KEY, enabled BOOLEAN NOT NULL);
CREATE TABLE IF NOT EXISTS bot_records (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL, chat_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK (kind IN ('user','assistant','business')),
 content TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bot_records_user_chat ON bot_records (user_id, chat_id, created_at DESC);
CREATE INDEX IF NOT EXISTS bot_records_business ON bot_records (kind, created_at DESC);
`;

export async function createMemoryStore(urls, { poolFactory = url => new pg.Pool({ connectionString: url,
  max: 1, connectionTimeoutMillis: 8000, idleTimeoutMillis: 10000, statement_timeout: 8000,
}) } = {}) {
  const pools = urls.map(poolFactory);
  let active = 0;
  try {
    for (const pool of pools) {
      pool.on?.('error', () => {}); // Never log provider error bodies or connection URLs.
      for (const statement of schema.split(';').map(s => s.trim()).filter(Boolean)) {
        const table = statement.match(/^CREATE TABLE IF NOT EXISTS (\w+)/)?.[1];
        if (table) {
          const exists = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name=$1", [table]);
          if (exists.rows.length) continue;
        }
        await pool.query(statement);
      }
    }
  } catch {
    await Promise.allSettled(pools.map(p => p.end()));
    throw new Error('Database initialization failed; check connection, permissions and capacity');
  }
  const all = async (sql, args) => {
    const results = [];
    // Sequential bounded queries: fail closed if any configured shard is unavailable.
    for (const pool of pools) results.push(...(await pool.query(sql, args)).rows);
    return results;
  };
  const write = async (sql, args) => {
    for (let i = active; i < pools.length; i++) {
      try { const result = await pools[i].query(sql, args); active = i; return result; }
      catch (err) {
        // Only retry a definite capacity rejection, not an ambiguous network failure.
        if (!['53100', '53400'].includes(err.code) || i === pools.length - 1) throw new Error('Database write failed');
      }
    }
  };
  return {
    async consent(uid) {
      const rows = await all('SELECT enabled FROM bot_consent WHERE user_id=$1', [uid]);
      return rows.length > 0 && rows.every(r => r.enabled);
    },
    async setConsent(uid, enabled) {
      for (const pool of pools) await pool.query('INSERT INTO bot_consent VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET enabled=$2', [uid, enabled]);
    },
    async save(uid, cid, kind, content) {
      await write('INSERT INTO bot_records (id,user_id,chat_id,kind,content) VALUES ($1,$2,$3,$4,$5)',
        [randomUUID(), uid, cid, kind, String(content).slice(0, 64000)]);
    },
    async context(uid, cid, query, business = false) {
      const rows = await all(`SELECT kind,content,created_at FROM bot_records
        WHERE ${business ? "kind='business'" : "user_id=$1 AND chat_id=$2 AND kind <> 'business'"}
        ORDER BY created_at DESC LIMIT 12`, business ? [] : [uid, cid]);
      // Search older records using a bounded literal substring, never raw SQL.
      const phrase = String(query).trim().slice(0, 160);
      const matches = phrase.length >= 4 ? await all(`SELECT kind,content,created_at FROM bot_records
        WHERE ${business ? "kind='business'" : "user_id=$1 AND chat_id=$2 AND kind <> 'business'"}
        AND position(lower($${business ? 1 : 3}) in lower(content)) > 0
        ORDER BY created_at DESC LIMIT 6`, business ? [phrase] : [uid, cid, phrase]) : [];
      const selected = [...matches, ...rows].sort((a,b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 18);
      return selected.map(r => `${r.kind}: ${r.content}`).join('\n\n').slice(0, business ? 4000 : 8000);
    },
    async clear(uid, cid) {
      for (const pool of pools) await pool.query("DELETE FROM bot_records WHERE user_id=$1 AND chat_id=$2 AND kind <> 'business'", [uid, cid]);
    },
    async forget(uid) {
      for (const pool of pools) {
        await pool.query('DELETE FROM bot_records WHERE user_id=$1', [uid]);
        await pool.query('DELETE FROM bot_consent WHERE user_id=$1', [uid]);
      }
    },
    async close() { await Promise.all(pools.map(p => p.end())); },
  };
}
