import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {createNishAiClient} from '../src/nishAiClient.js';
import {downloadPinnedFile} from '../src/pinnedDownloads.js';
import {createBotHandler} from '../src/bot.js';
import {createTelegramClient} from '../src/telegramClient.js';
import {createUserRateLimiter,createConcurrencyLimiter} from '../src/rateLimiter.js';
const svg='<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200" fill="white"/><text x="10" y="90" font-family="Noto Sans" font-size="36">Sunset</text></svg>';
const files=[{id:'sunset',filename:'sunset.svg',mimeType:'image/svg+xml',byteLength:Buffer.byteLength(svg),downloadUrl:'/api/ai-artifacts/sunset?signature=fixture-private'},{id:'notes',filename:'notes.txt',mimeType:'text/plain',byteLength:5,downloadUrl:'/api/ai-artifacts/notes'}];
test('full proposed pin pipeline: SSE -> guarded binary download -> font-backed PNG -> real Telegram multipart',async()=>{
 for(const failure of [false,true]){
  const receipts=[],uploads=[],downloads=[];
  const telegram=createTelegramClient({botToken:'fixture-telegram',fetchImpl:async(url,options)=>{
   if(url.endsWith('/sendPhoto')||url.endsWith('/sendDocument')){
    const field=url.endsWith('/sendPhoto')?'photo':'document',file=options.body.get(field);const buffer=Buffer.from(await file.arrayBuffer());uploads.push({field,name:file.name,type:file.type,buffer});
   }else{const body=JSON.parse(options.body);receipts.push(String(body.text||''));}
   return new Response(JSON.stringify({ok:true,result:{message_id:1}}),{status:200});
  }});
  const client=createNishAiClient({apiUrl:'https://api.example.test/chat',apiToken:'fixture-api',artifactReader:(file,options)=>downloadPinnedFile(file,{...options,resolve:async()=>[{address:'8.8.8.8',family:4}],transport:(url,init,callback)=>{
   downloads.push(url.pathname);assert.equal(init.headers.Authorization,'Bearer fixture-api');assert.equal(url.origin,'https://api.example.test');
   const request=new EventEmitter();request.destroy=()=>{};request.end=()=>{const response=new PassThrough();response.statusCode=failure?403:200;response.headers={'content-type':file.mimeType};callback(response);if(!failure)response.end(file.id==='sunset'?svg:'hello');};return request;
  }}),fetchImpl:async()=>new Response([{type:'artifact',artifact:{filename:'unselected.txt',content:'not selected'}},{type:'pinned_files',files},{type:'content',delta:'Wrong prose: attached sunset.svg and private signed URLs'},{type:'done'}].map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}})});
  const bot=createBotHandler({config:{streamEditIntervalMs:400},telegram,aiClient:client,rateLimiter:createUserRateLimiter(),concurrencyLimiter:createConcurrencyLimiter()});
  try{
   await bot.handleUpdate({message:{message_id:1,chat:{id:1,type:'private'},from:{id:1},text:'Create an image file and a text file about sunset'}});
   assert.equal(downloads.length,2);assert.ok(receipts.every(text=>!text.includes('fixture-private')&&!text.includes('fixture-api')));
   if(failure){assert.equal(uploads.length,0);assert.match(receipts.join('\n'),/No selected file delivery is confirmed/);}
   else{
    assert.equal(uploads.length,2);assert.deepEqual(uploads.map(({field,name,type})=>({field,name,type})),[{field:'photo',name:'sunset.png',type:'image/png'},{field:'document',name:'notes.txt',type:'text/plain'}]);
    assert.equal(uploads[1].buffer.toString(),'hello');assert.equal(uploads[0].buffer.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    const {default:sharp}=await import('sharp');const pixels=await sharp(uploads[0].buffer).removeAlpha().raw().toBuffer();assert.ok(pixels.filter(v=>v<128).length>500);assert.match(receipts.join('\n'),/Attached: sunset.png, notes.txt/);assert.doesNotMatch(receipts.at(-1),/sunset.svg|Wrong prose/);
   }
  }finally{bot.close();for(const upload of uploads)upload.buffer.fill(0);}
 }
});
test('exact Broo give an sunset image request generates a photo and no tool fragments leak in a multi-chunk stream',async()=>{
 const id='12345678-1234-4123-8123-123456789abc',uploads=[],receipts=[];
 const telegram=createTelegramClient({botToken:'fixture',fetchImpl:async(url,options)=>{
  if(url.endsWith('/sendPhoto')){const file=options.body.get('photo');uploads.push({name:file.name,type:file.type,bytes:Buffer.from(await file.arrayBuffer())});}
  else if(url.endsWith('/sendDocument'))assert.fail('No raw SVG duplicate');
  else receipts.push(String(JSON.parse(options.body).text||''));
  return new Response(JSON.stringify({ok:true,result:{message_id:1}}));
 }});
 const client=createNishAiClient({apiUrl:'https://api.example.test/chat',apiToken:'fixture',artifactReader:async()=>assert.fail('Inline pins must not invoke network download'),fetchImpl:async(_url,init)=>{assert.match(JSON.parse(init.body).messages.at(-1).content,/Generated-file requirements/);const events=[
  {type:'content',delta:'Preparing <tool_'},{type:'content',delta:'call>{"name":"create_svg_image","arguments":{"private_marker":"never show"}}'},{type:'content',delta:'</tool_call> your illustration.'},
  {type:'artifact',artifact:{id:'unselected',filename:'unselected.txt',mediaType:'text/plain',content:'not selected'}},
  {type:'artifact',artifact:{id,filename:'sunset.svg',mediaType:'image/svg+xml',content:svg}},
  {type:'pinned_files',files:[{id,filename:'sunset.svg',mediaType:'image/svg+xml',byteLength:Buffer.byteLength(svg)}]},
  {type:'content',delta:'Here is sunset.svg'}, {type:'done'}
 ];const wire=events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join('');const encoder=new TextEncoder();const cuts=[wire.slice(0,83),wire.slice(83,201),wire.slice(201)];return new Response(new ReadableStream({pull(controller){if(cuts.length)controller.enqueue(encoder.encode(cuts.shift()));else controller.close();}}),{headers:{'content-type':'text/event-stream'}});}});
 const bot=createBotHandler({config:{streamEditIntervalMs:400},telegram,aiClient:client,rateLimiter:createUserRateLimiter(),concurrencyLimiter:createConcurrencyLimiter()});
 try{
  await bot.handleUpdate({message:{message_id:1,chat:{id:1,type:'private'},from:{id:1},text:'Broo give an sunset image'}});
  assert.doesNotMatch(receipts.join('\n'),/tool_call|create_svg_image|private_marker|never show|arguments/);assert.equal(uploads.length,1);assert.equal(uploads[0].name,'sunset.png');assert.equal(uploads[0].type,'image/png');assert.equal(uploads[0].bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');assert.match(receipts.at(-1),/Attached: sunset.png/);assert.doesNotMatch(receipts.at(-1),/sunset.svg|No selected/);
 }finally{bot.close();}
});
