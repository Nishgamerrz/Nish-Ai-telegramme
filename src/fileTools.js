import { deflateRawSync, inflateRawSync } from "node:zlib";

export const MAX_TELEGRAM_FILE_BYTES = 2 * 1024 * 1024; // 2 MiB transient download cap
export const MAX_WORKSPACE_FILES = 50;
export const MAX_WORKSPACE_TOTAL_CHARS = 24_000;
export const MAX_SINGLE_FILE_CHARS = 20_000;

const TEXT_EXTENSIONS = new Set([
  "txt", "md", "markdown", "json", "jsonl", "csv", "tsv", "xml", "yaml", "yml",
  "toml", "ini", "cfg", "conf", "env", "js", "mjs", "cjs", "jsx", "ts", "tsx",
  "py", "rb", "go", "rs", "java", "kt", "c", "h", "cpp", "hpp", "cs", "php",
  "html", "htm", "css", "scss", "sql", "sh", "bash", "zsh", "ps1", "bat",
  "lua", "luau", "r", "swift", "dart", "svg", "log", "tex", "dockerfile", "gitignore",
]);

export function sanitizeWorkspacePath(rawName, fallback = "file.txt") {
  const cleaned = String(rawName || fallback)
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\/+/, "")
    .split("/")
    .map((segment) =>
      segment
        .replace(/[\u0000-\u001f<>:"|?*]/g, "_")
        .trim()
    )
    .filter((segment) => segment && segment !== "." && segment !== "..")
    .join("/")
    .slice(0, 160);

  return cleaned || fallback;
}

export function getExtension(filename) {
  const base = String(filename || "").split("/").pop() || "";
  const dot = base.lastIndexOf(".");
  if (dot < 0) return base.toLowerCase();
  return base.slice(dot + 1).toLowerCase();
}

export function guessMediaType(filename, fallback = "text/plain; charset=utf-8") {
  const ext = getExtension(filename);
  const map = {
    txt: "text/plain; charset=utf-8",
    md: "text/markdown; charset=utf-8",
    markdown: "text/markdown; charset=utf-8",
    json: "application/json; charset=utf-8",
    csv: "text/csv; charset=utf-8",
    tsv: "text/tab-separated-values; charset=utf-8",
    html: "text/html; charset=utf-8",
    htm: "text/html; charset=utf-8",
    css: "text/css; charset=utf-8",
    js: "text/javascript; charset=utf-8",
    mjs: "text/javascript; charset=utf-8",
    cjs: "text/javascript; charset=utf-8",
    ts: "text/x-typescript; charset=utf-8",
    tsx: "text/tsx; charset=utf-8",
    jsx: "text/jsx; charset=utf-8",
    py: "text/x-python; charset=utf-8",
    lua: "text/plain; charset=utf-8",
    luau: "text/plain; charset=utf-8",
    sql: "application/sql",
    xml: "application/xml",
    yaml: "text/yaml; charset=utf-8",
    yml: "text/yaml; charset=utf-8",
    svg: "image/svg+xml",
    pdf: "application/pdf",
    zip: "application/zip",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
  };
  return map[ext] || fallback;
}

function isLikelyUtf8Text(buffer) {
  if (!buffer || buffer.length === 0) return true;
  const sampleLen = Math.min(buffer.length, 4096);
  let nullBytes = 0;
  let controlBytes = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = buffer[i];
    if (b === 0) nullBytes += 1;
    else if (b < 7 || (b > 14 && b < 32 && b !== 27)) controlBytes += 1;
  }
  return nullBytes === 0 && controlBytes / sampleLen < 0.05;
}

function decodePdfLiteralString(raw) {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = raw[++i];
    if (next === undefined) break;
    if (next === "n") out += "\n";
    else if (next === "r") out += "\r";
    else if (next === "t") out += "\t";
    else if (next === "b") out += "\b";
    else if (next === "f") out += "\f";
    else if (/[0-7]/.test(next)) {
      let oct = next;
      if (/[0-7]/.test(raw[i + 1] || "")) oct += raw[++i];
      if (/[0-7]/.test(raw[i + 1] || "")) oct += raw[++i];
      out += String.fromCharCode(Number.parseInt(oct, 8));
    } else {
      out += next;
    }
  }
  return out;
}

export function extractBasicPdfText(buffer) {
  const latin1 = buffer.toString("latin1");
  const pieces = [];
  const regex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g;
  let match;
  while ((match = regex.exec(latin1)) !== null) {
    const decoded = decodePdfLiteralString(match[1]).trim();
    if (decoded) pieces.push(decoded);
    if (pieces.join(" ").length > MAX_SINGLE_FILE_CHARS) break;
  }

  const tjArrayRegex = /\[([\s\S]*?)\]\s*TJ/g;
  while ((match = tjArrayRegex.exec(latin1)) !== null) {
    const inner = match[1];
    const litRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g;
    let innerMatch;
    const lineParts = [];
    while ((innerMatch = litRegex.exec(inner)) !== null) {
      lineParts.push(decodePdfLiteralString(innerMatch[1]));
    }
    const joined = lineParts.join("").trim();
    if (joined) pieces.push(joined);
    if (pieces.join(" ").length > MAX_SINGLE_FILE_CHARS) break;
  }

  return pieces.join("\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ").trim();
}

export function extractZipTextEntries(buffer) {
  const files = [];
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) return files;

  // Locate End of Central Directory (EOCD) signature 0x06054b50
  let eocdOffset = -1;
  const minOffset = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return files;

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  let ptr = cdOffset;

  for (let entryIdx = 0; entryIdx < Math.min(totalEntries, MAX_WORKSPACE_FILES); entryIdx++) {
    if (ptr + 46 > buffer.length || buffer.readUInt32LE(ptr) !== 0x02014b50) break;

    const compressionMethod = buffer.readUInt16LE(ptr + 10);
    const compressedSize = buffer.readUInt32LE(ptr + 20);
    const uncompressedSize = buffer.readUInt32LE(ptr + 24);
    const nameLen = buffer.readUInt16LE(ptr + 28);
    const extraLen = buffer.readUInt16LE(ptr + 30);
    const commentLen = buffer.readUInt16LE(ptr + 32);
    const localHeaderOffset = buffer.readUInt32LE(ptr + 42);

    const rawEntryName = buffer.subarray(ptr + 46, ptr + 46 + nameLen).toString("utf8");
    ptr += 46 + nameLen + extraLen + commentLen;

    if (rawEntryName.endsWith("/") || uncompressedSize === 0 || uncompressedSize > 512_000) {
      continue;
    }

    if (localHeaderOffset + 30 > buffer.length || buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      continue;
    }

    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) continue;

    const compressedSlice = buffer.subarray(dataStart, dataEnd);
    let rawBytes = null;
    try {
      if (compressionMethod === 0) {
        rawBytes = compressedSlice;
      } else if (compressionMethod === 8) {
        rawBytes = inflateRawSync(compressedSlice, { maxOutputLength: 512_000 });
      }
    } catch {
      rawBytes = null;
    }

    if (!rawBytes || !isLikelyUtf8Text(rawBytes)) continue;
    const safeName = sanitizeWorkspacePath(rawEntryName);
    const text = rawBytes.toString("utf8").slice(0, MAX_SINGLE_FILE_CHARS);
    if (text.trim()) {
      files.push({ filename: safeName, content: text });
    }
  }

  return files;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function createZipBuffer(fileMap) {
  const entries = Object.entries(fileMap || {}).slice(0, MAX_WORKSPACE_FILES);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const [rawName, rawContent] of entries) {
    const safeName = sanitizeWorkspacePath(rawName, "file.txt");
    const nameBuf = Buffer.from(safeName, "utf8");
    const uncompressedBuf = Buffer.isBuffer(rawContent)
      ? rawContent
      : Buffer.from(String(rawContent ?? ""), "utf8");
    const compressedBuf = deflateRawSync(uncompressedBuf);
    const checksum = crc32(uncompressedBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0, 12); // mod date
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressedBuf.length, 18);
    localHeader.writeUInt32LE(uncompressedBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressedBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(8, 10); // deflate
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressedBuf.length, 20);
    centralHeader.writeUInt32LE(uncompressedBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressedBuf.length;
  }

  const centralSize = centralParts.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

export function parseUploadedFileBuffer({ filename, mimeType = "", buffer }) {
  const safeName = sanitizeWorkspacePath(filename, "uploaded_file.txt");
  const ext = getExtension(safeName);
  const lowerMime = String(mimeType || "").toLowerCase();

  if (ext === "zip" || lowerMime.includes("zip")) {
    const entries = extractZipTextEntries(buffer);
    if (entries.length > 0) {
      return {
        files: entries,
        summaryNote: `Extracted ${entries.length} text file(s) from ZIP archive "${safeName}".`,
      };
    }
    return {
      files: [],
      summaryNote: `Uploaded ZIP archive "${safeName}" (${buffer.length} bytes), but no readable UTF-8 text files were found inside.`,
    };
  }

  if (ext === "pdf" || lowerMime === "application/pdf") {
    const extracted = extractBasicPdfText(buffer);
    if (extracted) {
      return {
        files: [{ filename: `${safeName}.txt`, content: extracted.slice(0, MAX_SINGLE_FILE_CHARS) }],
        summaryNote: `Extracted readable text from PDF "${safeName}".`,
      };
    }
    return {
      files: [],
      summaryNote: `Uploaded PDF "${safeName}" (${buffer.length} bytes); compressed/scanned PDF streams could not be decoded as plain text.`,
    };
  }

  if (
    TEXT_EXTENSIONS.has(ext) ||
    lowerMime.startsWith("text/") ||
    lowerMime.includes("json") ||
    lowerMime.includes("xml") ||
    lowerMime.includes("javascript") ||
    isLikelyUtf8Text(buffer)
  ) {
    const content = buffer.toString("utf8").replace(/\u0000/g, "").slice(0, MAX_SINGLE_FILE_CHARS);
    if (content.trim()) {
      return {
        files: [{ filename: safeName, content }],
        summaryNote: `Read text file "${safeName}" (${content.length} chars).`,
      };
    }
  }

  return {
    files: [],
    summaryNote: `Attached binary file "${safeName}" (${mimeType || "binary"}, ${buffer.length} bytes).`,
  };
}

export function boundWorkspaceFiles(files) {
  const out = [];
  const seen = new Set();
  let totalChars = 0;

  // Prefer newest files if exceeding 24,000-char Nish AI workspace cap
  for (let i = files.length - 1; i >= 0; i--) {
    const item = files[i];
    if (!item || typeof item.content !== "string") continue;
    const filename = sanitizeWorkspacePath(item.filename);
    if (!filename || seen.has(filename)) continue;

    const remaining = MAX_WORKSPACE_TOTAL_CHARS - totalChars;
    if (remaining <= 0 || out.length >= MAX_WORKSPACE_FILES) break;

    const content = item.content.slice(0, Math.min(MAX_SINGLE_FILE_CHARS, remaining));
    if (!content.trim()) continue;

    seen.add(filename);
    out.unshift({ filename, content });
    totalChars += content.length;
  }

  return out;
}

export function artifactToTelegramBuffer(artifact) {
  if (!artifact || typeof artifact !== "object") return null;
  const filename = sanitizeWorkspacePath(artifact.filename, "nish-ai-output.txt");
  const mediaType = String(artifact.mediaType || guessMediaType(filename));

  if (artifact.buffer && Buffer.isBuffer(artifact.buffer)) {
    return { filename, mediaType, buffer: artifact.buffer };
  }

  if (typeof artifact.content !== "string") return null;
  const buffer =
    artifact.encoding === "base64"
      ? Buffer.from(artifact.content, "base64")
      : Buffer.from(artifact.content, "utf8");

  return { filename, mediaType, buffer };
}
