import { randomBytes, timingSafeEqual } from 'node:crypto';

export function safePath(value) {
  if (typeof value !== 'string' || !value || value.length > 160 || value.startsWith('/') ||
      !/^[A-Za-z0-9_. /-]+$/.test(value) || value.split('/').some(p => !p || p === '.' || p === '..')) throw new Error('Unsafe workspace path');
  return value;
}
export function createWorkspaces({ ttlMs = 900000, perFile = 256000, perChat = 512000, total = 8 * 1024 * 1024, now = Date.now } = {}) {
  const chats = new Map();
  let bytes = 0;
  const drop = key => { const entry = chats.get(key); if (entry) { bytes -= entry.bytes; entry.files.clear(); chats.delete(key); } };
  const prune = () => { for (const [key,e] of chats) if (now() - e.time >= ttlMs) drop(key); };
  return {
    put(key, filename, content) {
      prune(); safePath(filename);
      const size = Buffer.byteLength(content);
      const e = chats.get(key) || { files: new Map(), bytes: 0, time: now() };
      const previous = Buffer.byteLength(e.files.get(filename) || '');
      if (size > perFile || e.bytes - previous + size > perChat || bytes - previous + size > total || (!chats.has(key) && chats.size >= 64) || (!e.files.has(filename) && e.files.size >= 20)) throw new Error('Workspace quota exceeded');
      e.files.set(filename, content); e.time = now(); e.bytes += size - previous; bytes += size - previous; chats.set(key,e);
    },
    files(key) { prune(); const e = chats.get(key); if (!e) return []; e.time = now(); return [...e.files].map(([filename,content]) => ({ filename,content })); },
    drop, prune,
    dropUser(uid) { for (const key of chats.keys()) if (key.endsWith(`:${uid}`)) drop(key); },
    clear() { for (const key of chats.keys()) drop(key); },
    get bytes() { return bytes; },
  };
}
export function createSessions({ token = '', allowedIds = new Set(), ttlMs = 120000, now = Date.now } = {}) {
  const sessions = new Map();
  const equal = value => typeof value === 'string' && Buffer.byteLength(value) === Buffer.byteLength(token) && timingSafeEqual(Buffer.from(value),Buffer.from(token));
  const prune = () => { for (const [id,s] of sessions) if (s.expires <= now()) sessions.delete(id); };
  return {
    open(credential, uid, cid) {
      prune();
      if (!/^-?\d{1,20}$/.test(String(cid)) || !/^\d{1,20}$/.test(String(uid))) throw new Error('Invalid Telegram scope');
      if (!token || !equal(credential) || (allowedIds !== null && !allowedIds.has(String(uid))) || sessions.size >= 64) throw new Error('CLI unauthorized or disabled');
      const id = randomBytes(24).toString('hex'); sessions.set(id,{ key: `${cid}:${uid}`, expires: now()+ttlMs }); return id;
    },
    key(id) { prune(); const s = sessions.get(id); if (!s) throw new Error('CLI session expired or unauthorized'); return s.key; },
    close(id) { sessions.delete(id); }, clear() { sessions.clear(); },
  };
}
