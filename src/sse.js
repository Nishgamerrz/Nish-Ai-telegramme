const MAX_SSE_BUFFER_CHARS = 1_048_576;

export function createSseParser(onEvent) {
  let buffer = "";

  const processBlock = (rawBlock) => {
    if (!rawBlock) return;
    const lines = rawBlock.split(/\r?\n/);
    let eventName = "message";
    const dataLines = [];

    for (const line of lines) {
      if (!line || line.startsWith(":")) continue;
      const colonIdx = line.indexOf(":");
      const field = colonIdx >= 0 ? line.slice(0, colonIdx) : line;
      let value = colonIdx >= 0 ? line.slice(colonIdx + 1) : "";
      if (value.startsWith(" ")) value = value.slice(1);

      if (field === "event") {
        eventName = value || "message";
      } else if (field === "data") {
        dataLines.push(value);
      }
    }

    if (!dataLines.length) return;
    const data = dataLines.join("\n");
    if (data.trim() === "[DONE]") {
      onEvent({ type: "done", raw: "[DONE]", event: eventName });
      return;
    }

    let parsed;
    try {
      parsed = JSON.parse(data);
    } catch {
      // Ignore malformed JSON only; consumer safety-limit errors must propagate.
      return;
    }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      onEvent(parsed);
    }
  };

  return {
    push(chunk) {
      if (!chunk) return;
      buffer += String(chunk);
      if (buffer.length > MAX_SSE_BUFFER_CHARS) {
        throw new RangeError("SSE event buffer exceeded maximum allowed size.");
      }

      let match;
      while ((match = /\r?\n\r?\n/.exec(buffer)) !== null) {
        const block = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        processBlock(block);
      }
    },
    end() {
      if (buffer.trim()) {
        const remaining = buffer;
        buffer = "";
        processBlock(remaining);
      } else {
        buffer = "";
      }
    },
  };
}

export async function consumeSseStream(readableStream, onEvent, { onActivity, onBatch, shouldStop, signal } = {}) {
  if (!readableStream) {
    throw new Error("Upstream SSE response body was empty.");
  }
  const reader = readableStream.getReader();
  const decoder = new TextDecoder("utf-8");
  const parser = createSseParser(onEvent);

  const onAbort = () => {
    try {
      const p = reader.cancel(signal?.reason);
      if (p && typeof p.catch === "function") p.catch(() => {});
    } catch {
      // Ignore cancel errors
    }
  };

  if (signal?.aborted) {
    onAbort();
    throw signal.reason || new DOMException("Aborted", "AbortError");
  }
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (signal?.aborted) {
        throw signal.reason || new DOMException("Aborted", "AbortError");
      }
      if (value && value.byteLength > 0) {
        onActivity?.();
        parser.push(decoder.decode(value, { stream: !done }));
        await onBatch?.();
        if (shouldStop?.()) {
          await reader.cancel().catch(() => {});
          break;
        }
      }
      if (done) {
        const tail = decoder.decode();
        if (tail) parser.push(tail);
        parser.end();
        await onBatch?.();
        break;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    signal?.removeEventListener("abort", onAbort);
    try {
      reader.releaseLock();
    } catch {
      // Ignore release errors
    }
  }
}
