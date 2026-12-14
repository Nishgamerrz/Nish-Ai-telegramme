import assert from 'node:assert/strict';
import { it } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createVolumeStore } from '../src/volumeStore.js';
import { createBotHandler, withReplyDeadline } from '../src/bot.js';
import { createConcurrencyLimiter, createUserRateLimiter } from '../src/rateLimiter.js';

it('volume store survives reopen, isolates personal records, and deletes consent and shared records', async () => {
  const path = await mkdtemp(join(tmpdir(), 'nish-volume-test-'));
  let store;
  try {
    store = await createVolumeStore(path);
    assert.equal(await store.consent('u'), false);
    await store.setConsent('u', true);
    await store.save('u', 'c', 'user', 'my private record');
    await store.save('other', 'c', 'user', 'other secret');
    await store.save('u', 'business', 'business', 'inventory');
    await store.close();
    store = await createVolumeStore(path);
    assert.equal(await store.consent('u'), true);
    assert.match(await store.context('u','c','private'), /my private record/);
    assert.doesNotMatch(await store.context('u','c',''), /other secret|inventory/);
    assert.equal(await store.context('u','elsewhere',''), '');
    assert.match(await store.context('u','c','',true), /inventory/);
    await store.clear('u', 'c');
    assert.equal(await store.context('u','c',''), '');
    await store.forget('u');
    assert.equal(await store.consent('u'), false);
    assert.equal(await store.context('u','c','',true), '');
  } finally { await store?.close(); await rm(path, { recursive: true, force: true }); }
});
it('volume cap rejects writes without discarding saved data; deleting reuses space', async () => {
  const path = await mkdtemp(join(tmpdir(), 'nish-volume-test-'));
  let store;
  try {
    store = await createVolumeStore(path, { maxBytes: 128 * 1024 });
    await store.setConsent('u', true);
    await store.save('u','c','user','first');
    let full = false;
    for (let i = 0; i < 20; i++) {
      try { await store.save('u','c','user', 'x'.repeat(64000)); }
      catch (err) { assert.equal(err.code, 'STORAGE_FULL'); full = true; break; }
    }
    assert.equal(full, true);
    assert.match(await store.context('u','c','first'), /first/);
    await store.clear('u','c');
    await store.save('u','c','user','new record');
    assert.match(await store.context('u','c',''), /new record/);
  } finally { await store?.close(); await rm(path, { recursive: true, force: true }); }
});
it('refuses relative or missing volume directories instead of using ephemeral disk', async () => {
  await assert.rejects(() => createVolumeStore('relative'), /initialization failed/);
  await assert.rejects(() => createVolumeStore('/missing-nish-test-volume/does-not-exist'), /initialization failed/);
});
it('reply deadline aborts a stalled client', async () => {
  let signal;
  await assert.rejects(() => withReplyDeadline(s => { signal = s; return new Promise(() => {}); }, 15), /too long/);
  assert.equal(signal.aborted, true);
});
it('replaces Thinking on timeout/error, rejects late updates and releases busy slot', async () => {
  for (const mode of ['timeout','error','edit-failure']) {
    const sent = [], edited = [];
    let calls = 0, late;
    const bot = createBotHandler({ config: { requestTotalTimeoutMs: 15, streamEditIntervalMs: 1 },
      rateLimiter: createUserRateLimiter(), concurrencyLimiter: createConcurrencyLimiter({ maxConcurrent: 1 }),
      telegram: { sendMessage: async (c,t) => { sent.push(t); return { message_id: 99 }; },
        editMessageText: async (c,id,t) => { if (mode === 'edit-failure') throw new Error('not editable'); edited.push(t); } },
      aiClient: { streamChat: async args => {
        calls++;
        if (mode === 'timeout') { late = args.onContent; return new Promise(() => {}); }
        if (mode === 'error') throw new Error('secret upstream body');
        return { content: 'success' };
      } },
    });
    const update = () => bot.handleUpdate({ message: { message_id: 1, from: { id: 1 }, chat: { id: 1, type: 'private' }, text: 'hello' } });
    await update();
    if (mode === 'timeout') {
      assert.match(edited.at(-1), /too long/);
      const before = edited.length;
      await late('late response');
      assert.equal(edited.length, before);
    } else if (mode === 'error') {
      assert.match(edited.at(-1), /Could not complete/);
      assert.doesNotMatch(edited.join(''), /secret upstream/);
    } else assert.equal(sent.at(-1), 'success');
    await update(); assert.equal(calls, 2);
  }
});
