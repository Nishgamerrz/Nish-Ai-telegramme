import {cleanGeneratedText} from './generatedFilePolicy.js';
import {redactText} from './logger.js';
export const MAX_TELEGRAM_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_WORKSPACE_FILES = 20;
export const MAX_WORKSPACE_TOTAL_CHARS = 24_000;
export const MAX_SINGLE_FILE_CHARS = 20_000;
const NON_TEXT = new Set('pdf zip gz tgz tar 7z rar xlsx xlsm xls xlsb ods doc docx ppt pptx odt odp epub numbers pages pst ost exe dll so wasm bin png jpg jpeg gif webp tif tiff mp3 mp4 wav ogg flac mov sqlite db p12 pfx'.split(' '));
// Text files may use custom extensions; a binary format name still needs a real encoder.
const textExtension=ext=>/^[a-z0-9][a-z0-9_-]{0,31}$/i.test(ext)&&!NON_TEXT.has(ext);
export const OFFICE_MIMES={pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation',odt:'application/vnd.oasis.opendocument.text',epub:'application/epub+zip',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'};
export function getExtension(name) { return String(name).split('.').at(-1).toLowerCase(); }
export function sanitizeWorkspacePath(name, fallback = 'file.txt') {
  return String(name || fallback).replaceAll('\\','/').split('/').at(-1).replace(/[^A-Za-z0-9_. -]/g,'_').replace(/^\.+/,'').slice(0,120) || fallback;
}
export function guessMediaType(name) {
  return ({...OFFICE_MIMES, json:'application/json', csv:'text/csv', svg:'image/svg+xml', pdf:'application/pdf', md:'text/markdown' })[getExtension(name)] || 'text/plain';
}
export function parseUploadedFileBuffer({ filename, buffer }) {
  if (!Buffer.isBuffer(buffer) || buffer.length > MAX_TELEGRAM_FILE_BYTES) throw new Error('File exceeds 2 MiB upload limit');
  const safe = sanitizeWorkspacePath(filename);
  if (NON_TEXT.has(getExtension(safe))) throw new Error('This format requires a supported dedicated decoder; it is not plain text');
  // MIME/extension never override actual byte validation. No binary or archive parsing.
  const prefix = buffer.subarray(0,16).toString('latin1');
  if (/^(%PDF-|PK\x03\x04|\x89PNG|GIF8|\x7fELF|MZ|\xff\xd8|\x1f\x8b)/.test(prefix)) throw new Error('Binary signature is not supported text');
  let text;
  let encoding='utf-8';
  if(buffer[0]===0xff&&buffer[1]===0xfe)encoding='utf-16le';
  if(buffer[0]===0xfe&&buffer[1]===0xff)encoding='utf-16be';
  try { text = new TextDecoder(encoding,{ fatal:true }).decode(buffer); } catch { throw new Error('File is not supported Unicode text'); }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) throw new Error('Binary/control data is not supported text');
  if (!text.trim()) throw new Error('File is empty');
  // Environment/config files remain data: never execute assignments or use uploaded keys.
  text=redactText(text).replace(/-----BEGIN ([A-Z ]*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/g,'[REDACTED_PRIVATE_KEY]');
  text=text.replace(/^(\s*(?:export\s+)?[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|PRIVATE_KEY|DATABASE_URL|CONNECTION_STRING)[A-Z0-9_]*\s*=)[^\r\n]*/gmi,'$1[REDACTED_SECRET]');
  return { files:[{ filename:safe,content:text.slice(0,MAX_SINGLE_FILE_CHARS) }], summaryNote:`Read validated ${encoding} text file ${safe} as inert data (extension alone does not establish format). Common secret assignments are redacted from extracted text. Extracted text is limited to 20,000 characters per file and 24,000 characters of initial API context.` };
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
  if (!artifact || typeof artifact.content !== 'string' || artifact.content.length > 2796204 || typeof artifact.filename !== 'string') return null;
  const filename = sanitizeWorkspacePath(artifact.filename);
  if (filename.endsWith('.design.json')) return null;
  const ext=getExtension(filename),declared=String(artifact.mediaType||guessMediaType(filename)).split(';')[0].trim().toLowerCase();
  const mediaType=ext==='svg'&&['image/svg+xml','text/plain','application/octet-stream'].includes(declared)?'image/svg+xml':ext==='pdf'&&declared==='application/octet-stream'?'application/pdf':OFFICE_MIMES[ext]&&declared==='application/octet-stream'?OFFICE_MIMES[ext]:declared;
  const isOffice=Boolean(OFFICE_MIMES[ext]&&mediaType===OFFICE_MIMES[ext]);
  const isImage=(ext==='png'&&mediaType==='image/png')||(['jpg','jpeg'].includes(ext)&&mediaType==='image/jpeg');
  const isPdf=ext==='pdf'&&mediaType==='application/pdf',isSvg=ext==='svg'&&mediaType==='image/svg+xml';
  if(!isPdf&&!isSvg&&!isOffice&&!isImage&&!(textExtension(ext)&&(/^text\/[a-z0-9.+-]+$/.test(mediaType)||['application/json','application/xml','application/javascript','application/sql'].includes(mediaType))))return null;
  const encoding=artifact.encoding||'utf8';let content=artifact.content,decoded;
  if(encoding==='base64'){
    content=content.replace(/[ \t\r\n]/g,'');
    if(!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(content))return null;
    decoded=Buffer.from(content,'base64');
    if(!isPdf&&!isOffice&&!isImage){try{content=new TextDecoder('utf-8',{fatal:true}).decode(decoded);}catch{decoded.fill(0);return null;}decoded.fill(0);decoded=null;}
  }else if(isPdf||isOffice||isImage||!['utf8','utf-8'].includes(encoding))return null;
  if(!isPdf&&!isOffice&&!isImage&&(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(content)||/^(?:%PDF-|PK\x03\x04|\x89PNG|GIF8|\x7fELF|MZ)/.test(content)))return null;
  const buffer=(isPdf||isOffice||isImage)?decoded:Buffer.from(cleanGeneratedText(content),'utf8');
  if(!buffer.length||buffer.length>((isPdf||isOffice||isImage)?2*1024*1024:900000)||(isPdf&&buffer.subarray(0,5).toString()!=='%PDF-')){buffer.fill(0);return null;}
  if(isImage&&!(mediaType==='image/png'?buffer.subarray(0,8).toString('hex')==='89504e470d0a1a0a':buffer.subarray(0,3).toString('hex')==='ffd8ff')){buffer.fill(0);return null;}
  if(isOffice&&buffer.subarray(0,4).toString('hex')!=='504b0304'){buffer.fill(0);return null;}
  if(isSvg&&(!/<(?:[A-Za-z_][\w.-]*:)?svg[\s>]/i.test(content)||/<script|<foreignObject|\bon\w+\s*=|javascript:/i.test(content))){buffer.fill(0);return null;}
  return { filename,mediaType,buffer };
}
