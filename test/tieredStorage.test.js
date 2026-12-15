import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createTieredStorage,databaseUrls} from '../src/tieredStorage.js';
const state=content=>({version:3,tables:{meta:[{key:'businessIdentity',value:'test'}],records:[{id:1,scope:'1:1',kind:'memory',body:content,due:0,expires:9999999999999,attempts:0}]}});
function tier(name){let saved=null;return {name,full:false,offline:false,eraseFailed:false,writes:0,async read(){if(this.offline)throw new Error('offline');return structuredClone(saved);},async write(tenant,revision,value){if(this.full||this.offline)throw new Error('capacity');this.writes++;saved={revision,state:structuredClone(value)};},async erase(){if(this.eraseFailed)throw new Error('unavailable');saved=null;},async close(){},get saved(){return saved;}};}
test('A: local first, then configured databases in order, then labelled memory; restart selects latest state',async()=>{
 const local=tier('suga'),db1=tier('database-1'),db2=tier('database-2');const tiers=[local,db1,db2];
 let storage=await createTieredStorage({env:{BUSINESS_ID:'test'},tiers});
 await storage.save(state('local'));assert.equal(storage.mode,'suga');assert.equal(db1.writes,0);
 local.full=true;await storage.save(state('first database'));assert.equal(storage.mode,'database-1');
 db1.full=true;await storage.save(state('second database'));assert.equal(storage.mode,'database-2');
 db2.full=true;await storage.save(state('temporary'));assert.equal(storage.mode,'memory');assert.match(storage.warning,/lost on restart/);
 await storage.close();storage=await createTieredStorage({env:{BUSINESS_ID:'test'},tiers});assert.equal(storage.initial.tables.records[0].body,'second database');
 local.full=false;await storage.save(state('recovered to local'));assert.equal(storage.mode,'suga');assert.equal(local.saved.state.tables.records[0].body,'recovered to local');await storage.close();
});
test('all stores are inspected; unknown or conflicting authority does not load stale users or overwrite databases',async()=>{
 const local=tier('suga'),db=tier('database-1');await local.write('test',1,state('older'));await db.write('test',2,state('newer'));db.offline=true;
 let storage=await createTieredStorage({env:{BUSINESS_ID:'test'},tiers:[local,db]});assert.equal(storage.initial,null);assert.equal(storage.uncertain,true);await storage.save(state('ephemeral'));assert.equal(local.saved.state.tables.records[0].body,'older');await storage.close();
 db.offline=false;await local.write('test',2,state('fork'));storage=await createTieredStorage({env:{BUSINESS_ID:'test'},tiers:[local,db]});assert.equal(storage.uncertain,true);await storage.close();
});
test('deletion saves latest state and erases older tier copies; failed cleanup is durable and retried',async()=>{
 const local=tier('suga'),db=tier('database-1');let storage=await createTieredStorage({env:{BUSINESS_ID:'test'},tiers:[local,db]});
 await storage.save(state('old private note'));local.full=true;await storage.save(state('new private note'));
 local.eraseFailed=true;const deleted={version:3,tables:{meta:[{key:'businessIdentity',value:'test'}],records:[]}};
 await storage.save(deleted,{eraseOlder:true});assert.match(storage.warning,/cleanup is pending/);assert.equal(db.saved.state.purgeOlder,true);await storage.close();
 local.eraseFailed=false;storage=await createTieredStorage({env:{BUSINESS_ID:'test'},tiers:[local,db]});assert.equal(storage.initial.tables.records.length,0);await storage.save(deleted);assert.equal(local.saved,null);await storage.close();
});
test('no storage configured creates memory only; supported database URLs are bounded/deduplicated and validated',async()=>{
 const storage=await createTieredStorage({env:{},tiers:[]});await storage.save(state('memory'));assert.equal(storage.mode,'memory');await storage.close();
 const url='postgresql://fake:fake@db.example/test';assert.equal(databaseUrls({DATABASE_URL:url,DATABASE_URL_2:url,POSTGRES_URL:url}).length,1);
 assert.throws(()=>databaseUrls({DATABASE_URL:'https://example.com'}));assert.deepEqual(databaseUrls({UNRELATED_SECRET:'not-a-db'}),[]);
});
test('PostgreSQL adapter uses scoped parameterized checkpoints, revision checks and explicit TLS policy',async()=>{
 const {postgresTier}=await import('../src/tieredStorage.js');let config;const queries=[];let row=null;
 class Pool{
  constructor(c){config=c;}on(){}async end(){}
  async query(sql,params){queries.push([sql,params]);if(sql.includes('to_regclass'))return{rows:[{name:'nish_checkpoints'}]};
   if(sql.startsWith('SELECT revision,octet_length'))return{rows:row?[{revision:row.revision,bytes:JSON.stringify(row.body).length}]:[]};
   if(sql.startsWith('SELECT revision,body'))return{rows:row?[row]:[]};
   if(sql.startsWith('INSERT')){if(row&&row.revision>=params[1])return{rowCount:0};row={revision:params[1],body:JSON.parse(params[2])};return{rowCount:1};}
   if(sql.startsWith('DELETE'))row=null;return {rows:[],rowCount:1};
  }
 }
 let db=await postgresTier('postgresql://fake:fake@db.example/business',0,Pool);
 await db.write('tenant',1,state('private note'));assert.deepEqual(config.ssl,{rejectUnauthorized:true});assert.equal((await db.read('tenant')).state.tables.records[0].body,'private note');
 await assert.rejects(()=>db.write('tenant',1,state('conflict')),e=>e.code==='STORAGE_CONFLICT');assert.equal(queries.some(([sql])=>sql.includes('private note')),false);
 await db.erase('tenant');assert.equal(await db.read('tenant'),null);await db.close();
 db=await postgresTier('postgresql://fake:fake@db.internal/business?sslmode=disable',0,Pool);await db.read('tenant');assert.equal(config.ssl,false);await db.close();
});
test('a runtime revision conflict does not spill conflicting state into another database',async()=>{
 const local=tier('suga'),db=tier('database-1');const storage=await createTieredStorage({env:{},tiers:[local,db]});
 local.write=async()=>{throw Object.assign(new Error('concurrent writer'),{code:'STORAGE_CONFLICT'});};await storage.save(state('conflict'));
 assert.equal(storage.uncertain,true);assert.equal(db.writes,0);await storage.close();
});
test('numbered AI database aliases keep stable labels and detect conflicting slot assignments',async()=>{
 const {databaseConfigurations}=await import('../src/tieredStorage.js');
 const one='postgresql://fake:fake@one.example/db',two='postgresql://fake:fake@two.example/db';
 assert.deepEqual(databaseConfigurations({AI_DATABASE_URL_12:two,AI_DATABASE_URL_1:one,DATABASE_URL:one}).map(d=>d.label),['AI_Database_1','AI_Database_12']);
 assert.deepEqual(databaseUrls({AI_DATABASE_URL_1:one,AI_DATABASE_URL_12:two}),[one,two]);
 assert.throws(()=>databaseConfigurations({AI_DATABASE_URL_1:two,DATABASE_URL:one}),/Conflicting/);
});
test('PostgreSQL named-file reader uses fixed parameterized SQL, user scope and size filters without writes',async()=>{
 const {postgresTier}=await import('../src/tieredStorage.js');const queries=[];
 class Pool{on(){}async end(){}async query(sql,args){queries.push({sql,args});return{rows:sql.includes('to_regclass')?[{name:'nish_checkpoints'}]:[{id:'a'.repeat(24),filename:'sales.pdf',raw:'YQ==',extracted:'[]'}]};}}
 const db=await postgresTier('postgresql://fake:fake@one.example/db',0,Pool);
 try{const row=await db.readFile('tenant','42:42',{filename:"sales' OR 1=1 --.pdf"});assert.equal(row.filename,'sales.pdf');const query=queries.at(-1);assert.deepEqual(query.args,['tenant','42:42',null,"sales' OR 1=1 --.pdf"]);assert.match(query.sql,/file->>'scope'=\$2/);assert.doesNotMatch(query.sql,/OR 1=1/);assert.ok(queries.every(q=>!/^\s*(INSERT|UPDATE|DELETE|CREATE)/.test(q.sql)));}finally{await db.close();}
});
test('database discovery has no small target cap and preserves sparse numeric labels',async()=>{
 const {databaseConfigurations}=await import('../src/tieredStorage.js');
 const env=Object.fromEntries(Array.from({length:60},(_,i)=>[`AI_DATABASE_URL_${i+1}`,`postgresql://fake:fake@db${i+1}.example/test`]));env.AI_DATABASE_URL_1001='postgresql://fake:fake@sparse.example/test';
 const sources=databaseConfigurations(env);assert.equal(sources.length,61);assert.equal(sources.at(-1).label,'AI_Database_1001');assert.equal(databaseUrls(env).length,61);
});
test('database content search binds tokens and owned IDs rather than accepting SQL fragments or identities',async()=>{
 const {postgresTier}=await import('../src/tieredStorage.js');const queries=[];let open=0,maxOpen=0;
 class Pool{constructor(){open++;maxOpen=Math.max(open,maxOpen);}on(){}async end(){open--;}async query(sql,args){queries.push({sql,args});return {rows:sql.includes('to_regclass')?[{name:'nish_checkpoints'}]:[{id:'a'.repeat(24),filename:'sales.pdf'}]};}}
 const db=await postgresTier('postgresql://fake:fake@one.example/db',0,Pool);
 try{const results=await db.searchFiles('tenant','42:42','sales PDF',['a'.repeat(24)]);assert.equal(results[0].filename,'sales.pdf');assert.deepEqual(queries.at(-1).args,['tenant','42:42',['sales','pdf'],['a'.repeat(24)]]);assert.match(queries.at(-1).sql,/ANY\(\$4::text\[\]\)/);assert.equal(open,0);assert.equal(maxOpen,1);}finally{await db.close();}
});
