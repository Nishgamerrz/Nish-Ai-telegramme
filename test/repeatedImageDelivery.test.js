import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {createNishAiClient} from '../src/nishAiClient.js';
import {createBotHandler} from '../src/bot.js';
import {createTelegramClient} from '../src/telegramClient.js';
import {createUserRateLimiter,createConcurrencyLimiter} from '../src/rateLimiter.js';
// Default uses scaled stage timing; an explicit run at scale 1 exercises ~76s/turn.
const scale=Number(process.env.NISH_TEST_IMAGE_LATENCY_SCALE||0.001);
if(!Number.isFinite(scale)||scale<=0||scale>1)throw new Error('Test latency scale must be greater than zero and at most one');
const sleep=ms=>delay(Math.max(1,Math.round(ms*scale)));
const svg='<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#eb9861"/><circle cx="400" cy="300" r="70" fill="#ffe0a1"/><path d="M0 390H800V600H0Z" fill="#36596a"/></svg>';
function fixture({failure=false}={}){
 const visible=[],photos=[],warnings=[];let calls=0,turn=0,fileGuidance=[];
 const telegram=createTelegramClient({botToken:'fixture',fetchImpl:async(url,init)=>{
  if(url.endsWith('/sendPhoto')){await sleep(3000);const file=init.body.get('photo');photos.push({name:file.name,type:file.type,bytes:Buffer.from(await file.arrayBuffer())});}
  else if(url.endsWith('/sendDocument'))assert.fail('No raw SVG upload');
  else visible.push(String(JSON.parse(init.body).text||''));
  return new Response(JSON.stringify({ok:true,result:{message_id:visible.length+1}}));
 }});
 const client=createNishAiClient({apiUrl:'https://api.example.test/chat',apiToken:'fixture',fetchImpl:async(_url,init)=>{
  calls++;const number=++turn,payload=JSON.parse(init.body),id=`artifact_turn_${number}`;
  fileGuidance.push(payload.messages.at(-1).content.includes('Generated-file requirements'));
  await sleep(1000);
  const plan=[
   [25000,[{type:'tool',name:'create_svg_image',state:'running',id}]],
   [25000,[{type:'content',delta:'Preparing <tool_'},{type:'content',delta:'call>{"name":"create_svg_image","arguments":{"private":"never expose"}}</tool_call>'},{type:'artifact',artifact:{id,filename:'sunset.svg',mediaType:'image/svg+xml',content:svg}}]],
   [20000,failure===true?[{type:'error',message:'private provider detail',code:'UNTRUSTED'}]:[{type:'pinned_files',files:[{id,filename:'sunset.svg',mediaType:'image/svg+xml',byteLength:Buffer.byteLength(svg)}]}]],
   [2000,failure==='afterPin'?[{type:'error',message:'private narration failure'}]:[{type:'done'}]],
  ];
  if(failure===true)plan[1][1]=[{type:'content',delta:'Preparing illustration'}]; // explicit error before any file
  let cancelled=false;
  return new Response(new ReadableStream({async pull(controller){
   if(cancelled)return;
   const stage=plan.shift();if(!stage){controller.close();return;}
   await sleep(stage[0]);if(cancelled)return;
   const bytes=new TextEncoder().encode(stage[1].map(event=>'data: '+JSON.stringify(event)+'\n\n').join(''));
   // Split the actual SSE wire (including inline SVG JSON) at arbitrary boundaries.
   for(const part of [bytes.subarray(0,17),bytes.subarray(17,53),bytes.subarray(53)])if(part.length)controller.enqueue(part);
  },cancel(){cancelled=true;}}),{headers:{'content-type':'text/event-stream'}});
 }});
 const bot=createBotHandler({config:{streamEditIntervalMs:400},telegram,aiClient:client,rateLimiter:createUserRateLimiter(),concurrencyLimiter:createConcurrencyLimiter(),logger:{warn:(message,meta)=>warnings.push({message,meta})}});
 return {bot,visible,photos,fileGuidance,warnings,get calls(){return calls;},async request(text,index){await bot.handleUpdate({message:{message_id:index,chat:{id:11,type:'private'},from:{id:11},text}});}};
}
test('same-chat consecutive image requests traverse staged ~76s generation/pin/render/upload without leaking or stuck busy state',async()=>{
 const f=fixture();
 try{
  for(const [i,text] of ['Broo give an sunset image','Broo give an sunset image','Give an sunset iamge'].entries()){
   await f.request(text,i+1);assert.equal(f.calls,i+1);assert.equal(f.fileGuidance[i],true,text);assert.equal(f.photos.length,i+1,text);
   assert.equal(f.photos[i].name,'sunset.png');assert.equal(f.photos[i].type,'image/png');assert.equal(f.photos[i].bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');assert.match(f.visible.at(-1),/Attached: sunset.png/);
  }
  assert.doesNotMatch(f.visible.join('\n'),/tool_call|arguments|never expose|temporarily unavailable|could not finish|still active|No selected/);
  assert.equal(f.warnings.length,0);
 }finally{f.bot.close();}
});
test('explicit remote SSE errors before artifacts reproduce current message on repeated requests, without replay or a stuck chat',async()=>{
 const f=fixture({failure:true});
 try{
  for(let i=1;i<=2;i++){
   await f.request('Broo give an sunset image',i);assert.equal(f.calls,i);assert.equal(f.photos.length,0);
   assert.equal(f.visible.at(-1),'The reply service could not finish this response. Please retry shortly.');
   assert.deepEqual(f.warnings.at(-1).meta,{status:0,code:'STREAM_ERROR'});
  }
  assert.doesNotMatch(f.visible.join('\n'),/private provider detail|UNTRUSTED|temporarily unavailable|still active/);
 }finally{f.bot.close();}
});

test('repeated errors after verified pins still deliver actual bytes; error specificity never converts completed selection into a hard failure',async()=>{
 const f=fixture({failure:'afterPin'});
 try{
  for(let i=1;i<=2;i++){
   await f.request('Broo give an sunset image',i);assert.equal(f.calls,i);assert.equal(f.photos.length,i);assert.match(f.visible.at(-1),/Attached: sunset.png/);
  }
  assert.doesNotMatch(f.visible.join('\n'),/could not finish|private narration failure|temporarily unavailable/);
 }finally{f.bot.close();}
});
