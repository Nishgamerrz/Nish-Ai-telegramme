import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createTelegramClient } from '../src/telegramClient.js';
import { createNishAiClient } from '../src/nishAiClient.js';
import { boundWorkspaceFiles, parseUploadedFileBuffer, createZipBuffer } from '../src/fileTools.js';

it('bounds workspace content and extracts ZIP text only in RAM', () => {
  const buffer = createZipBuffer({ 'a.csv': 'a,b\n1,2', 'folder/b.js': 'console.log(1)' });
  const parsed = parseUploadedFileBuffer({ filename: 'archive.zip', buffer });
  assert.equal(parsed.files.length, 2);
  const bounded = boundWorkspaceFiles(Array.from({ length: 100 }, (_, i) => ({ filename: `${i}.txt`, content: 'x'.repeat(30_000) })));
  assert.ok(bounded.reduce((n, f) => n + f.content.length, 0) <= 24_000);
});
it('downloads with byte caps and never exposes token-containing fetch failures', async () => {
  let n = 0;
  const client = createTelegramClient({ botToken: 'fake-secret', fetchImpl: async () => {
    if (++n % 2) return Response.json({ ok: true, result: { file_path: 'documents/a.txt' } });
    return new Response('abcdef');
  } });
  assert.equal((await client.downloadFile('fake')).toString(), 'abcdef');
  await assert.rejects(() => client.downloadFile('fake', 3), /File unavailable/);
  const broken = createTelegramClient({ botToken: 'fake-secret', fetchImpl: async () => { throw new Error('https://api.telegram.org/botfake-secret'); } });
  await assert.rejects(() => broken.downloadFile('fake'), e => !e.message.includes('fake-secret'));
});
it('forwards workspace, handles read_file handoff, and receives artifacts through SSE', async () => {
  const bodies = [], artifacts = [];
  const client = createNishAiClient({ apiUrl: 'https://example.test', apiToken: 'fake', fetchImpl: async (url, options) => {
    bodies.push(JSON.parse(options.body));
    const events = bodies.length === 1
      ? [{ type: 'handoff', continuation: [{ role: 'assistant', content: '' }], calls: [{ callId: 'c1', name: 'read_file', args: { path: 'a.txt' } }] }]
      : [{ type: 'artifact', artifact: { filename: 'answer.txt', content: 'result' } }, { type: 'done' }];
    return new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  } });
  await client.streamChat({ messages: [{ role: 'user', content: 'read it' }], workspaceFiles: [{ filename: 'a.txt', content: 'file contents' }], onArtifact: a => artifacts.push(a) });
  assert.equal(bodies[0].workspaceFiles[0].filename, 'a.txt');
  assert.equal(bodies[1].clientToolResults[0].content, 'file contents');
  assert.equal(artifacts[0].filename, 'answer.txt');
});

it('returns after terminal done even if upstream leaves the SSE connection open', async () => {
  let cancelled = false;
  const client = createNishAiClient({ apiUrl: 'https://example.test', apiToken: 'fake',
    totalTimeoutMs: 500,
    fetchImpl: async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"type":"content","delta":"finished"}\n\ndata: {"type":"done"}\n\n'));
      }, cancel() { cancelled = true; },
    }), { headers: { 'content-type': 'text/event-stream' } }),
  });
  const result = await client.streamChat({ messages: [{ role: 'user', content: 'hello' }] });
  assert.equal(result.content, 'finished');
  assert.equal(cancelled, true);
});
