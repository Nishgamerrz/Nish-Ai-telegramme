import {createHash} from 'node:crypto';
import {chmodSync,statfsSync} from 'node:fs';
import {dirname,isAbsolute} from 'node:path';
const MAX=8*1024*1024;
export const TABLES=['records','meta','members','auth_sessions','login_attempts','password_prompts','job_receipts','received_updates','workflow_items','confirmations','business_schedules','saved_files','user_preferences','chat_requests'];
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
export async function postgresTier(url,index,PoolType){
 const Pool=PoolType||(await import('pg')).Pool;const parsed=new URL(url);const tls=parsed.searchParams.get('sslmode')!=='disable';parsed.searchParams.delete('sslmode');parsed.searchParams.delete('sslcert');parsed.searchParams.delete('sslkey');parsed.searchParams.delete('sslrootcert');
 const options={connectionString:parsed.toString(),ssl:tls?{rejectUnauthorized:true}:false,max:1,connectionTimeoutMillis:5000,query_timeout:5000,statement_timeout:5000,idleTimeoutMillis:1000,allowExitOnIdle:true};
 // Discover any configured target count without holding one socket pool per database.
 const pool={async query(...args){const connection=new Pool(options);connection.on('error',()=>{});try{return await connection.query(...args);}finally{await connection.end();}},async end(){}};
 return {name:`database-${index+1}`,
  async read(tenant){
   const exists=await pool.query("SELECT to_regclass('public.nish_checkpoints') AS name");if(!exists.rows[0].name)return null;
   const size=await pool.query('SELECT revision,octet_length(body::text) AS bytes FROM public.nish_checkpoints WHERE tenant=$1',[tenant]);if(!size.rows.length)return null;if(Number(size.rows[0].bytes)>MAX)throw new Error('Snapshot limit');
   const result=await pool.query('SELECT revision,body FROM public.nish_checkpoints WHERE tenant=$1',[tenant]);return {revision:Number(result.rows[0].revision),state:result.rows[0].body};
  },
  async searchFiles(tenant,scope,query,ids){
   const exists=await pool.query("SELECT to_regclass('public.nish_checkpoints') AS name");if(!exists.rows[0].name)return [];
   const tokens=query.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.slice(0,8)||[];if(!tokens.length)return [];
   const result=await pool.query(`SELECT file->>'id' AS id,file->>'filename' AS filename
    FROM public.nish_checkpoints c CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c.body->'tables'->'saved_files')='array' THEN c.body->'tables'->'saved_files' ELSE '[]'::jsonb END) AS file
    WHERE c.tenant=$1 AND c.body->>'version'='3' AND file->>'scope'=$2 AND file->>'id'=ANY($4::text[])
    AND NOT EXISTS(SELECT 1 FROM unnest($3::text[]) AS term WHERE strpos(lower(coalesce(file->>'filename','')||' '||coalesce(file->>'extracted','')),term)=0)
    LIMIT 10`,[tenant,scope,tokens,ids]);return result.rows;
  },
  async readFile(tenant,scope,selector){
   const exists=await pool.query("SELECT to_regclass('public.nish_checkpoints') AS name");if(!exists.rows[0].name)return null;
   const result=await pool.query(`SELECT file->>'id' AS id,file->>'filename' AS filename,file->>'raw' AS raw,file->>'extracted' AS extracted
    FROM public.nish_checkpoints c CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c.body->'tables'->'saved_files')='array' THEN c.body->'tables'->'saved_files' ELSE '[]'::jsonb END) AS file
    WHERE c.tenant=$1 AND c.body->>'version'='3' AND file->>'scope'=$2
    AND (($3::text IS NOT NULL AND file->>'id'=$3) OR ($3::text IS NULL AND lower(file->>'filename')=lower($4)))
    AND octet_length(file->>'raw')<=2796204 AND octet_length(file->>'extracted')<=90000 LIMIT 2`,[tenant,scope,selector.id||null,selector.filename||null]);
   if(result.rows.length>1)throw new Error('Ambiguous database filename');return result.rows[0]||null;
  },
  async write(tenant,revision,state){
   const body=JSON.stringify(state);if(Buffer.byteLength(body)>MAX)throw new Error('Snapshot limit');
   await pool.query('CREATE TABLE IF NOT EXISTS public.nish_checkpoints(tenant TEXT PRIMARY KEY,revision BIGINT NOT NULL,body JSONB NOT NULL CHECK(octet_length(body::text)<=8388608))');
   const result=await pool.query('INSERT INTO public.nish_checkpoints VALUES($1,$2,$3::jsonb) ON CONFLICT(tenant) DO UPDATE SET revision=EXCLUDED.revision,body=EXCLUDED.body WHERE nish_checkpoints.revision<EXCLUDED.revision RETURNING revision',[tenant,revision,body]);
   if(!result.rowCount)throw Object.assign(new Error('Storage revision conflict'),{code:'STORAGE_CONFLICT'});
  },
  async erase(tenant){const exists=await pool.query("SELECT to_regclass('public.nish_checkpoints') AS name");if(exists.rows[0].name)await pool.query('DELETE FROM public.nish_checkpoints WHERE tenant=$1',[tenant]);},
  async close(){await pool.end();},
 };
}
// Whole bounded business-state checkpoints, not unrelated per-user shards. Single writer/replica only.
export async function createTieredStorage({env,DatabaseSync,tiers:injected}){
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
    const digest=hash(body);if(!eraseOlder&&!deletionPending&&digest===lastHash)return;
    if(unsafe){mode='memory';return;}
    let chosen=null;const next=revision+1;
    for(const tier of tiers){try{await tier.write(tenant,next,snapshot);chosen=tier;break;}catch(error){if(error.code==='STORAGE_CONFLICT'){unsafe=true;mode='memory';return;}/* Never log connection strings or provider errors. */}}
    if(!chosen){mode='memory';return;}
    revision=next;mode=chosen.name;lastHash=digest;
    if(eraseOlder||deletionPending){deletionPending=false;for(const tier of tiers)if(tier!==chosen)try{await tier.erase(tenant);}catch{deletionPending=true;}}
   };
   const pending=serial.then(action).finally(()=>{queued--;});serial=pending.catch(()=>{});return pending;
  },
  async close(){await serial;for(const tier of tiers)await tier.close().catch(()=>{});},
 };
 return result;
}
