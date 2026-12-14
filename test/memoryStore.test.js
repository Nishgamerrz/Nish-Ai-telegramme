import assert from 'node:assert/strict';
import { it } from 'node:test';
import { newDb } from 'pg-mem';
import { createMemoryStore, databaseUrls } from '../src/memoryStore.js';
import { createBotHandler } from '../src/bot.js';
import { createConcurrencyLimiter, createUserRateLimiter } from '../src/rateLimiter.js';

it('orders numbered database URLs and rejects invalid or duplicate configuration', () => {
  assert.deepEqual(databaseUrls({ DATABASE_URL_10: 'postgres://ten/db', DATABASE_URL_2: 'postgres://two/db', DATABASE_URL: 'postgres://one/db' }), ['postgres://one/db','postgres://two/db','postgres://ten/db']);
  assert.throws(() => databaseUrls({ DATABASE_URL: 'https://wrong' }));
  assert.throws(() => databaseUrls({ DATABASE_URL: 'postgres://one/db', DATABASE_URL_1: 'postgres://one/db' }));
});
it('persists across store instances, isolates users/chats, shares only explicit records, and deletes', async () => {
  const databases = [newDb(), newDb()];
  const factory = url => { const { Pool } = databases[Number(url)].adapters.createPg(); return new Pool(); };
  let store = await createMemoryStore(['0','1'], { poolFactory: factory });
  assert.equal(await store.consent('u'), false);
  await store.setConsent('u', true);
  await store.save('u','c','user','private details');
  await store.save('other','c','user','other secret');
  await store.save('u','business','business','public inventory');
  await store.close();
  store = await createMemoryStore(['0','1'], { poolFactory: factory });
  assert.equal(await store.consent('u'), true);
  const privateContext = await store.context('u','c','');
  assert.match(privateContext, /private details/);
  assert.doesNotMatch(privateContext, /other secret|public inventory/);
  assert.equal(await store.context('u','different-chat',''), '');
  assert.match(await store.context('u','c','',true), /public inventory/);
  await store.clear('u','c');
  assert.equal(await store.context('u','c',''), '');
  await store.forget('u');
  assert.equal(await store.consent('u'), false);
  assert.equal(await store.context('u','c','',true), '');
  await store.close();
});
it('rolls over on definite capacity errors but not ambiguous network failures', async () => {
  for (const code of ['53100', 'ECONNRESET']) {
    const writes = [];
    const store = await createMemoryStore(['a','b'], { poolFactory: name => ({
      query: async sql => {
        if (sql.startsWith('INSERT')) {
          writes.push(name);
          if (name === 'a') throw Object.assign(new Error('secret upstream body'), { code });
        }
        return { rows: [] };
      }, end: async () => {},
    }) });
    if (code === '53100') { await store.save('u','c','user','data'); assert.deepEqual(writes, ['a','b']); }
    else { await assert.rejects(() => store.save('u','c','user','data'), /Database write failed/); assert.deepEqual(writes, ['a']); }
    await store.close();
  }
});
it('short start greeting, explicit consent, save-before-AI, and business authorization', async () => {
  const saved = [], sent = [], ai = [];
  let consent = false;
  const bot = createBotHandler({ config: { businessMemberIds: new Set(['1']), streamEditIntervalMs: 1000 },
    store: { consent: async () => consent, setConsent: async (u,v) => { consent = v; },
      context: async (u,c,q,b) => b ? 'shared inventory' : 'private history',
      save: async (...args) => saved.push(args) },
    telegram: { sendMessage: async (c,t) => { sent.push(t); return { message_id: 1 }; }, editMessageText: async () => {} },
    aiClient: { streamChat: async args => { ai.push(args); if (consent) assert.equal(saved.at(-1)[2], 'user'); return { content: 'answer' }; } },
    rateLimiter: createUserRateLimiter({ maxPerMinute: 50 }), concurrencyLimiter: createConcurrencyLimiter(),
  });
  const update = (text, id = 1) => bot.handleUpdate({ message: { message_id: 1, chat: { id, type: 'private' }, from: { id }, text } });
  await update('/start'); assert.equal(sent.at(-1), 'Hi! How can I help you today!');
  await update('hello'); assert.equal(saved.length, 0);
  await update('/privacy on'); await update('remember me');
  assert.equal(saved.length, 2); assert.match(ai.at(-1).memorySummary, /private history/);
  await update('/share secret', 2); assert.equal(saved.length, 2);
  await update('/share inventory'); assert.equal(saved.at(-1)[2], 'business');
  await update('/business what inventory'); assert.match(ai.at(-1).memorySummary, /shared inventory/);
  await update('/privacy off'); await update('not saved'); assert.equal(ai.at(-1).memorySummary, '');
});
