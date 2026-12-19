import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createLogger, redactText } from "../src/logger.js";
import { createNishAiClient, formatToolStatusLine, NishAiError } from "../src/nishAiClient.js";

function sseResponse(events, status = 200, headers = {}) {
  const encoder = new TextEncoder();
  let i = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (i >= events.length) {
        controller.close();
        return;
      }
      const item = events[i++];
      const str = typeof item === "string" ? item : `data: ${JSON.stringify(item)}\n\n`;
      controller.enqueue(encoder.encode(str));
    },
  });
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      ...headers,
    },
  });
}

describe("Nish AI API Client", () => {
  it("streams content deltas, tracks tool running/completed/failed statuses, and strips hidden reasoning/tool_result", async () => {
    const capturedHeaders = [];
    const capturedBodies = [];

    const mockFetch = async (_url, init) => {
      capturedHeaders.push(init.headers);
      capturedBodies.push(JSON.parse(init.body));
      return sseResponse([
        { type: "heartbeat" },
        { type: "checkpoint" },
        { type: "reasoning", delta: "SECRET INTERNAL CHAIN OF THOUGHT" },
        { type: "tool", id: 1, name: "search_web", state: "running" },
        {
          type: "tool_result",
          id: 1,
          name: "search_web",
          query: "private internal query",
          results: [{ title: "Result", url: "https://example.com" }],
        },
        { type: "tool", id: 1, name: "search_web", state: "complete", summary: "2 results" },
        { type: "tool", id: 2, name: "calculate", state: "running" },
        { type: "tool", id: 2, name: "calculate", state: "failed" },
        { type: "content", delta: "Based on search, " },
        { type: "content", delta: "here is your answer." },
        { type: "done" },
      ]);
    };

    const client = createNishAiClient({
      apiUrl: "https://nishproductions.pages.dev/nishaichat/api/",
      apiToken: "mock-test-token-placeholder",
      fetchImpl: mockFetch,
    });

    const contentUpdates = [];
    const toolNotifications = [];

    const result = await client.streamChat({
      messages: [{ role: "user", content: "What is happening?" }],
      memorySummary: "Earlier user asked about Node.js.",
      onContent: (text) => contentUpdates.push(text),
      onToolStatus: (update) => toolNotifications.push(update.line),
    });

    assert.equal(capturedHeaders[0].Authorization, "Bearer mock-test-token-placeholder");
    assert.equal(capturedBodies[0].memorySummary, "Earlier user asked about Node.js.");
    assert.equal(capturedBodies[0].messages[0].role,"user");
    assert.match(capturedBodies[0].messages[0].content,/What is happening\?/);
    assert.doesNotMatch(capturedBodies[0].messages[0].content,/Generated-file requirements/);

    assert.equal(result.content, "Based on search, here is your answer.");
    assert.ok(!result.content.includes("SECRET INTERNAL CHAIN OF THOUGHT"));
    assert.ok(!result.content.includes("private internal query"));

    assert.deepEqual(toolNotifications, [
      "Tool: search_web — running",
      "Tool: search_web — completed",
      "Tool: calculate — running",
      "Tool: calculate — failed",
    ]);

    assert.equal(result.tools.length, 2);
    assert.equal(result.tools[0].name, "search_web");
    assert.equal(result.tools[0].status, "completed");
    assert.equal(result.tools[1].name, "calculate");
    assert.equal(result.tools[1].status, "failed");
  });

  it("handles checkpoint and reset events (provider failover and full request reset) cleanly", async () => {
    const mockFetch = async () =>
      sseResponse([
        { type: "checkpoint" },
        { type: "content", delta: "Partial broken provider output..." },
        { type: "reset", scope: "provider" },
        { type: "content", delta: "Clean recovered answer" },
        { type: "checkpoint" },
        { type: "content", delta: " plus extra" },
        { type: "done" },
      ]);

    const client = createNishAiClient({
      apiUrl: "https://nishproductions.pages.dev/nishaichat/api/",
      apiToken: "mock-test-token",
      fetchImpl: mockFetch,
    });

    const snapshots = [];
    const res = await client.streamChat({
      messages: [{ role: "user", content: "Test reset" }],
      onContent: (txt) => snapshots.push(txt),
    });

    assert.equal(res.content, "Clean recovered answer plus extra");
    assert.ok(!res.content.includes("Partial broken provider output"));
    assert.ok(snapshots.includes(""));
  });

  it("handles 401, 429, 502, stream error, and timeouts safely without leaking upstream error bodies or tokens", async () => {
    const logSinkLines = [];
    const logger = createLogger({
      secrets: ["super-secret-bearer-placeholder"],
      sink: {
        log: (l) => logSinkLines.push(l),
        warn: (l) => logSinkLines.push(l),
        error: (l) => logSinkLines.push(l),
      },
    });

    // 401 test with sensitive upstream body
    const client401 = createNishAiClient({
      apiUrl: "https://nishproductions.pages.dev/nishaichat/api/",
      apiToken: "super-secret-bearer-placeholder",
      logger,
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: "Upstream secret leak: sk-upstream-99999" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        }),
    });

    await assert.rejects(
      () => client401.streamChat({ messages: [{ role: "user", content: "Hi" }] }),
      (err) => {
        assert.ok(err instanceof NishAiError);
        assert.equal(err.status, 401);
        assert.ok(!err.userMessage.includes("sk-upstream-99999"));
        assert.ok(!err.userMessage.includes("super-secret-bearer-placeholder"));
        return true;
      }
    );

    // 429 test with Retry-After
    const client429 = createNishAiClient({
      apiUrl: "https://nishproductions.pages.dev/nishaichat/api/",
      apiToken: "super-secret-bearer-placeholder",
      logger,
      fetchImpl: async () =>
        new Response("Upstream raw rate limit dump", {
          status: 429,
          headers: { "retry-after": "12" },
        }),
    });

    await assert.rejects(
      () => client429.streamChat({ messages: [{ role: "user", content: "Hi" }] }),
      (err) => {
        assert.equal(err.status, 429);
        assert.equal(err.retryAfterSeconds, 12);
        assert.match(err.userMessage, /12s/);
        assert.ok(!err.userMessage.includes("Upstream raw"));
        return true;
      }
    );

    // 502 test
    const client502 = createNishAiClient({
      apiUrl: "https://nishproductions.pages.dev/nishaichat/api/",
      apiToken: "super-secret-bearer-placeholder",
      logger,
      fetchImpl: async () =>
        new Response("<html>502 Bad Gateway nginx internal host</html>", { status: 502 }),
    });

    await assert.rejects(
      () => client502.streamChat({ messages: [{ role: "user", content: "Hi" }] }),
      (err) => {
        assert.equal(err.status, 502);
        assert.ok(!err.userMessage.includes("nginx"));
        return true;
      }
    );

    // Timeout test
    const clientTimeout = createNishAiClient({
      apiUrl: "https://nishproductions.pages.dev/nishaichat/api/",
      apiToken: "super-secret-bearer-placeholder",
      firstByteTimeoutMs: 60,
      idleTimeoutMs: 60,
      totalTimeoutMs: 200,
      logger,
      fetchImpl: async (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
        }),
    });

    await assert.rejects(
      () => clientTimeout.streamChat({ messages: [{ role: "user", content: "Hi" }] }),
      (err) => {
        assert.equal(err.code, "TIMEOUT");
        assert.match(err.userMessage, /timed out/i);
        return true;
      }
    );

    // Ensure logs never contain the secret token
    for (const line of logSinkLines) {
      assert.ok(!line.includes("super-secret-bearer-placeholder"));
      assert.ok(!line.includes("sk-upstream-99999"));
    }

    assert.equal(
      redactText("Authorization: Bearer secret123", ["secret123"]),
      "Authorization: Bearer [REDACTED]"
    );
    assert.equal(formatToolStatusLine("search_web", "complete"), "Tool: search_web — completed");
  });

  it("handles browser-tool handoff gracefully by returning safe fallback continuation", async () => {
    let callCount = 0;
    const mockFetch = async (_url, init) => {
      callCount += 1;
      const body = JSON.parse(init.body);
      if (callCount === 1) {
        return sseResponse([
          {
            type: "handoff",
            continuation: [
              {
                role: "assistant",
                content: null,
                tool_calls: [{ id: "call_1", type: "function", function: { name: "html_sandbox", arguments: "{}" } }],
              },
            ],
            calls: [{ id: 1, callId: "call_1", name: "html_sandbox", args: {} }],
          },
        ]);
      }
      assert.equal(body.clientToolResults.length, 1);
      assert.equal(body.clientToolResults[0].ok, false);
      return sseResponse([
        { type: "content", delta: "Here is the HTML code directly instead." },
        { type: "done" },
      ]);
    };

    const client = createNishAiClient({
      apiUrl: "https://nishproductions.pages.dev/nishaichat/api/",
      apiToken: "mock-token",
      fetchImpl: mockFetch,
    });

    const res = await client.streamChat({
      messages: [{ role: "user", content: "Open sandbox" }],
    });

    assert.equal(callCount, 2);
    assert.equal(res.content, "Here is the HTML code directly instead.");
    assert.equal(res.tools[0].name, "html_sandbox");
    assert.equal(res.tools[0].status, "failed");
  });
});

describe('bounded initial gateway recovery',()=>{
 const messages=[{role:'user',content:'Hi'}];
 const client=fetchImpl=>createNishAiClient({apiUrl:'https://example.com/ai',apiToken:'test-placeholder',fetchImpl});
 it('retries a transient 503 once using the identical payload and cancels the failed body',async()=>{
  const bodies=[];let cancelled=0;
  const ai=client(async(_url,init)=>{bodies.push(init.body);return bodies.length===1?new Response(new ReadableStream({cancel(){cancelled++;}}),{status:503}):sseResponse([{type:'content',delta:'Recovered'},{type:'done'}]);});
  assert.equal((await ai.streamChat({messages})).content,'Recovered');assert.equal(bodies.length,2);assert.equal(bodies[0],bodies[1]);assert.equal(cancelled,1);
 });
 it('bounds sustained failures and preserves long Retry-After without an early retry',async()=>{
  let calls=0;await assert.rejects(()=>client(async()=>{calls++;return new Response('private diagnostic',{status:503});}).streamChat({messages}),e=>e.code==='UPSTREAM_UNAVAILABLE'&&!e.message.includes('private diagnostic'));
  assert.equal(calls,2);calls=0;
  await assert.rejects(()=>client(async()=>{calls++;return new Response('',{status:503,headers:{'retry-after':'30'}});}).streamChat({messages}),e=>e.retryAfterSeconds===30&&e.userMessage.includes('30s'));
  assert.equal(calls,1);
 });
 it('does not retry authentication, rate limits, or ambiguous network failures',async()=>{
  for(const status of [401,403,429]){let calls=0;await assert.rejects(()=>client(async()=>{calls++;return new Response('',{status});}).streamChat({messages}));assert.equal(calls,1);}
  let calls=0;await assert.rejects(()=>client(async()=>{calls++;throw new Error('network');}).streamChat({messages}),e=>e.code==='NETWORK_ERROR');assert.equal(calls,1);
 });
 it('does not replay a tool continuation or a failed partial stream',async()=>{
  let calls=0,tools=0;
  const ai=client(async()=>{
   calls++;
   if(calls>1)return new Response('',{status:503});
   return sseResponse([{type:'handoff',continuation:[{role:'assistant',content:null,tool_calls:[{id:'call_1',type:'function',function:{name:'run_virtual_cli',arguments:'{}'}}]}],calls:[{id:1,callId:'call_1',name:'run_virtual_cli',args:{}}]}]);
  });
  await assert.rejects(()=>ai.streamChat({messages,executeTool:async()=>{tools++;return {ok:true,content:'done'};}}),e=>e.code==='UPSTREAM_UNAVAILABLE');
  assert.equal(calls,2);assert.equal(tools,1);
  calls=0;
  await assert.rejects(()=>client(async()=>{calls++;return sseResponse([{type:'content',delta:'Partial'},{type:'error',code:'UPSTREAM_UNAVAILABLE'}]);}).streamChat({messages}));
  assert.equal(calls,1);
 });
 it('keeps retry waiting inside the original first-byte deadline',async()=>{
  let calls=0;
  const ai=createNishAiClient({apiUrl:'https://example.com/ai',apiToken:'test-placeholder',firstByteTimeoutMs:30,fetchImpl:async()=>{calls++;return new Response('',{status:503});}});
  await assert.rejects(()=>ai.streamChat({messages}),e=>e.code==='TIMEOUT');assert.equal(calls,1);
 });
 it('cancellation during retry delay prevents the second POST',async()=>{
  const controller=new AbortController();let calls=0;
  const ai=client(async()=>{calls++;setTimeout(()=>controller.abort(),20);return new Response('',{status:503});});
  await assert.rejects(()=>ai.streamChat({messages,signal:controller.signal}));assert.equal(calls,1);
 });
});
it('dispatches the pin_file handoff and returns its real application result',async()=>{
 let calls=0,executed;
 const client=createNishAiClient({apiUrl:'https://example.test/ai',apiToken:'fake-test-only',fetchImpl:async(url,init)=>{
  const body=JSON.parse(init.body);calls++;
  if(calls===1)return sseResponse([{type:'handoff',continuation:[{role:'assistant',content:'select file'}],calls:[{id:'pin',callId:'pin_one',name:'pin_file',args:{id:'a'.repeat(24)}}]}]);
  assert.equal(body.clientToolResults[0].name,'pin_file');assert.equal(body.clientToolResults[0].ok,true);
  return sseResponse([{type:'content',delta:'File available below.'},{type:'done'}]);
 }});
 await client.streamChat({messages:[{role:'user',content:'Show my report file'}],executeTool:async call=>{executed=call;return {ok:true,content:'Download button shown'};}});
 assert.equal(executed.name,'pin_file');assert.equal(calls,2);
});
it('ordinary chat does not receive document-generation instructions',async()=>{
 let payload;
 const ai=createNishAiClient({apiUrl:'https://example.test/ai',apiToken:'fake-test-only',fetchImpl:async(url,init)=>{payload=JSON.parse(init.body);return sseResponse([{type:'content',delta:'Yes, restricted public HTTPS GET tools are available when enabled.'},{type:'done'}]);}});
 await ai.streamChat({messages:[{role:'user',content:'Can u run curl cmds'}]});
 assert.deepEqual(payload.messages,[{role:'user',content:'Can u run curl cmds'}]);
});

it('normalizes arbitrary SSE error codes so remote errors cannot bypass retry policy or expose diagnostics',async()=>{
 for(const code of ['PROVIDER_FAILURE','INTERNAL_ERROR','CANCELLED','STORAGE_CONFLICT','',null]){
  const client=createNishAiClient({apiUrl:'https://example.test/api/',apiToken:'fake-token',fetchImpl:async()=>sseResponse([{type:'error',code,message:'private-provider-diagnostic'},{type:'done'}])});
  await assert.rejects(()=>client.streamChat({messages:[{role:'user',content:'current temperature in Delhi'}]}),error=>{
   assert.equal(error.code,'STREAM_ERROR');assert.doesNotMatch(error.userMessage,/private-provider|upstream/);return true;
  });
 }
});
it('parallel read handoffs keep per-call progress IDs and ordered tool results across a file barrier',async()=>{
 const {setTimeout:delay}=await import('node:timers/promises');let round=0,active=0,peak=0;const events=[],statuses=[];
 const calls=[...Array.from({length:3},(_,i)=>({callId:`read${i}`,name:'fetch_url_markdown',args:{url:`https://example.test/${i}`}})),{callId:'write',name:'create_text_file',args:{filename:'sources.md',content:'Sources'}}];
 const client=createNishAiClient({apiUrl:'https://example.test/api/',apiToken:'fixture',publicReader:async url=>{active++;peak=Math.max(peak,active);await delay((3-Number(url.at(-1)))*3);active--;events.push(url);return 'Evidence '+url;},fetchImpl:async(url,init)=>{
  if(++round===1)return sseResponse([{type:'handoff',calls,continuation:[{role:'assistant',content:'read sources then write'}]}]);
  const body=JSON.parse(init.body);assert.deepEqual(body.clientToolResults.map(r=>r.id),['read0','read1','read2','write']);assert.ok(body.clientToolResults.every(r=>r.ok));return sseResponse([{type:'done'}]);
 }});
 await client.streamChat({fileOutputRequested:true,messages:[{role:'user',content:'Compare these sources in a Markdown file'}],onToolStatus:status=>statuses.push(status),executeTool:async call=>{assert.equal(call.name,'create_text_file');assert.equal(active,0);assert.equal(events.length,3);return{ok:true,content:'artifact accepted'};}});
 assert.equal(peak,3);assert.equal(round,2);
 const final=statuses.at(-1).tools;assert.equal(final.length,4);assert.ok(final.every(tool=>tool.status==='completed'));
});
it('isolates thrown or malformed tool results and continues with successful evidence without replay',async()=>{
 for(const broken of [()=>{throw new Error('private credentials diagnostic');},()=>undefined,()=>({ok:true}),()=>({ok:true,content:'  '})]){
  let rounds=0;const executions=[];
  const client=createNishAiClient({apiUrl:'https://example.test/ai',apiToken:'fixture',fetchImpl:async(_url,init)=>{
   rounds++;if(rounds===1)return sseResponse([{type:'handoff',continuation:[{role:'assistant',content:'Tools requested'}],calls:[
    {callId:'failed',name:'search_web',args:{query:'trees'}},
    {callId:'good',name:'read_workspace_file',args:{path:'notes.txt'}},
   ]}]);
   const results=JSON.parse(init.body).clientToolResults;
   assert.equal(results.length,2);assert.equal(results[0].ok,false);assert.match(results[0].error,/unconfirmed/);assert.doesNotMatch(results[0].error,/credentials|diagnostic/);
   assert.equal(results[1].ok,true);assert.equal(results[1].content,'Saved notes evidence');
   return sseResponse([{type:'content',delta:'Search failed; the saved notes say trees have roots.'},{type:'done'}]);
  }});
  const result=await client.streamChat({messages:[{role:'user',content:'Search and read my notes'}],executeTool:async call=>{executions.push(call.name);return call.name==='search_web'?broken():{ok:true,content:'Saved notes evidence'};}});
  assert.match(result.content,/saved notes/);assert.equal(rounds,2);assert.deepEqual(executions,['search_web','read_workspace_file']);
  assert.equal(result.tools.find(t=>t.name==='search_web').status,'failed');
 }
});
it('does not automatically replay a throwing consequential tool and preserves cancellation',async()=>{
 for(const cancel of [false,true]){
  let rounds=0,executions=0;const controller=new AbortController();
  const client=createNishAiClient({apiUrl:'https://example.test/ai',apiToken:'fixture',fetchImpl:async(_url,init)=>{
   rounds++;if(rounds===1)return sseResponse([{type:'handoff',continuation:[{role:'assistant',content:'Requested action'}],calls:[{callId:'action',name:'run_virtual_cli',args:{}}]}]);
   assert.equal(JSON.parse(init.body).clientToolResults[0].ok,false);
   return sseResponse([{type:'content',delta:'The action could not be confirmed; check its state before retrying.'},{type:'done'}]);
  }});
  const run=()=>client.streamChat({messages:[{role:'user',content:'Perform an authorized action'}],signal:controller.signal,executeTool:async()=>{executions++;if(cancel)controller.abort();throw new Error('private');}});
  if(cancel){await assert.rejects(run);assert.equal(rounds,1);}else{assert.match((await run()).content,/could not be confirmed/);assert.equal(rounds,2);}
  assert.equal(executions,1);
 }
});
it('routes all supported client live-data tools through real handoff continuations',async()=>{
 const {LIVE_DATA_TOOLS}=await import('../src/liveData.js');let rounds=0;const executed=[];
 const client=createNishAiClient({apiUrl:'https://example.test/ai',apiToken:'fixture',fetchImpl:async(_url,init)=>{
  if(++rounds===1)return sseResponse([{type:'handoff',continuation:[{role:'assistant',content:'Live lookups'}],calls:LIVE_DATA_TOOLS.map((name,i)=>({callId:`live_${i}`,name,args:{place:'Delhi'}}))}]);
  const results=JSON.parse(init.body).clientToolResults;assert.equal(results.length,LIVE_DATA_TOOLS.length);assert.ok(results.every(r=>r.ok&&r.content==='Fetched evidence'));
  return sseResponse([{type:'content',delta:'According to the fetched evidence.'},{type:'done'}]);
 }});
 await client.streamChat({messages:[{role:'user',content:'Check live sources'}],executeTool:async call=>{executed.push(call.name);return {ok:true,content:'Fetched evidence'};}});
 assert.deepEqual(executed,LIVE_DATA_TOOLS);assert.equal(rounds,2);
});
it('cosmetic status/activity callback failures cannot turn a successful stream into reply errors',async()=>{
 for(const activity of [()=>{throw new Error('private progress error');},async()=>{throw new Error('private async error');}]){
  const client=createNishAiClient({apiUrl:'https://example.test/ai',apiToken:'fixture',fetchImpl:async()=>sseResponse([{type:'tool',id:'t',name:'search_web',state:'completed'},{type:'content',delta:'Actual answer'},{type:'done'}])});
  const result=await client.streamChat({messages:[{role:'user',content:'Check a public fact'}],onToolStatus:async()=>{throw new Error('private status error');},onActivity:activity});
  assert.equal(result.content,'Actual answer');assert.equal(result.tools[0].status,'completed');
 }
});
it('status callback cancellation is still honored rather than swallowed as a cosmetic error',async()=>{
 const controller=new AbortController();let executed=0;
 const client=createNishAiClient({apiUrl:'https://example.test/ai',apiToken:'fixture',fetchImpl:async()=>sseResponse([{type:'handoff',continuation:[{role:'assistant',content:'tools'}],calls:[{callId:'t',name:'search_web',args:{query:'trees'}}]}])});
 await assert.rejects(()=>client.streamChat({messages:[{role:'user',content:'Find trees'}],signal:controller.signal,onToolStatus:async()=>{controller.abort();throw new Error('status update cancelled');},executeTool:async()=>{executed++;return {ok:true,content:'not allowed after cancel'};}}));assert.equal(executed,0);
});
it('pin events cannot download or deliver files on an ordinary no-file turn',async()=>{
 let reads=0,selected=0,artifacts=0;
 const client=createNishAiClient({apiUrl:'https://api.example.test/chat',apiToken:'fixture',artifactReader:async()=>{reads++;throw new Error('must not download');},fetchImpl:async()=>sseResponse([{type:'pinned_files',files:[{id:'x',filename:'x.txt',mimeType:'text/plain',byteLength:1,downloadUrl:'/api/ai-artifacts/x'}]},{type:'content',delta:'Inline answer'},{type:'done'}])});
 const result=await client.streamChat({messages:[{role:'user',content:'Explain trees'}],onPinnedFiles:()=>selected++,onArtifact:()=>artifacts++});assert.equal(reads,0);assert.equal(selected,0);assert.equal(artifacts,0);assert.equal(result.content,'Inline answer');
});
it('current upstream pins match inline IDs, names, media types and exact UTF-8/base64 byte lengths',async()=>{
 for(const mode of ['unicode','base64','missing','id','filename','mediaType','byteLength','conflict','encoding','duplicate']){
  const artifact={id:'artifact_inline',filename:'notes.txt',mediaType:'text/plain',content:'नमस्ते sunset'};
  if(mode==='base64'){artifact.content=Buffer.from(artifact.content).toString('base64');artifact.encoding='base64';}
  const file={id:artifact.id,filename:artifact.filename,mediaType:artifact.mediaType,byteLength:Buffer.byteLength('नमस्ते sunset')};
  if(['id','filename','mediaType'].includes(mode))file[mode]='wrong';
  if(mode==='byteLength')file.byteLength++;
  if(mode==='encoding')artifact.encoding='utf-16';
  const events=mode==='missing'?[]:[{type:'artifact',artifact}];
  if(mode==='conflict')events.push({type:'artifact',artifact:{...artifact,content:'different'}});
  events.push({type:'pinned_files',files:mode==='duplicate'?[file,file]:[file]},{type:'done'});
  const delivered=[];let errors=0,selections=0;
  const client=createNishAiClient({apiUrl:'https://api.example.test/chat',apiToken:'fixture',artifactReader:async()=>assert.fail('Must not download missing inline content'),fetchImpl:async()=>sseResponse(events)});
  await client.streamChat({messages:[{role:'user',content:'Create a txt file'}],fileOutputRequested:true,onPinnedFiles:()=>{selections++;},onArtifact:(a,meta)=>{if(meta?.pinned)delivered.push(a);},onArtifactDeliveryError:()=>{errors++;}});
  const valid=['unicode','base64','duplicate'].includes(mode);assert.equal(delivered.length,valid?1:0,mode);assert.equal(selections,1);assert.equal(errors>0,!valid,mode);
 }
});
it('split protocol tool markup never reaches content callbacks and following visible prose survives',async()=>{
 for(const block of ['<tool_call>{"name":"create_svg_image","arguments":{"private":"hidden"}}</tool_call>','<function_calls><invoke name="create_svg_image">hidden</invoke></function_calls>','<｜DSML｜function_calls><｜DSML｜invoke name="create_svg_image">hidden</｜DSML｜invoke></｜DSML｜function_calls>']){
  const outputs=[];const client=createNishAiClient({apiUrl:'https://example.test/api',apiToken:'fixture',fetchImpl:async()=>sseResponse([...('Ready. '+block+' Finished. उदय').split('').map(delta=>({type:'content',delta})),{type:'done'}])});
  const result=await client.streamChat({messages:[{role:'user',content:'hello'}],onContent:value=>outputs.push(value)});
  for(const value of outputs)assert.doesNotMatch(value,/hidden|create_svg|arguments|invoke|DSML|tool_call/);
  assert.equal(result.content,'Ready.  Finished. उदय');
 }
});
it('unclosed tool blocks remain hidden at end of stream',async()=>{
 const client=createNishAiClient({apiUrl:'https://example.test/api',apiToken:'fixture',fetchImpl:async()=>sseResponse([{type:'content',delta:'Hello <tool_call>{"name":"private tool"}'},{type:'done'}])});
 const result=await client.streamChat({messages:[{role:'user',content:'hello'}]});assert.equal(result.content,'Hello');
});
it('streamed JSON tool envelopes are private, ordinary JSON and Unicode survive',async()=>{
 for(const block of ['{"name":"run_virtual_cli","arguments":{"command":"hidden"}}','{"tool_calls":[{"function":{"name":"private","arguments":"hidden"}}]}']){
  const outputs=[];const client=createNishAiClient({apiUrl:'https://example.test/api',apiToken:'fixture',fetchImpl:async()=>sseResponse([...('Hello '+block+' {"city":"दिल्ली"}').split('').map(delta=>({type:'content',delta})),{type:'done'}])});
  const result=await client.streamChat({messages:[{role:'user',content:'hello'}],onContent:value=>outputs.push(value)});
  for(const value of outputs)assert.doesNotMatch(value,/hidden|arguments|run_virtual_cli|tool_calls|private/);
  assert.equal(result.content,'Hello  {"city":"दिल्ली"}');
 }
});
it('two and three delta boundaries hide partial opening tags, args, and closing tags in every preview',async()=>{
 const protocol='<tool_call>{"name":"run_virtual_cli","arguments":{"hidden":"secret"}}</tool_call>';
 for(const cuts of [[5],[3,protocol.length-4]]){
  let offset=0;const deltas=[];for(const cut of [...cuts,protocol.length]){deltas.push(protocol.slice(offset,cut));offset=cut;}
  const previews=[];const ai=createNishAiClient({apiUrl:'https://example.test/api',apiToken:'fixture',fetchImpl:async()=>sseResponse([{type:'content',delta:'Hello '},...deltas.map(delta=>({type:'content',delta})),{type:'content',delta:'world'},{type:'done'}])});
  const result=await ai.streamChat({messages:[{role:'user',content:'hello'}],onContent:text=>previews.push(text)});
  for(const text of previews)assert.doesNotMatch(text,/[<>]|tool_|arguments|hidden|secret|run_virtual_cli/);assert.equal(result.content,'Hello world');
 }
});
