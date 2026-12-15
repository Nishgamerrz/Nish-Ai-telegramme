import assert from 'node:assert/strict';
import { it } from 'node:test';
import { EventEmitter } from 'node:events';
import { createWorkspaces, createSessions, safePath } from '../src/workspace.js';
import { createVirtualCli, tokenize } from '../src/virtualCli.js';
import { publicIPv4, restrictedGet } from '../src/safeHttp.js';
import { createConcurrencyLimiter } from '../src/rateLimiter.js';

it('bounds RAM file/chat/global quotas, isolates scope, expires and clears memory', () => {
  let now = 0;
  const w = createWorkspaces({ perFile:10, perChat:15, total:20, ttlMs:10, now:() => now });
  w.put('1:1','a.txt','1234567890');
  assert.throws(() => w.put('1:1','b.txt','123456'));
  assert.throws(() => w.put('1:2','a.txt','x'.repeat(11)));
  w.put('1:2','a.txt','1234567890');
  assert.throws(() => w.put('1:3','a.txt','1'));
  assert.equal(w.files('1:3').length, 0);
  now = 11; assert.equal(w.files('1:1').length, 0); assert.equal(w.bytes, 0);
  w.put('1:1','a.txt','test'); w.clear(); assert.equal(w.bytes,0);
});
it('requires separate token, explicit user membership and unexpired opaque sessions', () => {
  let now = 0;
  const sessions = createSessions({ token:'fake-secret', allowedIds:new Set(['1']), ttlMs:10, now:() => now });
  assert.throws(() => sessions.open('wrong','1','10'));
  assert.throws(() => sessions.open('fake-secret','2','10'));
  const id = sessions.open('fake-secret','1','10'); assert.equal(sessions.key(id),'10:1');
  now=11; assert.throws(() => sessions.key(id));
  assert.throws(() => createSessions().open('','1','1'));
});
it('tokenizes without expansion and rejects shell syntax, traversal, options and execution', async () => {
  const w = createWorkspaces(), sessions = createSessions({ token:'fake', allowedIds:new Set(['1','2']) });
  w.put('10:1','a.txt','first\nsecond\nthird');
  const id = sessions.open('fake','1','10'), other = sessions.open('fake','2','10');
  const cli = createVirtualCli({ sessions, workspaces:w });
  const run = command => cli.execute(id,{ name:'run_virtual_cli',args:{ command } });
  assert.deepEqual(tokenize('grep "hello world" a.txt'), ['grep','hello world','a.txt']);
  for (const p of ['../a','/etc/passwd','a/../b','a//b','C:\\file']) assert.throws(() => safePath(p));
  for (const command of ['cat a.txt; pwd','cat a.txt | wc','echo $TOKEN','bash -c pwd','node script.js','cat ../a','ls -a','head -n 3 a.txt']) assert.equal((await run(command)).ok,false);
  // Reset rate buckets for successful operations.
  const fresh = createVirtualCli({ sessions,workspaces:w });
  const execute = command => fresh.execute(id,{ name:'run_virtual_cli',args:{command} });
  assert.equal((await execute('cat a.txt')).content,'first\nsecond\nthird');
  assert.match((await execute('wc a.txt')).content,/3 lines/);
  assert.equal((await fresh.execute(other,{ name:'read_workspace_file',args:{path:'a.txt'} })).ok,false);
  assert.equal((await fresh.execute(id,{ name:'run_virtual_cli',args:{command:'pwd', userId:'2'} })).ok,false);
  fresh.close(); assert.equal((await execute('pwd')).ok,false);
});
it('caps CLI output, redacts server secrets, limits global/user rate and concurrency', async () => {
  const w = createWorkspaces(), sessions = createSessions({token:'fake',allowedIds:new Set(['1','2'])});
  const id=sessions.open('fake','1','10'), other=sessions.open('fake','2','10');
  w.put('10:1','a.txt','secret-value\n'+'x'.repeat(20000));
  let release;
  const cli = createVirtualCli({sessions,workspaces:w,secrets:['secret-value'],hosts:new Set(['example.test']),httpGet:() => new Promise(r => { release=r; })});
  const result=await cli.execute(id,{name:'run_virtual_cli',args:{command:'cat a.txt'}});
  assert.ok(Buffer.byteLength(result.content)<=7000); assert.doesNotMatch(result.content,/secret-value/);
  const pending=cli.execute(id,{name:'run_virtual_cli',args:{command:'curl https://example.test'}});
  assert.equal((await cli.execute(other,{name:'run_virtual_cli',args:{command:'pwd'}})).ok,false);
  release('response'); await pending;
  for(let i=0;i<12;i++) await cli.execute(id,{name:'run_virtual_cli',args:{command:'pwd'}});
  assert.equal((await cli.execute(id,{name:'run_virtual_cli',args:{command:'pwd'}})).ok,false);
});
it('blocks SSRF ranges/protocols/credentials/query/ports and mixed/private DNS responses', async () => {
  for(const ip of ['127.0.0.1','10.0.0.1','169.254.169.254','168.63.129.16','172.16.1.1','192.168.1.1','100.64.0.1','0.0.0.0','224.1.1.1','198.18.0.1','192.0.2.1','::1','::ffff:8.8.8.8','2001:db8::1']) assert.equal(publicIPv4(ip),false);
  const hosts=new Set(['example.test']); let called=false;
  for(const url of ['file:///etc/passwd','http://127.0.0.1','https://user:pass@example.test','https://example.test:8443','https://example.test?a=b','https://evil.test']) {
    await assert.rejects(() => restrictedGet(url,{hosts,resolve:async()=>{called=true;return[];}}));
  }
  assert.equal(called,false);
  await assert.rejects(() => restrictedGet('https://example.test',{hosts,resolve:async()=>[{address:'8.8.8.8'},{address:'10.0.0.1'}]}));
  await assert.rejects(() => restrictedGet('https://example.test',{hosts,resolve:()=>new Promise(()=>{}),timeoutMs:10}));
});
function mockTransport({status=200, data='ok', type='text/plain', capture, hang=false, headers={}}={}) {
  return (url,options,callback) => {
    capture?.(options);
    const req=new EventEmitter(); req.end=()=> {
      if(hang) return;
      const res=new EventEmitter(); res.statusCode=status;res.headers={'content-type':type,location:'http://169.254.169.254',...headers};res.destroy=()=>{};
      callback(res); queueMicrotask(()=>{res.emit('data',Buffer.from(data));res.emit('end');});
    };
    options.signal.addEventListener('abort',()=>req.emit('error',new Error('aborted')),{once:true});
    return req;
  };
}
it('pins validated DNS, rejects all redirects, caps responses, times out and never sends auth headers', async () => {
  const hosts=new Set(['example.test']), resolve=async()=>[{address:'8.8.8.8'}];
  let options;
  assert.equal(await restrictedGet('https://example.test',{hosts,resolve,transport:mockTransport({capture:o=>options=o})}),'ok');
  options.lookup('example.test',{},(err,address,family)=>{assert.equal(address,'8.8.8.8');assert.equal(family,4);});
  assert.equal(options.headers.Authorization,undefined);
  options.lookup('example.test',{all:true},(err,addresses)=>assert.equal(addresses[0].address,'8.8.8.8'));
  for(const opts of [{status:302},{data:'x'.repeat(100),},{hang:true}]) {
    await assert.rejects(()=>restrictedGet('https://example.test',{hosts,resolve,transport:mockTransport(opts),maxBytes:10,timeoutMs:10}));
  }
});
it('concurrency limiter hands over a permit without oversubscribing', async()=>{
  const limiter=createConcurrencyLimiter({maxConcurrent:1});let active=0,max=0;
  await Promise.all(Array.from({length:12},()=>limiter.run(async()=>{active++;max=Math.max(max,active);await Promise.resolve();active--; })));
  assert.equal(max,1);assert.equal(limiter.activeCount,0);
});
it('enforces a global CLI rate across different authorized users',async()=>{
  const ids=new Set(Array.from({length:31},(_,i)=>String(i+1)));
  const sessions=createSessions({token:'fake',allowedIds:ids}),workspaces=createWorkspaces();
  const cli=createVirtualCli({sessions,workspaces});
  let i=0;
  for(const uid of ids){
    const session=sessions.open('fake',uid,'10');
    const result=await cli.execute(session,{name:'run_virtual_cli',args:{command:'pwd'}});
    assert.equal(result.ok,++i<=30);sessions.close(session);
  }
  cli.close();
});

it('optional membership restrictions still apply with a generated startup credential', async () => {
  const { loadConfig } = await import('../src/config.js');
  const config = loadConfig({TELEGRAM_BOT_TOKEN:'fake-bot',TEMPAICHAT_API_TOKEN:'short_ok',VIRTUAL_CLI_ALLOWED_TELEGRAM_IDS:'1'});
  const sessions = createSessions({token:config.virtualCliToken,allowedIds:new Set(['1'])});
  assert.throws(()=>sessions.open(config.virtualCliToken,'2','10'));
  assert.throws(()=>sessions.open('wrong','1','10'));
  assert.throws(()=>sessions.open(config.virtualCliToken,'1:2','10'));
  const id=sessions.open(config.virtualCliToken,'1','10');assert.equal(sessions.key(id),'10:1');
  sessions.clear();assert.throws(()=>sessions.key(id));
});

it('public page policy rejects attachment downloads even with text content type',async()=>{
  await assert.rejects(()=>restrictedGet('https://example.test',{hosts:new Set(['example.test']),resolve:async()=>[{address:'8.8.8.8'}],rejectDownloads:true,transport:mockTransport({headers:{'content-disposition':'attachment; filename=payload.txt'}})}));
});
it('scopes Google Docs runtime authorization to the fixed endpoint and never follows redirects',async()=>{
 const resolve=async()=>[{address:'8.8.8.8'}];let options;
 const common={resolve,googleDocsAccessToken:'fake-docs-token',hosts:new Set(['docs.googleapis.com','example.test']),transport:mockTransport({capture:o=>{options=o;}})};
 await assert.rejects(()=>restrictedGet('https://example.test/v1/documents/abcdefghijk',common));
 await assert.rejects(()=>restrictedGet('https://docs.googleapis.com/other',common));
 assert.equal(options,undefined);
 await restrictedGet('https://docs.googleapis.com/v1/documents/abcdefghijk',common);
 assert.equal(options.headers.Authorization,'Bearer fake-docs-token');
 await assert.rejects(()=>restrictedGet('https://docs.googleapis.com/v1/documents/abcdefghijk',{...common,transport:mockTransport({status:302})}));
});
it('runs supported curl GET forms through restricted HTTP, never shell flags or writes',async()=>{
 const sessions=createSessions({token:'fake',allowedIds:new Set(['1'])}),id=sessions.open('fake','1','10');
 const seen=[],cli=createVirtualCli({sessions,workspaces:createWorkspaces(),hosts:new Set(['example.test']),httpGet:async(url,options)=>{seen.push(url);assert.ok(options.signal);return '{"ok":true}';}});
 try{for(const command of ['curl https://example.test/data','curl -sS https://example.test/data','curl --silent --show-error --fail --url https://example.test/data','curl -X GET https://example.test/data','curl --request GET --url https://example.test/data'])assert.equal((await cli.execute(id,{name:'run_virtual_cli',args:{command}})).ok,true);assert.equal(seen.length,5);}finally{cli.close();}
});
it('rejects curl mutation/auth/output/redirect flags, unapproved hosts and credential exfiltration before HTTP',async()=>{
 for(const command of ['curl -X POST https://example.test','curl -d body https://example.test','curl -H Authorization:secret https://example.test','curl -L https://example.test','curl -o out.txt https://example.test','curl https://evil.test','curl http://example.test','curl https://example.test/secret-value','curl https://example.test/%73ecret-value','curl --url https://example.test https://example.test/other','curl https://example.test;pwd']){
  const sessions=createSessions({token:'fake',allowedIds:new Set(['1'])}),id=sessions.open('fake','1','10');let calls=0;
  const cli=createVirtualCli({sessions,workspaces:createWorkspaces(),hosts:new Set(['example.test']),secrets:['secret-value'],httpGet:async()=>{calls++;return 'unexpected';}});
  try{assert.equal((await cli.execute(id,{name:'run_virtual_cli',args:{command}})).ok,false,command);assert.equal(calls,0);}finally{cli.close();}
 }
});
it('CLI curl needs no hostname configuration and retains an optional explicit restriction',async()=>{
 const sessions=createSessions({token:'fake',allowedIds:new Set(['1'])}),id=sessions.open('fake','1','10');let seen;
 const cli=createVirtualCli({sessions,workspaces:createWorkspaces(),httpGet:async(url,options)=>{seen={url,options};return 'public result';}});
 try{const result=await cli.execute(id,{name:'run_virtual_cli',args:{command:'curl -sS https://public.example/data'}});assert.equal(result.ok,true);assert.equal(seen.options.allowPublicHosts,true);assert.equal(seen.url,'https://public.example/data');}finally{cli.close();}
});
it('public-host HTTP opt-in pins public DNS but blocks private DNS and metadata without an allowlist',async()=>{
 let captured;
 const result=await restrictedGet('https://any-public.example/data',{allowPublicHosts:true,resolve:async()=>[{address:'8.8.8.8'}],transport:mockTransport({data:'public response',capture:options=>{captured=options;}})});
 assert.equal(result,'public response');assert.equal(captured.method,'GET');assert.equal(captured.headers.Authorization,undefined);
 for(const address of ['127.0.0.1','10.0.0.1','169.254.169.254','168.63.129.16','::1'])await assert.rejects(()=>restrictedGet('https://any-public.example/data',{allowPublicHosts:true,resolve:async()=>[{address}]}));
 await assert.rejects(()=>restrictedGet('https://any-public.example/data',{resolve:async()=>[{address:'8.8.8.8'}]})); // Other consumers remain deny-by-default.
});
it('dedicated run_curl executes a public GET without accepting model-supplied identities',async()=>{
 const sessions=createSessions({token:'fake',allowedIds:new Set(['1'])}),id=sessions.open('fake','1','10');let requests=0;
 const cli=createVirtualCli({sessions,workspaces:createWorkspaces(),httpGet:async()=>{requests++;return 'public page';}});
 try{
 assert.equal((await cli.execute(id,{name:'run_curl',args:{url:'https://example.com'}})).ok,true);
 assert.equal((await cli.execute(id,{name:'run_curl',args:{url:'https://example.com',userId:'2'}})).ok,false);assert.equal(requests,1);
 }finally{cli.close();}
});
it('retains longer curl responses for scoped paginated workspace reads instead of losing text after preview',async()=>{
 const sessions=createSessions({token:'fake',allowedIds:new Set(['1','2'])}),id=sessions.open('fake','1','10'),other=sessions.open('fake','2','10');
 const workspaces=createWorkspaces(),cli=createVirtualCli({sessions,workspaces,httpGet:async()=>('line\n'.repeat(2000)+'LAST LINK')});
 try{const result=await cli.execute(id,{name:'run_curl',args:{url:'https://example.com'}});assert.equal(result.ok,true);assert.match(result.content,/http\/last-response.txt/);assert.match(workspaces.files('10:1')[0].content,/LAST LINK/);assert.equal((await cli.execute(other,{name:'read_workspace_file',args:{path:'http/last-response.txt'}})).ok,false);}finally{cli.close();}
});
