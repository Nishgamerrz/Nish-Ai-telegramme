import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { consumeSseStream, createSseParser } from "../src/sse.js";

function streamFromChunks(chunks) {
  const encoder = new TextEncoder();
  let idx = 0;
  return new ReadableStream({
    pull(controller) {
      if (idx >= chunks.length) {
        controller.close();
        return;
      }
      const chunk = chunks[idx++];
      controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
    },
  });
}

describe("SSE Parser & Stream Consumer", () => {
  it("parses SSE JSON events split arbitrarily across network chunks and CRLF/LF boundaries", async () => {
    const rawSse =
      'data: {"type":"heartbeat"}\r\n\r\n' +
      'data: {"type":"tool","id":1,"name":"search_web","state":"running"}\n\n' +
      'data: {"type":"content","delta":"Hello ' +
      'world 🌍!"}\r\n\r\n' +
      'data: {"type":"tool","id":1,"name":"search_web","state":"complete"}\n\n' +
      'data: [DONE]\n\n';

    // Split UTF-8 bytes mid-character (including 4-byte emoji 🌍) and mid-delimiter
    const fullBytes = new TextEncoder().encode(rawSse);
    const byteChunks = [];
    for (let i = 0; i < fullBytes.length; i += 7) {
      byteChunks.push(fullBytes.slice(i, i + 7));
    }

    const events = [];
    await consumeSseStream(streamFromChunks(byteChunks), (ev) => events.push(ev));

    assert.equal(events.length, 5);
    assert.deepEqual(events[0], { type: "heartbeat" });
    assert.deepEqual(events[1], { type: "tool", id: 1, name: "search_web", state: "running" });
    assert.deepEqual(events[2], { type: "content", delta: "Hello world 🌍!" });
    assert.deepEqual(events[3], { type: "tool", id: 1, name: "search_web", state: "complete" });
    assert.equal(events[4].type, "done");
  });

  it("ignores SSE comments, empty lines, and malformed JSON safely without throwing", () => {
    const events = [];
    const parser = createSseParser((ev) => events.push(ev));

    parser.push(": keepalive comment\n\n");
    parser.push("data: {malformed_json_with_secret_leak}\n\n");
    parser.push('data: {"type":"content","delta":"Safe text"}\n\n');
    parser.end();

    assert.equal(events.length, 1);
    assert.deepEqual(events[0], { type: "content", delta: "Safe text" });
  });

  it("supports multi-line data fields per SSE spec and trailing block at end()", () => {
    const events = [];
    const parser = createSseParser((ev) => events.push(ev));

    parser.push('data: {\n');
    parser.push('data: "type": "content",\n');
    parser.push('data: "delta": "line1"\n');
    parser.push('data: }');
    parser.end();

    assert.equal(events.length, 1);
    assert.deepEqual(events[0], { type: "content", delta: "line1" });
  });
});
