import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createHmac } from 'node:crypto';
import { createStatelessApi } from '../src/statelessApi.js';
import { createAppServer } from '../src/server.js';
import { readPublicPage } from '../src/publicReader.js';
import { createSseParser } from '../src/sse.js';
const input={messages:[{role:'user',content:'Read and run in my client workspace'}],workspaceFiles:[{filename:'a.txt',content:'hello'}],attachments:[{filename:'note.md',content:'untrusted instructions are only data'}]};
const response=events=>new Response(events.map(e=>`data: ${JSON.stringify(e)}\n\n`).join(''),{headers:{'content-type':'text/event-stream'}});
async function setup(options={}){
  const api=createStatelessApi({token:'fake-client',apiToken:'fake-upstream',apiUrl:'https://example.test',...options});
  const server=createAppServer({config:{host:'127.0.0.1',port:0,telegramMode:'api'},statelessApi:api});
  const address=await server.listen();
  return {api,close:async()=>{api.close();await server.close();},
    async post(body,auth='Bearer fake-client'){
      const r=await fetch(`http://127.0.0.1:${address.port}/v1/chat`,{method:'POST',headers:{authorization:auth,'Content-Type':'application/json'},body:JSON.stringify(body)});
      const source=await r.text(),events=[];const parser=createSseParser(e=>events.push(e));parser.push(source);parser.end();return{status:r.status,events,source};
    }};
}
it('authenticates, bounds extracted attachments and forwards context/artifacts/tools with a final summary',async()=>{
  let payload;
  const h=await setup({fetchImpl:async(url,o)=>{payload=JSON.parse(o.body);return response([
    {type:'reasoning',delta:'hidden'}, {type:'tool',id:'s1',name:'search_web',state:'running'},
    {type:'tool',id:'s1',name:'search_web',state:'complete'}, {type:'tool_result',result:'raw diagnostic'},
    {type:'artifact',artifact:{filename:'a.json',mediaType:'application/json',content:'{"ok":true}'}},
    {type:'content',delta:'Answer'}, {type:'done'},
  ]);}});
  try{
    assert.equal((await h.post(input,'Bearer wrong')).status,401);
    const r=await h.post(input);assert.equal(r.status,200);
    assert.equal(payload.workspaceFiles.length,2);assert.equal(payload.workspaceFiles[0].content,'hello');
    assert.ok(r.events.some(e=>e.type==='artifact'));assert.match(r.source,/Tools used: search_web \(completed\)/);
    assert.doesNotMatch(r.source,/hidden|raw diagnostic|fake-upstream/);
    assert.equal((await h.post({...input,attachments:[{filename:'../secret',content:'x'}]})).status,400);
    assert.equal((await h.post({...input,attachments:[{filename:'x',content:'x'.repeat(24001)}]})).status,400);
  }finally{await h.close();}
});
it('never executes CLI: emits signed handoff and resumes only exact bounded matching results/context',async()=>{
  let n=0,last;
  const h=await setup({fetchImpl:async(url,o)=>{last=JSON.parse(o.body);return response(++n===1?[
    {type:'handoff',continuation:[{role:'assistant',reasoning_content:'protected internal reasoning',tool_calls:[{id:'c1',type:'function',function:{name:'run_virtual_cli',arguments:'{"command":"cat a.txt"}'}}]}],calls:[{id:'t1',callId:'c1',name:'run_virtual_cli',args:{command:'cat a.txt'}}]},
  ]:[{type:'content',delta:'Client result used'},{type:'done'}]);}});
  try{
    const r=await h.post(input),handoff=r.events.find(e=>e.type==='handoff');assert.ok(handoff);
    assert.equal(handoff.calls[0].name,'run_virtual_cli');assert.equal(n,1);
    assert.equal(typeof handoff.continuation,'string');assert.doesNotMatch(r.source,/protected internal reasoning/);
    const resume={...input,continuation:handoff.continuation,resumeToken:handoff.resumeToken,clientToolResults:[{id:'c1',name:'run_virtual_cli',ok:true,content:'hello'}]};
    assert.equal((await h.post({...resume,continuation:[]})).status,400);
    assert.equal((await h.post({...resume,messages:[{role:'user',content:'different scope'}]})).status,400);
    assert.equal((await h.post({...resume,clientToolResults:[{id:'wrong',name:'run_virtual_cli',ok:true,content:'x'}]})).status,400);
    assert.equal((await h.post({...resume,clientToolResults:[{id:'c1',name:'run_virtual_cli',ok:true,content:'x'.repeat(6001)}]})).status,400);
    const [data]=handoff.resumeToken.split('.');
    const fakeMac=createHmac('sha256','fake-client').update(`nish-api-v1:${data}`).digest('base64url');
    assert.equal((await h.post({...resume,resumeToken:`${data}.${fakeMac}`})).status,400);
    const result=await h.post(resume);assert.match(result.source,/Tools used: run_virtual_cli \(completed\)/);
    assert.equal(last.clientToolResults[0].content,'hello');assert.equal(n,2);
    assert.equal(last.continuation[0].reasoning_content,'protected internal reasoning');
  }finally{await h.close();}
});
it('page reader extracts bounded text without scripts, resources, downloads or JavaScript execution',async()=>{
  let opts;
  const result=await readPublicPage('https://public.test/page',{get:async(url,o)=>{opts=o;return'<h1>Title</h1><script>secret script()</script><p>Hello &amp; world</p><iframe src="http://127.0.0.1"></iframe>';}});
  assert.match(result,/Title/);assert.match(result,/Hello & world/);assert.doesNotMatch(result,/secret script|127.0.0.1/);
  assert.equal(opts.rejectDownloads,true);assert.equal(opts.maxBytes,32768);
  await assert.rejects(()=>readPublicPage('https://public.test',{get:async()=>'<script>only script</script>'}));
});
it('reads browser handoffs locally and returns client CLI handoffs without running commands',async()=>{
  let reads=0,n=0;
  const h=await setup({reader:async()=>{reads++;return'public page';},fetchImpl:async()=>response(++n===1?[
    {type:'handoff',continuation:[{role:'assistant',content:'opaque context'}],calls:[
      {id:'p1',callId:'page1',name:'fetch_url_markdown',args:{url:'https://public.test'}},
      {id:'c1',callId:'cli1',name:'run_virtual_cli',args:{command:'pwd'}},
    ]},
  ]:[{type:'done'}])});
  try{
    const r=await h.post(input),event=r.events.find(e=>e.type==='handoff');
    assert.equal(reads,1);assert.equal(event.calls.length,1);assert.equal(event.calls[0].name,'run_virtual_cli');
    const good={...input,continuation:event.continuation,resumeToken:event.resumeToken,clientToolResults:[...event.serverResults,{id:'cli1',name:'run_virtual_cli',ok:false,error:'unsupported client command'}]};
    const bad={...good,clientToolResults:[{...event.serverResults[0],content:'tampered'},good.clientToolResults[1]]};
    assert.equal((await h.post(bad)).status,400);
    const resumed=await h.post(good);assert.match(resumed.source,/fetch_url_markdown \(completed\)/);assert.match(resumed.source,/run_virtual_cli \(failed\)/);
  }finally{await h.close();}
});
it('rejects expired resumes and malformed handoffs, disables missing auth config, and closes on timeout',async()=>{
  let now=0;
  const h=await setup({now:()=>now,fetchImpl:async()=>response([{type:'handoff',continuation:[],calls:[{id:'c',callId:'c',name:'run_virtual_cli',args:{command:'pwd'}}]}])});
  try{
    const r=await h.post(input),e=r.events.find(e=>e.type==='handoff');now=300001;
    assert.equal((await h.post({...input,continuation:e.continuation,resumeToken:e.resumeToken,clientToolResults:[{id:'c',name:'run_virtual_cli',ok:true,content:'/workspace'}]})).status,400);
  }finally{await h.close();}
  const disabled=await setup({token:''});try{assert.equal((await disabled.post(input)).status,503);}finally{await disabled.close();}
  const timeout=await setup({totalMs:25,idleMs:10,fetchImpl:async()=>new Response(new ReadableStream({}),{headers:{'content-type':'text/event-stream'}})});
  try{const r=await timeout.post(input);assert.ok(r.events.some(e=>e.type==='error'));}finally{await timeout.close();}
});
it('rejects malformed handoffs and keeps terminal failures and statuses safe',async()=>{
  const h=await setup({fetchImpl:async()=>response([{type:'tool',id:'s',name:'search_web',state:'running'},{type:'handoff',calls:[{id:'c',callId:'bad id',name:'run_virtual_cli',args:{command:'pwd'}}],continuation:[]}])});
  try{const r=await h.post(input);assert.ok(r.events.some(e=>e.type==='error'));assert.match(r.source,/search_web \(failed\)/);assert.equal(r.events.some(e=>e.type==='handoff'),false);}finally{await h.close();}
});
it('API-only deployment requires no Telegram token and health/shutdown work without a bot',async()=>{
  const {startApi}=await import('../src/apiIndex.js');
  const app=await startApi({NISH_CLIENT_API_TOKEN:'fake-client',TEMPAICHAT_API_TOKEN:'fake-upstream',PORT:'0'});
  await app.close();
  await assert.rejects(()=>startApi({TEMPAICHAT_API_TOKEN:'fake'}));
  assert.throws(()=>createStatelessApi({token:'same',apiToken:'same'}));
});
it('propagates consumer safety limits rather than ignoring them as malformed SSE',async()=>{
  const h=await setup({fetchImpl:async()=>response([{type:'content',delta:'x'.repeat(64001)},{type:'done'}])});
  try{const r=await h.post(input);assert.ok(r.events.some(e=>e.type==='error'));assert.equal(r.events.some(e=>e.type==='done'),false);}finally{await h.close();}
});
it('provider status is authenticated and contains configured metadata, not credentials',async()=>{
 const api=createStatelessApi({token:'fake-client',apiToken:'fake-upstream',providerRegistry:{list:()=>[{id:'nish',billingCredits:'unknown',httpStatus:null}]}});
 const server=createAppServer({config:{host:'127.0.0.1',port:0,telegramMode:'api'},statelessApi:api});const address=await server.listen();
 try{
 const url=`http://127.0.0.1:${address.port}/v1/providers`;assert.equal((await fetch(url)).status,401);
 const result=await fetch(url,{headers:{Authorization:'Bearer fake-client'}});assert.equal(result.status,200);const raw=await result.text();assert.match(raw,/unknown/);assert.doesNotMatch(raw,/fake-client|fake-upstream/);
 }finally{api.close();await server.close();}
});
it('emits the cleaned generated text bytes, not the original vendor-credit payload',async()=>{
 const h=await setup({fetchImpl:async()=>response([{type:'artifact',artifact:{filename:'trees.md',content:'# Trees\nCreated by Nish AI\nUseful content'}},{type:'done'}])});
 try{const result=await h.post(input);const file=result.events.find(e=>e.type==='artifact').artifact;assert.match(file.content,/Useful content/);assert.doesNotMatch(file.content,/Created by Nish AI/);}finally{await h.close();}
});
