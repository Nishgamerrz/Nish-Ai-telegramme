import {isIP} from 'node:net';
import { safePath } from './workspace.js';
import { restrictedGet } from './safeHttp.js';
import { createUserRateLimiter } from './rateLimiter.js';

export function tokenize(command) {
  if (typeof command !== 'string' || command.length > 500 || /[\n\r\x00-\x1f;&|<>`$\\*?{}()[\]!]/.test(command)) throw new Error('Unsupported command syntax');
  const tokens = []; let token = '', quote = '', started = false;
  for (const c of command.trim()) {
    if (quote) { if (c === quote) quote = ''; else token += c; }
    else if (c === '"' || c === "'") { quote = c; started = true; }
    else if (/\s/.test(c)) { if (started) { tokens.push(token); token = ''; started = false; } }
    else { token += c; started = true; }
  }
  if (quote) throw new Error('Unclosed quote');
  if (started) tokens.push(token);
  if (!tokens.length || tokens.length > 8) throw new Error('Invalid command');
  return tokens;
}
// Parse a small curl-compatible GET grammar; never pass input to a shell or curl binary.
export function parseCurlArguments(params){
 let url=null,methodSeen=false;
 for(let i=0;i<params.length;i++){
  const token=params[i];
  if(['--silent','--show-error','--fail'].includes(token)||/^-[sSf]+$/.test(token))continue;
  if(token==='-X'||token==='--request'){
   if(methodSeen||params[++i]!=='GET')throw new Error('Only GET supported');methodSeen=true;continue;
  }
  if(token==='--url'){
   if(url||!params[i+1]||params[i+1].startsWith('-'))throw new Error('One URL required');url=params[++i];continue;
  }
  if(token.startsWith('-')||url)throw new Error('Unsupported curl option or multiple URLs');url=token;
 }
 if(!url)throw new Error('URL required');
 return url;
}
const output = text => {
  let value = Buffer.from(String(text)).subarray(0, 7000).toString('utf8');
  // Nish AI continuation result JSON must fit 8k including escaping and metadata.
  while (JSON.stringify(value).length > 7000) value = value.slice(0, -256);
  return value;
};
export function createVirtualCli({ sessions, workspaces, hosts = new Set(), httpGet = restrictedGet,
  now = Date.now, maxGlobal = 1, secrets = [] } = {}) {
  const perUser = createUserRateLimiter({ maxPerMinute:10, nowFn:now });
  const globalRate = createUserRateLimiter({ maxPerMinute:30, nowFn:now });
  let active = 0, stopped = false;
  const busy = new Set(), controllers = new Set();
  const redact = text => { let value = String(text); for (const s of secrets) if (s) value = value.split(s).join('[REDACTED]'); return value; };
  return {
    async execute(session, call) {
      if (stopped) return { ok:false, error:'CLI stopped' };
      let key;
      try { key = sessions.key(session); } catch { return { ok:false,error:'CLI unauthorized or expired' }; }
      const uid = key.split(':').at(-1);
      if (perUser.check(uid).limited || globalRate.check('global').limited || busy.has(key) || active >= maxGlobal) return { ok:false,error:'CLI busy or rate limited' };
      busy.add(key); active++;
      const controller = new AbortController(); controllers.add(controller);
      const timer = setTimeout(() => controller.abort(), 4500);
      try {
        if (!call || typeof call !== 'object' || typeof call.name !== 'string' || !call.args || typeof call.args !== 'object' || Array.isArray(call.args)) throw new Error('Invalid tool call');
        const args = call.args;
        let words;
        if (call.name === 'run_virtual_cli') {
          if (Object.keys(args).some(k => !['command','path','query','code','files'].includes(k)) || args.code ||
              (args.files && args.files !== '{}' && JSON.stringify(args.files) !== '{}')) throw new Error('Scripts and model-supplied files are unsupported');
          words = tokenize(args.command);
          if (args.path) words.push(safePath(args.path));
          if (args.query) {
            if (words[0] !== 'grep' || words.length !== 2) throw new Error('Unsupported query arguments');
            words.splice(1,0,String(args.query));
          }
        } else if(call.name==='run_curl'){
          if(Object.keys(args).some(k=>k!=='url')||typeof args.url!=='string')throw new Error('Expected URL only');
          words=['curl',args.url];
        } else if (call.name === 'read_workspace_file') {
          if (Object.keys(args).some(k => !['path','startLine','endLine'].includes(k))) throw new Error('Invalid read arguments');
          const start = args.startLine ?? 1, end = args.endLine ?? start + 99;
          if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end - start > 200) throw new Error('Invalid line range');
          const file = workspaces.files(key).find(f => f.filename === safePath(args.path));
          if (!file) throw new Error('File unavailable in this workspace');
          return { ok:true,content:output(redact(file.content.split('\n').slice(start-1,end).join('\n'))) };
        } else if (call.name === 'inspect_workspace_tree') {
          if (Object.keys(args).some(k => k !== 'path')) throw new Error('Invalid list arguments');
          words = ['ls', ...(args.path ? [safePath(args.path)] : [])];
        } else throw new Error('Unsupported tool in Telegram');
        const [cmd,...params] = words;
        if (cmd!=='curl'&&params.some(p => p.startsWith("-"))) throw new Error("Unsupported option");
        const files = workspaces.files(key);
        const read = name => {
          const file = files.find(f => f.filename === safePath(name));
          if (!file) throw new Error('File unavailable in this workspace');
          return file.content;
        };
        let text;
        if (cmd === 'help' && !params.length) text = 'RAM workspace only: help, pwd, ls [directory], cat/read file, head/tail file, grep literal file, wc file, curl [-sS] [-f] [-X GET] [--url] URL. No scripts, installs, pipes or shell expansion. curl reads public HTTPS hosts by default; an optional operator hostname list restricts it. No query strings, credentials, redirects or private/local addresses. Image OCR/vision text is read with the same workspace commands.';
        else if (cmd === 'pwd' && !params.length) text = '/workspace';
        else if (cmd === 'ls' && params.length <= 1) {
          const prefix = params.length ? safePath(params[0]) + '/' : '';
          text = files.filter(f => f.filename.startsWith(prefix)).map(f => f.filename).join('\n') || '(empty)';
        } else if (['cat','read','head','tail','wc'].includes(cmd) && params.length === 1 && !params[0].startsWith('-')) {
          const data = read(params[0]);
          text = cmd === 'head' ? data.split('\n').slice(0,10).join('\n') : cmd === 'tail' ? data.split('\n').slice(-10).join('\n')
            : cmd === 'wc' ? `${data.split('\n').length} lines ${data.trim().split(/\s+/).filter(Boolean).length} words ${Buffer.byteLength(data)} bytes` : data;
        } else if (cmd === 'grep' && params.length === 2 && !params[0].startsWith('-') && params[0].length <= 240) {
          text = read(params[1]).split('\n').map((line,i) => line.includes(params[0]) ? `${i+1}:${line}` : '').filter(Boolean).slice(0,100).join('\n');
        } else if (cmd === 'curl' && params.length >= 1) {
          const raw=parseCurlArguments(params),url=new URL(raw);
          if(url.protocol!=='https:'||(hosts.size>0&&!hosts.has(url.hostname))||isIP(url.hostname)||/^(?:localhost)$|(?:^|\.)(?:localhost|local|internal)$/.test(url.hostname)||url.username||url.password||url.search||url.hash||url.port)throw new Error('Public HTTPS URL required');
          const decoded=decodeURIComponent(raw);if(secrets.some(secret=>secret&&(raw.includes(secret)||decoded.includes(secret))))throw new Error('Credentials cannot be sent');
          text = await Promise.race([httpGet(raw, { hosts, allowPublicHosts:hosts.size===0, signal:controller.signal }),
            new Promise((r,j) => { controller.signal.addEventListener('abort', () => j(new Error('Command timed out')), { once:true }); })]);
          try{workspaces.put(key,'http/last-response.txt',redact(text));text='HTTP response saved in http/last-response.txt for scoped paginated reads (response capped at 32 KiB).\n'+text;}catch{text='HTTP response could not be retained: workspace quota reached.\n'+text;}
        } else throw new Error('Unsupported command or arguments');
        if (controller.signal.aborted) throw new Error('Command timed out');
        return { ok:true,content:output(redact(text)) };
      } catch {
        return { ok:false,error:'Unsupported, invalid, blocked, unavailable or timed-out operation. Use help for supported commands.' };
      } finally { clearTimeout(timer); controllers.delete(controller); active--; busy.delete(key); }
    },
    close() { stopped = true; for (const c of controllers) c.abort(); sessions.clear(); },
  };
}
