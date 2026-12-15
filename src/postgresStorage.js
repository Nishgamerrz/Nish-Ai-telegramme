const MAX=8*1024*1024;
const marker='nish-telegram-storage-v1';
const conflict=()=>Object.assign(new Error('Storage revision conflict'),{code:'STORAGE_CONFLICT'});
export async function postgresTier(url,index,PoolType){
 const Pool=PoolType||(await import('pg')).Pool,parsed=new URL(url);
 const tls=parsed.searchParams.get('sslmode')!=='disable';
 for(const key of ['sslmode','sslcert','sslkey','sslrootcert'])parsed.searchParams.delete(key);
 const options={connectionString:parsed.toString(),ssl:tls?{rejectUnauthorized:true}:false,max:1,connectionTimeoutMillis:5000,query_timeout:5000,statement_timeout:5000,idleTimeoutMillis:1000,allowExitOnIdle:true};
 async function operation(tenant,action){
  const pool=new Pool(options);pool.on('error',()=>{});let client;
  try{
   client=await pool.connect();await client.query('BEGIN');
   // Serialize schema setup and migration, including across bot processes.
   await client.query("SELECT pg_advisory_xact_lock(179831, 7529)");
   for(const [name,definition] of [
    ['ai_memory','tenant TEXT PRIMARY KEY,revision BIGINT NOT NULL,body JSONB NOT NULL CHECK(octet_length(body::text)<=8388608)'],
    ['files','tenant TEXT NOT NULL,scope TEXT NOT NULL,id TEXT NOT NULL,filename TEXT NOT NULL,raw TEXT NOT NULL,extracted TEXT NOT NULL,bytes BIGINT NOT NULL,created BIGINT NOT NULL,ordinal INTEGER NOT NULL,PRIMARY KEY(tenant,scope,id)'],
   ]){
    const exists=await client.query('SELECT to_regclass($1) AS name',[`public.${name}`]);
    if(exists.rows[0].name){
     const owner=await client.query('SELECT obj_description(to_regclass($1)) AS marker',[`public.${name}`]);
     if(owner.rows[0].marker!==marker)throw new Error('Incompatible or unowned storage table');
    }else{
     await client.query(`CREATE TABLE public.${name}(${definition})`);
     await client.query(`COMMENT ON TABLE public.${name} IS '${marker}'`);
    }
   }
   const legacy=await client.query("SELECT to_regclass('public.nish_checkpoints') AS name");
   if(legacy.rows[0].name){
    const old=await client.query('SELECT revision,body,octet_length(body::text) AS bytes FROM public.nish_checkpoints WHERE tenant=$1 FOR UPDATE',[tenant]);
    if(old.rows.length){
     if(Number(old.rows[0].bytes)>MAX)throw new Error('Snapshot limit');
     const current=await client.query('SELECT revision FROM public.ai_memory WHERE tenant=$1',[tenant]);
     // A leftover dual authority must not silently discard either copy.
     if(current.rows.length)throw new Error('Ambiguous storage migration');
     await put(client,tenant,Number(old.rows[0].revision),old.rows[0].body);
     await client.query('DELETE FROM public.nish_checkpoints WHERE tenant=$1',[tenant]);
    }
   }
   const result=await action(client);await client.query('COMMIT');return result;
  }catch(error){if(client)await client.query('ROLLBACK').catch(()=>{});throw error;}
  finally{client?.release();await pool.end();}
 }
 async function put(client,tenant,revision,state){
  if(state?.version!==3||!state.tables||!Number.isSafeInteger(revision))throw new Error('Unsupported snapshot');
  if(Buffer.byteLength(JSON.stringify(state))>MAX)throw new Error('Snapshot limit');
  const files=state.tables.saved_files||[];if(!Array.isArray(files)||files.length>10000)throw new Error('Invalid files');
  const memory={...state,tables:{...state.tables}};delete memory.tables.saved_files;
  const result=await client.query('INSERT INTO public.ai_memory(tenant,revision,body) VALUES($1,$2,$3::jsonb) ON CONFLICT(tenant) DO UPDATE SET revision=EXCLUDED.revision,body=EXCLUDED.body WHERE ai_memory.revision<EXCLUDED.revision RETURNING revision',[tenant,revision,JSON.stringify(memory)]);
  if(!result.rowCount)throw conflict();
  await client.query('DELETE FROM public.files WHERE tenant=$1',[tenant]);
  for(const [ordinal,f] of files.entries())await client.query('INSERT INTO public.files(tenant,scope,id,filename,raw,extracted,bytes,created,ordinal) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[tenant,f.scope,f.id,f.filename,f.raw,f.extracted,f.bytes,f.created,ordinal]);
 }
 return {name:`database-${index+1}`,
  read:tenant=>operation(tenant,async c=>{
   const r=await c.query('SELECT revision,body,octet_length(body::text) AS bytes FROM public.ai_memory WHERE tenant=$1',[tenant]);if(!r.rows.length)return null;
   if(Number(r.rows[0].bytes)>MAX)throw new Error('Snapshot limit');
   const usage=await c.query('SELECT count(*)::int AS count,coalesce(sum(octet_length(raw)+octet_length(extracted)+octet_length(filename)),0)::float8 AS bytes FROM public.files WHERE tenant=$1',[tenant]);
   if(usage.rows[0].count>10000||usage.rows[0].bytes>MAX)throw new Error('Snapshot limit');
   const files=await c.query('SELECT scope,id,filename,raw,extracted,bytes::float8 AS bytes,created::float8 AS created FROM public.files WHERE tenant=$1 ORDER BY ordinal',[tenant]);
   const state=r.rows[0].body;state.tables.saved_files=files.rows;
   if(Buffer.byteLength(JSON.stringify(state))>MAX)throw new Error('Snapshot limit');return {revision:Number(r.rows[0].revision),state};
  }),
  write:(tenant,revision,state)=>operation(tenant,c=>put(c,tenant,revision,state)),
  erase:tenant=>operation(tenant,async c=>{await c.query('DELETE FROM public.files WHERE tenant=$1',[tenant]);await c.query('DELETE FROM public.ai_memory WHERE tenant=$1',[tenant]);}),
  searchFiles:(tenant,scope,query,ids)=>operation(tenant,async c=>{
   const tokens=query.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.slice(0,8)||[];if(!tokens.length)return [];
   return (await c.query(`SELECT id,filename FROM public.files WHERE tenant=$1 AND scope=$2 AND id=ANY($4::text[])
    AND NOT EXISTS(SELECT 1 FROM unnest($3::text[]) AS term WHERE strpos(lower(filename||' '||extracted),term)=0) LIMIT 10`,[tenant,scope,tokens,ids])).rows;
  }),
  readFile:(tenant,scope,selector)=>operation(tenant,async c=>{
   const r=await c.query(`SELECT id,filename,raw,extracted FROM public.files WHERE tenant=$1 AND scope=$2
    AND (($3::text IS NOT NULL AND id=$3) OR ($3::text IS NULL AND lower(filename)=lower($4)))
    AND octet_length(raw)<=2796204 AND octet_length(extracted)<=90000 LIMIT 2`,[tenant,scope,selector.id||null,selector.filename||null]);
   if(r.rows.length>1)throw new Error('Ambiguous database filename');return r.rows[0]||null;
  }),
  async close(){},
 };
}
