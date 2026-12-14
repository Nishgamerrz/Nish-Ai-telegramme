import { stat, realpath, chmod } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

// Deliberately require an existing, explicitly configured mount directory.
// Never guess a mount or silently write to the container's working directory.
export async function createVolumeStore(directory, { maxBytes = 64 * 1024 * 1024 } = {}) {
  let db;
  try {
    if (!isAbsolute(directory) || !(await stat(directory)).isDirectory()) throw new Error();
    const root = await realpath(directory);
    const { DatabaseSync } = await import('node:sqlite');
    const filename = join(root, 'nish-memory.sqlite');
    db = new DatabaseSync(filename);
    await chmod(filename, 0o600);
    db.exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-2048; PRAGMA secure_delete=ON;');
    const pageSize = Number(db.prepare('PRAGMA page_size').get().page_size);
    const pages = Math.floor(maxBytes / pageSize);
    const used = Number(db.prepare('PRAGMA page_count').get().page_count);
    if (used > pages) throw new Error();
    db.exec(`PRAGMA max_page_count=${pages}`);
    db.exec(`CREATE TABLE IF NOT EXISTS consent (user_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS records (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL,
        chat_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('user','assistant','business')),
        content TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS records_user_chat ON records(user_id,chat_id,id DESC);
      CREATE INDEX IF NOT EXISTS records_kind ON records(kind,id DESC);`);
  } catch {
    try { db?.close(); } catch { /* Safe initialization failure. */ }
    throw new Error('Volume memory initialization failed; check DATA_VOLUME_PATH, permissions, capacity and Node 22.13+');
  }
  const safe = fn => async (...args) => {
    try { return fn(...args); }
    catch (err) {
      const full = err?.errcode === 13 || /database or disk is full/i.test(err?.message || '');
      const error = new Error(full ? 'Persistent storage is full' : 'Persistent storage operation failed');
      error.code = full ? 'STORAGE_FULL' : 'STORAGE_ERROR';
      throw error;
    }
  };
  return {
    consent: safe(uid => Boolean(db.prepare('SELECT enabled FROM consent WHERE user_id=?').get(uid)?.enabled)),
    setConsent: safe((uid, enabled) => {
      db.prepare('INSERT INTO consent VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET enabled=excluded.enabled').run(uid, enabled ? 1 : 0);
    }),
    save: safe((uid, cid, kind, content) => {
      db.prepare('INSERT INTO records(user_id,chat_id,kind,content) VALUES (?,?,?,?)').run(uid, cid, kind, String(content).slice(0, 64000));
    }),
    context: safe((uid, cid, query, business = false) => {
      // Bound work on the tiny CPU: search only the 100 most recent matching-scope records.
      const rows = business
        ? db.prepare("SELECT id,kind,content FROM records WHERE kind='business' ORDER BY id DESC LIMIT 100").all()
        : db.prepare("SELECT id,kind,content FROM records WHERE user_id=? AND chat_id=? AND kind <> 'business' ORDER BY id DESC LIMIT 100").all(uid, cid);
      const phrase = String(query).trim().slice(0, 160).toLowerCase();
      const matches = phrase.length >= 4 ? rows.filter(r => r.content.toLowerCase().includes(phrase)).slice(0, 6) : [];
      const selected = [...new Map([...matches, ...rows.slice(0, 12)].map(r => [r.id, r])).values()].slice(0, 18);
      return selected.map(r => `${r.kind}: ${r.content}`).join('\n\n').slice(0, business ? 4000 : 8000);
    }),
    clear: safe((uid, cid) => {
      db.prepare("DELETE FROM records WHERE user_id=? AND chat_id=? AND kind <> 'business'").run(uid, cid);
    }),
    forget: safe(uid => {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('DELETE FROM records WHERE user_id=?').run(uid);
        db.prepare('DELETE FROM consent WHERE user_id=?').run(uid);
        db.exec('COMMIT');
      } catch (err) { db.exec('ROLLBACK'); throw err; }
    }),
    close: safe(() => db.close()),
  };
}
