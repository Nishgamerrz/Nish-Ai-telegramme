import {createHash} from 'node:crypto';
import {chmodSync,statfsSync} from 'node:fs';
import {dirname,isAbsolute} from 'node:path';
const MAX=8*1024*1024;
export const TABLES=['records','meta','members','auth_sessions','login_attempts','password_prompts','job_receipts','received_updates','workflow_items','confirmations','business_schedules','saved_files','user_preferences','chat_requests','chat_history'];
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const hash=s=>createHash('sha256').update(s).digest('hex');
export function databaseConfigurations(env){
 const configured=new Map(),fallback=[];
 for(const [key,value] of Object.entries(env)){
  if(!value)continue;
  const match=key.match(/^(?:AI_)?DATABASE_URL(?:_?([1-9]\d*))?$/);
  if(!match){if(['POSTGRES_URL','POSTGRESQL_URL'].includes(key))fallback.push(String(value).trim());continue;}
  const number=Number(match[1]||1),url=String(value).trim();if(!Number.isSafeInteger(number))throw new Error('Invalid database number');
  if(configured.has(number)&&configured.get(number)!==url)throw new Error('Conflicting numbered database configuration');configured.set(number,url);
 }
 for(const url of fallback)if(![...configured.values()].includes(url)){let n=1;while(configured.has(n))n++;configured.set(n,url);}
 return [...configured].sort(([a],[b])=>a-b).map(([number,url])=>{
  const parsed=new URL(url);if(!['postgres:','postgresql:'].includes(parsed.protocol)||!parsed.hostname)throw new Error('Only PostgreSQL connection URLs supported');
  return {label:`AI_Database_${number}`,url};
 });
}
export function databaseUrls(env){return [...new Set(databaseConfigurations(env).map(d=>d.url))];}
export function capture(db){const tables={};for(const name of TABLES){if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name))tables[name]=db.prepare(`SELECT * FROM ${name}`).all();}return {version:3,tables};}
export function restore(db,state,names=TABLES){
 if(!state)return;if(state.version!==3||!state.tables||typeof state.tables!=='object')throw new Error('Unsupported snapshot');
 db.exec('BEGIN');try{for(const name of names){const rows=state.tables[name];if(rows===undefined)continue;if(!Array.isArray(rows)||rows.length>10000)throw new Error('Invalid snapshot');
 if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name))continue;
 const columns=db.prepare(`PRAGMA table_info(${name})`).all().map(c=>c.name);db.exec(`DELETE FROM ${name}`);
 const insert=db.prepare(`INSERT INTO ${name} (${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')})`);
 for(const row of rows){if(!row||typeof row!=='object'||Object.keys(row).some(k=>!columns.includes(k)))throw new Error('Invalid stored row');insert.run(...columns.map(k=>row[k]??null));}}
 db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}
}
function localTier(path,DatabaseSync){
 if(!isAbsolute(path))throw new Error('Storage path must be absolute');
 const db=new DatabaseSync(path);chmodSync(path,0o600);
 db.exec('PRAGMA secure_delete=ON; PRAGMA max_page_count=4096;');
 const has=name=>Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
 return {name:'suga',
  async read(tenant){
   if(has('nish_checkpoints')){const r=db.prepare('SELECT revision,body FROM nish_checkpoints WHERE tenant=?').get(tenant);if(r){if(Buffer.byteLength(r.body)>MAX)throw new Error('Snapshot limit');return {revision:r.revision,state:JSON.parse(r.body)};}}
   if(has('records'))return {revision:0,state:capture(db)};return null;
  },
  async write(tenant,revision,state){
   const space=statfsSync(dirname(path));if(Number(space.bavail)*Number(space.bsize)<2*MAX)throw new Error('Local storage reserve low');
   const body=JSON.stringify(state);if(Buffer.byteLength(body)>MAX)throw new Error('Snapshot limit');
   db.exec('BEGIN IMMEDIATE');try{
    db.exec('CREATE TABLE IF NOT EXISTS nish_checkpoints(tenant TEXT PRIMARY KEY,revision INTEGER NOT NULL,body TEXT NOT NULL)');
    const current=db.prepare('SELECT revision FROM nish_checkpoints WHERE tenant=?').get(tenant);
    if(current&&current.revision>=revision)throw Object.assign(new Error('Storage revision conflict'),{code:'STORAGE_CONFLICT'});
    db.prepare('INSERT OR REPLACE INTO nish_checkpoints VALUES(?,?,?)').run(tenant,revision,body);
    // The first checkpoint includes legacy rows. Remove superseded copies atomically.
    for(const name of TABLES)if(has(name))db.exec(`DELETE FROM ${name}`);
    db.exec('COMMIT');
   }catch(error){db.exec('ROLLBACK');throw error;}
  },
  async erase(tenant){if(has('nish_checkpoints'))db.prepare('DELETE FROM nish_checkpoints WHERE tenant=?').run(tenant);for(const name of TABLES)if(has(name))db.exec(`DELETE FROM ${name}`);},
  async close(){db.close();},
 };
}
export {postgresTier} from './postgresStorage.js';
import {postgresTier} from './postgresStorage.js';
// Whole bounded business-state checkpoints, not unrelated per-user shards. Single writer/replica only.
export async function createTieredStorage({env,DatabaseSync,tiers:injected,now=Date.now}){
 const tenant=env.BUSINESS_ID||'default',tiers=[],unavailable=[];
 const databases=databaseConfigurations(env),urls=databaseUrls(env);
 if(injected)tiers.push(...injected);
 else{
  const path=env.BUSINESS_DB_PATH||env.SQLITE_PATH;
  if(path)try{tiers.push(localTier(path,DatabaseSync));}catch{unavailable.push('suga');}
  for(let i=0;i<urls.length;i++)try{tiers.push(await postgresTier(urls[i],i));}catch{unavailable.push(`database-${i+1}`);}
 }
 const snapshots=[];
 for(const tier of tiers)try{const snapshot=await tier.read(tenant);if(snapshot)snapshots.push({...snapshot,tier:tier.name});}catch{unavailable.push(tier.name);}
 let revision=0,state=null,lastHash='',mode='memory',unsafe=unavailable.length>0;
 if(!unsafe&&snapshots.length){snapshots.sort((a,b)=>b.revision-a.revision);const best=snapshots[0];if(snapshots.some(s=>s.revision===best.revision&&hash(JSON.stringify(canonical(s.state)))!==hash(JSON.stringify(canonical(best.state)))))unsafe=true;
  else{revision=best.revision;state=best.state;lastHash=hash(JSON.stringify(state));mode=best.tier;}}
 const mirrorEnabled=/^(true|1)$/i.test(env.AI_MEMORY_DATABASE_MIRROR||'');
 const mirrorTiers=mirrorEnabled?tiers.filter(t=>/^database-\d+$/.test(t.name)):[];
 const mirrorPending=new Set(mirrorTiers.filter(t=>!snapshots.some(s=>s.tier===t.name&&s.revision===revision)).map(t=>t.name)),mirrorRetry=new Map();
 async function mirror(snapshot,currentRevision,chosen){
  for(const tier of mirrorTiers){
   if(tier===chosen){mirrorPending.delete(tier.name);mirrorRetry.delete(tier.name);continue;}
   if(!mirrorPending.has(tier.name)||(mirrorRetry.get(tier.name)||0)>now())continue;
   try{await tier.write(tenant,currentRevision,snapshot);mirrorPending.delete(tier.name);mirrorRetry.delete(tier.name);}
   catch(error){
    // A competing writer is not a network outage: stop rather than overwrite/spill.
    if(error.code==='STORAGE_CONFLICT'){unsafe=true;mode='memory';return;}
    mirrorRetry.set(tier.name,now()+60000);
   }
  }
 }
 let serial=Promise.resolve(),deletionPending=Boolean(state?.purgeOlder),queued=0;
 const result={
  initial:unsafe?null:state,
  get databases(){return databases.map(({label})=>label);},
  async searchDatabaseFiles(label,scope,query,ids){
   if(unsafe)throw new Error('Storage authority unavailable');
   const configured=databases.find(d=>d.label===label);if(!configured)throw new Error('Database not configured');
   const tier=tiers.find(t=>t.name===`database-${urls.indexOf(configured.url)+1}`);
   if(!tier?.searchFiles)throw new Error('Database searches unavailable');return tier.searchFiles(tenant,scope,query,ids);
  },
  async readDatabaseFile(label,scope,selector){
   if(unsafe)throw new Error('Storage authority unavailable');
   const configured=databases.find(d=>d.label===label);if(!configured)throw new Error('Database not configured');
   const tier=tiers.find(t=>t.name===`database-${urls.indexOf(configured.url)+1}`);
   if(!tier?.readFile)throw new Error('Database file reads unavailable');
   return tier.readFile(tenant,scope,selector);
  },
  get databaseMirrorStatus(){return !mirrorEnabled?'disabled':unsafe?'paused: storage authority unverified':!mirrorTiers.length?'no database configured':mirrorPending.size?'pending: '+[...mirrorPending].join(', '):'saved';},
  get unavailableTiers(){return [...new Set(unavailable)];},
  get configuredTiers(){return [...new Set([...tiers.map(t=>t.name),...unavailable])];},
  get mode(){return unsafe?'memory':mode;},
  get uncertain(){return unsafe;},
  get warning(){return result.mode==='memory'?'Temporary memory only: changes will be lost on restart.'+(unsafe?' Some configured stores could not be verified; durable state will not be overwritten.':''):deletionPending?'Some older storage copies could not be erased; cleanup is pending.':'';},
  async save(snapshot,{eraseOlder=false}={}){
   if(queued>=2)throw new Error('Storage busy; retry shortly');queued++;
   const action=async()=>{
    snapshot={...snapshot,purgeOlder:eraseOlder||deletionPending};
    const body=JSON.stringify(snapshot);if(Buffer.byteLength(body)>MAX)throw new Error('Business state quota reached');
    const digest=hash(body);if(!eraseOlder&&!deletionPending&&digest===lastHash){if(!unsafe)await mirror(snapshot,revision,null);return;}
    if(unsafe){mode='memory';return;}
    let chosen=null;const next=revision+1;
    for(const tier of tiers){try{await tier.write(tenant,next,snapshot);chosen=tier;break;}catch(error){if(error.code==='STORAGE_CONFLICT'){unsafe=true;mode='memory';return;}/* Never log connection strings or provider errors. */}}
    if(!chosen){mode='memory';return;}
    revision=next;mode=chosen.name;lastHash=digest;
    for(const tier of mirrorTiers)mirrorPending.add(tier.name);
    await mirror(snapshot,revision,chosen);
    if(unsafe)return;
    if(eraseOlder||deletionPending){deletionPending=false;for(const tier of tiers)if(tier!==chosen&&!(mirrorEnabled&&mirrorTiers.includes(tier)&&!mirrorPending.has(tier.name)))try{await tier.erase(tenant);}catch{deletionPending=true;}}
   };
   const pending=serial.then(action).finally(()=>{queued--;});serial=pending.catch(()=>{});return pending;
  },
  async close(){await serial;for(const tier of tiers)await tier.close().catch(()=>{});},
 };
 return result;
}
