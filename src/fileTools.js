export const MAX_TELEGRAM_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_WORKSPACE_FILES = 20;
export const MAX_WORKSPACE_TOTAL_CHARS = 24_000;
export const MAX_SINGLE_FILE_CHARS = 20_000;
const TEXT = new Set('srt vtt tex rst properties cfg tmp ipynb fodt fods fodp svg txt md markdown json jsonl csv tsv log rtf xhtml env ics vcf eml mbox bat ps1 js mjs cjs ts tsx jsx py rb go rs java kt c h cpp hpp cs php html htm css scss sql sh lua luau xml yaml yml toml ini conf r swift dart'.split(' '));
export function getExtension(name) { return String(name).split('.').at(-1).toLowerCase(); }
export function sanitizeWorkspacePath(name, fallback = 'file.txt') {
  return String(name || fallback).replaceAll('\\','/').split('/').at(-1).replace(/[^A-Za-z0-9_. -]/g,'_').replace(/^\.+/,'').slice(0,120) || fallback;
}
export function guessMediaType(name) {
  return ({ json:'application/json', csv:'text/csv', svg:'image/svg+xml', pdf:'application/pdf', md:'text/markdown' })[getExtension(name)] || 'text/plain';
}
export function parseUploadedFileBuffer({ filename, buffer }) {
  if (!Buffer.isBuffer(buffer) || buffer.length > MAX_TELEGRAM_FILE_BYTES) throw new Error('File exceeds 2 MiB upload limit');
  const safe = sanitizeWorkspacePath(filename);
  if (!TEXT.has(getExtension(safe))) throw new Error('Unsupported format: use UTF-8 text, Markdown, JSON, CSV, logs or source text; PDF, images and archives are not supported');
  // MIME/extension never override actual byte validation. No binary or archive parsing.
  const prefix = buffer.subarray(0,16).toString('latin1');
  if (/^(%PDF-|PK\x03\x04|\x89PNG|GIF8|\x7fELF|MZ|\xff\xd8|\x1f\x8b)/.test(prefix)) throw new Error('Binary signature is not supported text');
  let text;
  try { text = new TextDecoder('utf-8',{ fatal:true }).decode(buffer); } catch { throw new Error('File is not valid UTF-8 text'); }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) throw new Error('Binary/control data is not supported text');
  if (!text.trim()) throw new Error('File is empty');
  return { files:[{ filename:safe,content:text.slice(0,MAX_SINGLE_FILE_CHARS) }], summaryNote:`Read UTF-8 text file ${safe}. Extracted text is limited to 20,000 characters per file and 24,000 characters of initial API context.` };
}
export function boundWorkspaceFiles(files) {
  const out = [], seen = new Set(); let chars = 0;
  for (const f of [...files].reverse()) {
    if (!f || typeof f.content !== 'string') continue;
    const filename = sanitizeWorkspacePath(f.filename);
    if (seen.has(filename)) continue;
    const content = f.content.slice(0,Math.min(MAX_SINGLE_FILE_CHARS,MAX_WORKSPACE_TOTAL_CHARS-chars));
    if (!content || out.length >= MAX_WORKSPACE_FILES) break;
    out.unshift({ filename,content }); seen.add(filename); chars += content.length;
  }
  return out;
}
export function artifactToTelegramBuffer(artifact) {
  if (!artifact || typeof artifact.content !== 'string' || artifact.content.length > 900000 || typeof artifact.filename !== 'string') return null;
  const filename = sanitizeWorkspacePath(artifact.filename);
  if (filename.endsWith('.design.json')) return null;
  const ext = getExtension(filename), mediaType = String(artifact.mediaType || guessMediaType(filename)).split(';')[0];
  const isPdf = ext === 'pdf' && mediaType === 'application/pdf';
  const isSvg = ext === 'svg' && mediaType === 'image/svg+xml';
  if (!isPdf && !isSvg && !(TEXT.has(ext) && (/^text\/[a-z0-9.+-]+$/.test(mediaType) || ['application/json','application/xml','application/javascript','application/sql'].includes(mediaType)))) return null;
  if (isPdf) {
    if (artifact.encoding !== 'base64' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(artifact.content)) return null;
  } else if (artifact.encoding && !['utf8','utf-8'].includes(artifact.encoding)) return null;
  const buffer = Buffer.from(artifact.content,isPdf ? 'base64' : 'utf8');
  if (!buffer.length || buffer.length > 900000 || (isPdf && buffer.subarray(0,5).toString() !== '%PDF-')) { buffer.fill(0); return null; }
  if (isSvg && (!/<svg[\s>]/i.test(artifact.content) || /<script|<foreignObject|\bon\w+\s*=|javascript:/i.test(artifact.content))) { buffer.fill(0); return null; }
  return { filename,mediaType,buffer };
}
