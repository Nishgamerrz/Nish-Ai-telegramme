import assert from "node:assert/strict";
import { it } from "node:test";
import { createBotHandler } from "../src/bot.js";
import { createConcurrencyLimiter, createUserRateLimiter } from "../src/rateLimiter.js";
import { chunkTelegramMessage } from "../src/telegramClient.js";
import { createAppServer } from "../src/server.js";

function harness() {
  const calls = [], documents = [], sent = [], edits = [];
  const telegram = {
    sendMessage: async (id, text) => { sent.push(text); return { message_id: sent.length }; },
    editMessageText: async (id, mid, text) => edits.push(text),
    downloadFile: async () => Buffer.from('a,b\n1,2'),
    sendDocument: async (id, name, bytes) => documents.push({ name, bytes }),
  };
  const bot = createBotHandler({ config: { streamEditIntervalMs: 400 }, telegram,
    rateLimiter: createUserRateLimiter({ maxPerMinute: 20 }),
    concurrencyLimiter: createConcurrencyLimiter({ maxConcurrent: 2 }),
    botInfo: { id: 42, username: "testbot" },
    aiClient: { streamChat: async args => {
      calls.push(args);
      await args.onContent('answer');
      await args.onArtifact({ filename: 'output.pdf', content: Buffer.from('%PDF-1.4').toString('base64'), encoding: 'base64' });
      await args.onArtifact({ filename: 'output.pdf.design.json', content: '{}' });
      return { content: 'answer'.repeat(1000) };
    } },
  });
  const update = (text, extra = {}) => bot.handleUpdate({ message: {
    message_id: 1, from: { id: 11 }, chat: { id: 11, type: 'private' }, text, ...extra,
  } });
  return { bot, calls, documents, sent, edits, update };
}
it('reads uploaded and reply files in memory and sends binary artifacts without sidecars', async () => {
  const h = harness();
  await h.update('read and create', { document: { file_id: 'fake', file_name: 'data.csv', file_size: 7 },
    reply_to_message: { text: 'previous message' }, quote: { text: 'quoted message' } });
  assert.equal(h.calls[0].workspaceFiles[0].content, 'a,b\n1,2');
  assert.match(h.calls[0].messages.at(-1).content, /previous message/);
  assert.match(h.calls[0].messages.at(-1).content, /quoted message/);
  assert.equal(h.documents.length, 1);
  assert.equal(h.documents[0].bytes.toString(), '%PDF-1.4');
  assert.ok([...h.sent, ...h.edits].every(t => t.length <= 4096));
});
it('isolates users, keeps only temporary turns, clears context and ignores group chatter', async () => {
  const h = harness();
  await h.update('one'); await h.update('two');
  assert.equal(h.calls[1].messages.length, 3);
  await h.update('other user', { from: { id: 12 } });
  assert.equal(h.calls[2].messages.length, 1);
  await h.update('/clear'); await h.update('new');
  assert.equal(h.calls[3].messages.length, 1);
  await h.update('chatter', { chat: { id: -1, type: 'group' } });
  assert.equal(h.calls.length, 4);
  await h.update('@testbot hello', { chat: { id: -1, type: 'group' } });
  assert.equal(h.calls.length, 5);
});
it('chunks large Unicode replies', () => {
  for (const part of chunkTelegramMessage('hello 😀 '.repeat(3000))) assert.ok(part.length <= 4096);
});
it('health works without a database and webhooks require a secret', async () => {
  let handled = 0;
  const app = createAppServer({ config: { host: '127.0.0.1', port: 0, telegramMode: 'webhook', telegramWebhookSecret: 'test' },
    botHandler: { handleUpdate: async () => handled++ } });
  const address = await app.listen();
  const url = `http://127.0.0.1:${address.port}`;
  try {
    assert.equal((await (await fetch(`${url}/health`)).json()).storage, 'memory-only');
    assert.equal((await fetch(`${url}/telegram/webhook`, { method: 'POST', body: '{}' })).status, 401);
    assert.equal((await fetch(`${url}/telegram/webhook`, { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'test' }, body: '{}' })).status, 200);
    assert.equal(handled, 1);
  } finally { await app.close(); }
});
