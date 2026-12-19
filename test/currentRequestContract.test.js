import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createBotHandler} from '../src/bot.js';
import {createNishAiClient} from '../src/nishAiClient.js';
import {createTelegramClient} from '../src/telegramClient.js';
import {createUserRateLimiter,createConcurrencyLimiter} from '../src/rateLimiter.js';
// Mirrors validateCurrentUserIntent's relevant non-resume contract, inspected
// read-only at Robloxstudio 07e05c8ca53fda7a36f80ef5fafc1d2262235108.
function apiCurrentRequest(payload){
 const latest=payload.messages.filter(message=>message.role==='user').at(-1).content.trim();
 if(payload.currentUserRequest===undefined)return latest.split(/\n{2,}/).map(x=>x.trim()).filter(Boolean).at(-1);
 const request=payload.currentUserRequest.trim();
 assert.ok(request.length>0&&request.length<=8000);
 assert.ok(latest===request||latest.endsWith('\n\n'+request),'API requires exact latest-message suffix');return request;
}
test('API current intent remains the actual request across repeated text/image turns, not application file rules',async()=>{
 const receipts=[],files=[],observed=[];
 let expected='',turn=0;
 const telegram=createTelegramClient({botToken:'fixture',fetchImpl:async(url,init)=>{
  if(/\/(?:sendDocument|sendPhoto)$/.test(url)){const file=init.body.get(url.endsWith('/sendPhoto')?'photo':'document');files.push({name:file.name,bytes:Buffer.from(await file.arrayBuffer())});}
  else receipts.push(String(JSON.parse(init.body).text||''));
  return new Response(JSON.stringify({ok:true,result:{message_id:1}}));
 }});
 const client=createNishAiClient({apiUrl:'https://example.test/chat',apiToken:'fixture',fetchImpl:async(_url,init)=>{
  const payload=JSON.parse(init.body),intent=apiCurrentRequest(payload);observed.push(intent);const id=`file_${++turn}`;
  // Reproduce text-without-artifact when server sees the policy as current intent.
  if(intent!==expected)return new Response('data: {"type":"content","delta":"Please specify what file to create."}\n\ndata: {"type":"done"}\n\n',{headers:{'content-type':'text/event-stream'}});
  const isText=intent.includes('txt'),artifact=isText?{id,filename:'he.txt',mediaType:'text/plain',content:'he'}:{id,filename:'scene.svg',mediaType:'image/svg+xml',content:'<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="#ee9966"/><circle cx="100" cy="100" r="40" fill="#ffeeaa"/></svg>'};
  return new Response([{type:'artifact',artifact},{type:'pinned_files',files:[{id,filename:artifact.filename,mediaType:artifact.mediaType,byteLength:Buffer.byteLength(artifact.content)}]},{type:'done'}].map(event=>'data: '+JSON.stringify(event)+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}});
 }});
 const bot=createBotHandler({config:{streamEditIntervalMs:400},telegram,aiClient:client,rateLimiter:createUserRateLimiter(),concurrencyLimiter:createConcurrencyLimiter()});
 try{
  for(const request of ['Can you create an txt fiel written he','Give an image of an settings gear icon','Broo give an sunset image','Create a one page PDF about a sunset','Can you create an txt fiel written he']){
   expected=request;const count=files.length;await bot.handleUpdate({message:{message_id:turn+1,from:{id:1},chat:{id:1,type:'private'},text:request}});
   assert.equal(observed.at(-1),request);assert.equal(files.length,count+1);assert.match(receipts.at(-1),/Attached:/);
   if(request.includes('txt')){assert.equal(files.at(-1).name,'he.txt');assert.equal(files.at(-1).bytes.toString(),'he');}
   else if(request.includes('PDF')){assert.equal(files.at(-1).name,'scene.pdf');assert.equal(files.at(-1).bytes.subarray(0,5).toString(),'%PDF-');}
   else assert.equal(files.at(-1).bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  }
 }finally{bot.close();}
});

test('clean current-turn field and matching suffix survive multiline input, full-size requests and continuation rounds',async()=>{
 for(const request of ['Create a text file with these lines:\n\nhello\nworld','Create a spreadsheet file of temperatures','x'.repeat(8000),'Explain SVG without creating any files']){
  const payloads=[];
  const ai=createNishAiClient({apiUrl:'https://example.test/api',apiToken:'fixture',fetchImpl:async(_url,init)=>{
   const payload=JSON.parse(init.body);payloads.push(payload);assert.equal(apiCurrentRequest(payload),request);assert.ok(payload.messages.at(-1).content.length<=8000);
   const event=payloads.length===1?{type:'handoff',continuation:[{role:'assistant',content:'Read requested context'}],calls:[{callId:'read',name:'read_workspace_file',args:{path:'a.txt'}}]}:{type:'done'};
   return new Response('data: '+JSON.stringify(event)+'\n\n',{headers:{'content-type':'text/event-stream'}});
  }});
  await ai.streamChat({currentUserRequest:request,fileOutputRequested:!request.startsWith('Explain'),messages:[{role:'user',content:'old context '.repeat(2000)+'\n\n'+request}],executeTool:async()=>({ok:true,content:'hello'})});
  assert.equal(payloads.length,2);assert.equal(payloads[0].currentUserRequest,payloads[1].currentUserRequest);
 }
});
test('invalid explicit current request fails locally without making a provider call',async()=>{
 let calls=0;const ai=createNishAiClient({apiUrl:'https://example.test/api',apiToken:'fixture',fetchImpl:async()=>{calls++;throw new Error('must not reach');}});
 for(const currentUserRequest of ['',{},'x'.repeat(8001)])await assert.rejects(()=>ai.streamChat({currentUserRequest,messages:[{role:'user',content:'hello'}]}),error=>error.code==='PAYLOAD_TOO_LARGE');assert.equal(calls,0);
});
