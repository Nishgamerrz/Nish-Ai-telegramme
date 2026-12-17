import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {withStreamRecovery,safeRecoveryRequest} from '../src/bot.js';
import {createNishAiClient,NishAiError} from '../src/nishAiClient.js';
test('simple chat automatically reconnects once after silence, without cancelling the whole turn',async()=>{
 let calls=0,retries=0;
 const result=await withStreamRecovery(async signal=>{calls++;if(calls===1)return new Promise(()=>{});assert.equal(signal.aborted,false);return {content:'I can help with questions and documents.'};},{idleMs:20,totalMs:2000,retrySafe:true,onRetry:()=>{retries++;}});
 assert.equal(calls,2);assert.equal(retries,1);assert.match(result.content,/I can help/);
 assert.equal(safeRecoveryRequest('What can u do'),true);assert.equal(safeRecoveryRequest('create a PDF'),false);assert.equal(safeRecoveryRequest('send money'),false);
});
test('real stream activity, not cosmetic thinking pulses, keeps the bot watchdog alive',async()=>{
 let calls=0;
 const result=await withStreamRecovery(async(signal,activity)=>{calls++;for(let i=0;i<3;i++){await delay(60);activity();}return 'done';},{idleMs:150,totalMs:2000,retrySafe:true});
 assert.equal(result,'done');assert.equal(calls,1);
});
test('partial replies/tools/artifacts forbid replay; cancellation and repeated silence stay bounded',async()=>{
 for(const retrySafe of [false,true]){
  let calls=0;
  await assert.rejects(()=>withStreamRecovery(async(signal,activity,markOutput)=>{calls++;markOutput();return new Promise(()=>{});},{idleMs:15,totalMs:2000,retrySafe}),e=>e.code==='TIMEOUT');assert.equal(calls,1);
 }
 let calls=0;await assert.rejects(()=>withStreamRecovery(async()=>{calls++;return new Promise(()=>{});},{idleMs:15,totalMs:2000,retrySafe:true}),e=>e.code==='TIMEOUT'&&e.message.includes('after reconnecting'));assert.equal(calls,2);
 const c=new AbortController();calls=0;
 const pending=withStreamRecovery(async()=>{calls++;c.abort();return new Promise(()=>{});},{signal:c.signal,idleMs:100,totalMs:2000,retrySafe:true});
 await assert.rejects(()=>pending);assert.equal(calls,1);
});
test('SSE heartbeats signal transport activity without exposing private reasoning payloads',async()=>{
 let count=0;const received=[];
 const ai=createNishAiClient({apiUrl:'https://example.test/ai',apiToken:'fake-test-only',fetchImpl:async()=>new Response('data: {"type":"reasoning","delta":"private words"}\n\ndata: {"type":"heartbeat"}\n\ndata: {"type":"content","delta":"Hello"}\n\ndata: {"type":"done"}\n\n',{headers:{'content-type':'text/event-stream'}})});
 const result=await ai.streamChat({messages:[{role:'user',content:'Hi'}],onActivity:(...args)=>{assert.equal(args.length,0);count++;},onContent:text=>received.push(text)});
 assert.equal(result.content,'Hello');assert.ok(count>0);assert.ok(received.every(s=>!s.includes('private words')));
});

test('read-only current weather may retry a transient network failure once, never after tool evidence',async()=>{
 assert.equal(safeRecoveryRequest('Can u tell current temp of dehli'),true);
 assert.equal(safeRecoveryRequest('remember current temperature'),false);
 let calls=0;
 const answer=await withStreamRecovery(async()=>{if(++calls===1)throw new NishAiError('private upstream text',{code:'NETWORK_ERROR'});return 'verified response';},{retrySafe:true});
 assert.equal(answer,'verified response');assert.equal(calls,2);
 calls=0;
 await assert.rejects(()=>withStreamRecovery(async(s,a,mark)=>{calls++;mark();throw new NishAiError('failed',{code:'NETWORK_ERROR'});},{retrySafe:true}));assert.equal(calls,1);
});

test('comment-only live heartbeats keep an idle stream alive without becoming output',async()=>{
 let attempts=0,visible='';
 const ai=createNishAiClient({apiUrl:'https://example.test/api/',apiToken:'fixture',idleTimeoutMs:1000,fetchImpl:async()=>new Response(new ReadableStream({async start(controller){
  for(let i=0;i<4;i++){await delay(30);controller.enqueue(new TextEncoder().encode(': heartbeat\n\n'));}
  controller.enqueue(new TextEncoder().encode('data: {"type":"content","delta":"Alive"}\n\ndata: {"type":"done"}\n\n'));controller.close();
 }}),{headers:{'content-type':'text/event-stream'}})});
 const result=await withStreamRecovery(async(signal,activity,mark)=>{attempts++;return ai.streamChat({messages:[{role:'user',content:'Hi'}],signal,onActivity:activity,onContent:text=>{mark();visible=text;}});},{idleMs:100,totalMs:2000,retrySafe:true});
 assert.equal(result.content,'Alive');assert.equal(visible,'Alive');assert.equal(attempts,1);
});

test('Telegram turn and stream share configured bounded total timeout, never a hidden 90-second cap',async()=>{
 const {replyTimeoutMs}=await import('../src/bot.js');
 assert.equal(replyTimeoutMs({}),180000);
 assert.equal(replyTimeoutMs({requestTotalTimeoutMs:240000}),240000);
 assert.equal(replyTimeoutMs({requestTotalTimeoutMs:900000}),300000);
 assert.equal(replyTimeoutMs({requestTotalTimeoutMs:0}),180000);
 assert.equal(replyTimeoutMs({requestTotalTimeoutMs:15}),15);
});
