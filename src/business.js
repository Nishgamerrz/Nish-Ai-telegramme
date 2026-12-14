import { chmodSync } from 'node:fs';
import { createBusinessReader } from './businessSources.js';
import { createHash, timingSafeEqual } from 'node:crypto';
import { isAbsolute } from 'node:path';

const digest=s=>createHash('sha256').update(String(s)).digest();
const TYPES=new Set('sale followup payment task deadline shift attendance leave stock report'.split(' '));
// Explicit opt-in durable bot service. Never used by the stateless HTTP API.
export async function createBusiness({env,telegram,reader,now=Date.now}) {
  if(!env.BUSINESS_DB_PATH){if(env.BOT_CHAT_PASSWORD||env.BUSINESS_SOURCE_URLS||env.GOOGLE_DOCS_IDS)throw new Error('Business mode requires a mounted database path');return null;}
  if(!isAbsolute(env.BUSINESS_DB_PATH)||!env.BOT_CHAT_PASSWORD||env.BOT_CHAT_PASSWORD===env.TEMPAICHAT_API_TOKEN||env.BOT_CHAT_PASSWORD===env.TELEGRAM_BOT_TOKEN)throw new Error('Business storage requires an absolute mounted path and independent password');
  const docs=createBusinessReader(env);
  reader ||= docs.read;
  const urls=JSON.parse(env.BUSINESS_SOURCE_URLS || '[]');
  if(!Array.isArray(urls)||urls.length>5)throw new Error('At most five public source URLs');
  for(const raw of urls){const u=new URL(raw);if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash)throw new Error('Use public HTTPS source URLs without credentials or query');}
  urls.push(...docs.urls);
  if(urls.length>5)throw new Error('At most five total business sources');
  const {DatabaseSync}=await import('node:sqlite');
  const db=new DatabaseSync(env.BUSINESS_DB_PATH);
  try{
    chmodSync(env.BUSINESS_DB_PATH,0o600);
    db.exec(`PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; PRAGMA max_page_count=4096;
      CREATE TABLE IF NOT EXISTS records(id INTEGER PRIMARY KEY,scope TEXT NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL,due INTEGER NOT NULL,expires INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS scope_idx ON records(scope);
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);`);
  }catch{db.close();throw new Error('Business storage unavailable');}
  // 16 MiB at SQLite default 4 KiB pages; fail closed before reserving space.
  if(Number(db.prepare('PRAGMA max_page_count').get().max_page_count)!==4096||Number(db.prepare('PRAGMA page_size').get().page_size)!==4096){db.close();throw new Error('Unsupported database page size');}
  const sessions=new Map();let busy=false,closed=false,timer,controller;
  const get=k=>db.prepare('SELECT value FROM meta WHERE key=?').get(k)?.value;
  const set=(k,v)=>db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(k,String(v));
  const pause=()=>{try{set('sleepUntil',now()+7200000);return true;}catch{return false;}};
  const interval=Number(env.BUSINESS_CHECK_MINUTES || 30);
  if(!Number.isInteger(interval)||interval<5||interval>1440){db.close();throw new Error('Business check interval must be 5–1440 minutes');}
  const password=digest(env.BOT_CHAT_PASSWORD);
  function add(scope,kind,body,due=0){
    if(!body.trim()||body.length>1500)throw new Error('Use 1–1500 characters');
    if(db.prepare('SELECT count(*) n FROM records WHERE scope=?').get(scope).n>=100||db.prepare('SELECT count(*) n FROM records').get().n>=2000)throw new Error('Record quota reached; delete completed records');
    db.prepare('INSERT INTO records(scope,kind,body,due,expires) VALUES(?,?,?,?,?)').run(scope,kind,body,due,now()+90*86400000);
  }
  async function tick(){
    if(closed||busy)return;busy=true;
    controller=new AbortController();const deadline=setTimeout(()=>controller.abort(),20000);
    try{
      db.prepare('DELETE FROM records WHERE expires<=?').run(now());
      for(let i=0;i<5;i++)if(Number(get(`sourceTime:${i}`)||0)<now()-86400000)db.prepare('DELETE FROM meta WHERE key=?').run(`sourceText:${i}`);
      for(const [k,v] of sessions)if(v<=now())sessions.delete(k);
      const due=db.prepare("SELECT * FROM records WHERE kind='reminder' AND due<=? ORDER BY due LIMIT 10").all(now());
      for(const r of due){
        if(closed)break;
        try{await telegram.sendMessage(r.scope.split(':')[0],`Reminder #${r.id}: ${r.body}`,{}, {signal:controller.signal});db.prepare('DELETE FROM records WHERE id=?').run(r.id);}
        catch{if(r.attempts>=4)db.prepare('DELETE FROM records WHERE id=?').run(r.id);else db.prepare('UPDATE records SET attempts=attempts+1,due=? WHERE id=?').run(now()+300000,r.id);}
      }
      if(closed||Number(get('sleepUntil') || 0)>now()||Number(get('nextCheck')||0)>now())return;
      set('nextCheck',now()+interval*60000);
      // Watchers opt in from their own authenticated private chat. No IDs in env.
      const watchers=db.prepare("SELECT * FROM records WHERE kind='watch' LIMIT 20").all();
      if(!watchers.length)return;
      for(let i=0;i<urls.length;i++){
        if(controller.signal.aborted||closed)break;
        try{
          const content=await reader(urls[i],{signal:controller.signal});
          set(`sourceText:${i}`,content.slice(0,4000));set(`sourceTime:${i}`,now());
          const hash=digest(content).toString('hex'),old=get(`source:${i}`);
          if(old!==hash){
            for(const w of watchers)await telegram.sendMessage(w.scope.split(':')[0],`Business source ${i+1} ${old?'changed':'baseline'} (untrusted public text; not a verified sales total):\n${content.slice(0,2500)}`,{}, {signal:controller.signal});
            set(`source:${i}`,hash);
          }
        }catch{pause();break;}
      }
    }catch{if(!closed)pause();}finally{clearTimeout(deadline);busy=false;controller=null;}
  }
  return {
    pause,
    start(){timer=setInterval(tick,15000);timer.unref();},
    async close(){if(closed)return;closed=true;clearInterval(timer);controller?.abort();while(busy)await new Promise(r=>setTimeout(r,10));sessions.clear();db.close();},
    tick,
    async handle({message,command,args='',text,send}){
      if(message.chat.type!=='private'){await send('Business/password mode is private-chat only.');return true;}
      const scope=`${message.chat.id}:${message.from.id}`;
      if(command==='start'){await send('Hi! How can I help you today!');await send('Unlock with /login your separate bot password.');return true;}
      if(command==='login'){
        await telegram.deleteMessage?.(message.chat.id,message.message_id).catch(()=>{});
        if(timingSafeEqual(password,digest(args))){if(sessions.size>=1000)sessions.clear();sessions.set(scope,now()+12*3600000);await send('Unlocked for 12 hours. /businesshelp lists durable commands.');}
        else await send('Incorrect password.');return true;
      }
      if((sessions.get(scope)||0)<=now()){await send('Please unlock with /login your separate bot password.');return true;}
      if(command==='logout'){sessions.delete(scope);await send('Locked.');return true;}
      try{
        if(command==='businesshelp'||command==='privacy'||command==='help'||command==='export'){await send('Persistent business mode: records/notes expire in 90 days; up to four conversation snippets persist for 7 days. Configured source snapshots are shared with all password holders and expire after 24 hours. /forgetbusiness deletes your personal saved data, not shared source snapshots or provider/Telegram copies. /remind 2m call customer; /reminders; /remember note; /memory; /record sale details; /records; /done ID; /watch; /unwatch; /sleep; /forgetbusiness; /logout. Record types: sale, followup, payment, task, deadline, shift, attendance, leave, stock, report. Notes expire after 90 days. Completed reminders are deleted. Website changes are notices, not automatic financial reconciliation. /sleep pauses background sources for 2 hours, not reminders/chat.');return true;}
        const reminder=(command==='remind'?`/remind ${args}`:text).match(/^(?:remind me in|\/remind)\s+(\d{1,5})\s*(m|mins?|minutes?|h|hours?)\s+(.+)$/i);
        if(reminder){const delay=Number(reminder[1])*(reminder[2].toLowerCase().startsWith('h')?3600000:60000);if(delay<60000||delay>30*86400000)throw new Error('Reminder range: 1 minute–30 days');add(scope,'reminder',reminder[3],now()+delay);await send('Reminder saved. Delivery requires the service to be running; overdue jobs retry after restart.');return true;}
        if(command==='remember'){add(scope,'memory',args);await send('Saved for up to 90 days.');return true;}
        if(command==='record'){const [kind,...body]=args.split(/\s+/);if(!TYPES.has(kind))throw new Error('Unknown record type; see /businesshelp');add(scope,kind,body.join(' '));await send('Business record saved.');return true;}
        if(['memory','records','reminders'].includes(command)){const rows=command==='records'?db.prepare('SELECT id,kind,body,due FROM records WHERE scope=? ORDER BY id DESC LIMIT 20').all(scope):db.prepare('SELECT id,kind,body,due FROM records WHERE scope=? AND kind=? ORDER BY id DESC LIMIT 20').all(scope,command==='memory'?'memory':'reminder');await send(rows.map(r=>`#${r.id} ${r.kind}: ${r.body.slice(0,140)}${r.due?' — '+new Date(r.due).toISOString():''}`).join('\n')||'No matching records.');return true;}
        if(command==='done'){if(!/^\d+$/.test(args))throw new Error('Use /done ID');const r=db.prepare('DELETE FROM records WHERE scope=? AND id=?').run(scope,Number(args));await send(r.changes?'Deleted.':'Record not found.');return true;}
        if(command==='forgetbusiness'||command==='forget'){db.prepare('DELETE FROM records WHERE scope=?').run(scope);await send('Your saved notes, records, watches and reminders were deleted. Provider/Telegram records and operator backups are separate.');return true;}
        if(command==='watch'||command==='unwatch'){db.prepare("DELETE FROM records WHERE scope=? AND kind='watch'").run(scope);if(command==='watch'){if(!urls.length)throw new Error('No BUSINESS_SOURCE_URLS configured');add(scope,'watch','Source change subscription');}await send(command==='watch'?'Subscribed to configured business sources shared with password holders.':'Unsubscribed.');return true;}
        if((command==='sleep'||/^sleep for (?:2|two) hours[.!]?$/i.test(text.trim()))){if(!pause())throw new Error('Storage unavailable');await send('Background source checks paused for two hours. Reminders and chat remain active.');return true;}
      }catch{await send('Business request failed: invalid arguments, quota/storage limit or unavailable database. See /businesshelp.');return true;}
      return false;
    },
    saveTurn(message,prompt,answer){
      const scope=`${message.chat.id}:${message.from.id}`;
      if((sessions.get(scope)||0)<=now())return;
      db.prepare("DELETE FROM records WHERE scope=? AND kind='conversation' AND id NOT IN (SELECT id FROM records WHERE scope=? AND kind='conversation' ORDER BY id DESC LIMIT 3)").run(scope,scope);
      add(scope,'conversation',`User: ${prompt.slice(0,650)}\nAssistant: ${answer.slice(0,800)}`);
      db.prepare("UPDATE records SET expires=? WHERE scope=? AND kind='conversation'").run(now()+7*86400000,scope);
    },
    context(message){
      const scope=`${message.chat.id}:${message.from.id}`;
      if((sessions.get(scope)||0)<=now())return '';
      const notes=db.prepare("SELECT kind,body FROM records WHERE scope=? AND kind!='reminder' AND kind!='watch' AND expires>? ORDER BY id DESC LIMIT 10").all(scope,now()).map(r=>`${r.kind}: ${r.body}`).join('\n').slice(0,2000);
      const sources=urls.map((u,i)=>Number(get(`sourceTime:${i}`)||0)>=now()-86400000?`Source ${i+1} observed ${get(`sourceTime:${i}`)}: ${get(`sourceText:${i}`)||''}`:'').filter(Boolean).join('\n').slice(0,2000);
      return `${notes}\n${sources}`.trim();
    },
  };
}
