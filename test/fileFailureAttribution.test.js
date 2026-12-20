import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createNishAiClient} from '../src/nishAiClient.js';
import {createBotHandler} from '../src/bot.js';
import {createTelegramClient} from '../src/telegramClient.js';
import {createUserRateLimiter,createConcurrencyLimiter} from '../src/rateLimiter.js';
const simple='<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200" viewBox="0 0 300 200"><rect width="300" height="200" fill="white"/><circle cx="150" cy="100" r="60" fill="#334455"/></svg>';
const scene='<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200" viewBox="0 0 300 200"><rect width="300" height="200" fill="#dd8855"/><circle cx="150" cy="100" r="45" fill="#ffdd88"/>'+Array.from({length:12},(_,i)=>`<path d="M${i*25} 140h25v60h-25Z" fill="${i%2?'#224455':'#335566'}"/>`).join('')+'</svg>';
function fixture(){
 const responses=[],uploads=[],requests=[],evidence=[],warnings=[];let current,sequence=0,mode='artifact';
 const telegram=createTelegramClient({botToken:'fixture',fetchImpl:async(url,init)=>{
  if(/\/(?:sendPhoto|sendDocument)$/.test(url)){
   const field=url.endsWith('/sendPhoto')?'photo':'document',file=init.body.get(field);
   uploads.push({turn:sequence,field,name:file.name,bytes:Buffer.from(await file.arrayBuffer())});
  }else responses.push({turn:sequence,text:String(JSON.parse(init.body).text||'')});
  return new Response(JSON.stringify({ok:true,result:{message_id:1}}));
 }});
 const client=createNishAiClient({apiUrl:'https://example.test/api',apiToken:'fixture',fetchImpl:async(_url,init)=>{
  const payload=JSON.parse(init.body);requests.push(payload);
  assert.equal(payload.currentUserRequest,current);
  assert.ok(payload.messages.at(-1).content.endsWith('\n\n'+current));
  const id=`file_${sequence}`,text=/\btxt\b/i.test(current),content=text?'he':/sunset/.test(current)?scene:simple;
  const artifact={id,filename:text?'he.txt':'drawing.svg',mediaType:text?'text/plain':'image/svg+xml',content};
  const tool={type:'tool',id:`tool_${sequence}`,name:text?'create_text_file':'create_svg_image',state:'complete'};
  let events;
  if(mode==='textOnly')events=[{type:'content',delta:'I can prepare the requested file.'},{type:'done'}];
  else if(mode==='errorBeforeTool')events=[{type:'error',message:'private diagnostic not to display',code:'MODEL_FAILURE'}];
  else if(mode==='errorAfterTool')events=[tool,{type:'tool_result',result:{ok:true,private:'not an artifact'}},{type:'error',message:'private synthesis diagnostic',code:'PROVIDER_FAILURE'}];
  else{
   events=[tool,{type:'artifact',artifact},{type:'pinned_files',files:[{id,filename:artifact.filename,mediaType:artifact.mediaType,byteLength:mode==='badLength'?Buffer.byteLength(content)+1:Buffer.byteLength(content)}]}];
   events.push(mode==='errorAfterPin'?{type:'error',message:'private narration error'}:{type:'done'});
  }
  // Independent network chunks split SSE framing and content; no synthetic
  // executeTool fallback or rewriting of a text-only response into an attachment.
  const wire=new TextEncoder().encode(events.map(event=>'data: '+JSON.stringify(event)+'\n\n').join(''));
  let at=0;
  return new Response(new ReadableStream({pull(controller){if(at>=wire.length){controller.close();return;}controller.enqueue(wire.subarray(at,at+37));at+=37;}}),{headers:{'content-type':'text/event-stream'}});
 }});
 const aiClient={streamChat:async args=>{
  const record={turn:sequence,fileOutputRequested:args.fileOutputRequested,artifacts:0,selected:0,pinEvents:0,pinErrors:0,toolEvents:0};evidence.push(record);
  return client.streamChat({...args,
   onArtifact:(file,meta)=>{record.artifacts++;if(meta?.pinned)record.selected++;return args.onArtifact(file,meta);},
   onPinnedFiles:()=>{record.pinEvents++;return args.onPinnedFiles();},
   onArtifactDeliveryError:()=>{record.pinErrors++;return args.onArtifactDeliveryError();},
   onToolStatus:event=>{record.toolEvents++;return args.onToolStatus(event);},
  });
 }};
 const bot=createBotHandler({config:{streamEditIntervalMs:400},telegram,aiClient,rateLimiter:createUserRateLimiter({maxPerMinute:60}),concurrencyLimiter:createConcurrencyLimiter(),logger:{warn:(message,meta)=>warnings.push({message,meta})}});
 return {bot,requests,uploads,evidence,warnings,responses,async run(text,nextMode='artifact'){
  current=text;mode=nextMode;sequence++;await bot.handleUpdate({message:{message_id:sequence,from:{id:1},chat:{id:1,type:'private'},text}});return {last:responses.at(-1).text,evidence:evidence.at(-1),turn:sequence};
 }};
}
test('current client accepts two-byte pinned TXT plus circle, gear and more complex scene in the same chat',async()=>{
 const f=fixture();
 try{
  for(const request of ['Create an svg image round circle','Give an image of an settings gear icon','Can you create an txt fiel written he','Can u write an txt file written he','write he in a txt file','give an sunset image','create an gear icon']){
   const result=await f.run(request);assert.equal(result.evidence.fileOutputRequested,true,request);assert.equal(result.evidence.pinEvents,1);assert.equal(result.evidence.selected,1);assert.equal(result.evidence.pinErrors,0);
   const upload=f.uploads.at(-1);assert.equal(upload.turn,result.turn,request);assert.match(result.last,/File delivery completed|Attached:/);
   if(request.includes('txt')){assert.equal(upload.field,'document');assert.equal(upload.name,'he.txt');assert.equal(upload.bytes.toString(),'he');}
   else{assert.equal(upload.field,'photo');assert.equal(upload.name,'drawing.png');assert.equal(upload.bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');}
  }
  assert.equal(f.requests.length,7);assert.equal(f.uploads.length,7);assert.equal(f.warnings.length,0);
 }finally{f.bot.close();}
});
test('text-only done, error before tools, error after tool result and pin rejection are distinct flows, not inferred causes',async()=>{
 const f=fixture();
 try{
  const textOnly=await f.run('Can u write an txt file written he','textOnly');
  assert.match(textOnly.last,/No requested file was delivered.*returned text without a supported file artifact/s);
  assert.equal(textOnly.evidence.artifacts,0);assert.equal(textOnly.evidence.toolEvents,0);assert.equal(textOnly.evidence.pinEvents,0);assert.equal(f.warnings.length,0);
  for(const mode of ['errorBeforeTool','errorAfterTool']){
   const result=await f.run('create an gear icon',mode);
   assert.equal(result.last,'The reply service could not finish this response. Please retry shortly.');
   assert.equal(result.evidence.artifacts,0);assert.equal(result.evidence.toolEvents>0,mode==='errorAfterTool');assert.equal(f.warnings.at(-1).meta.code,'STREAM_ERROR');
  }
  const invalid=await f.run('Can u write an txt file written he','badLength');
  assert.match(invalid.last,/No selected file delivery is confirmed/);assert.equal(invalid.evidence.artifacts,1);assert.equal(invalid.evidence.pinEvents,1);assert.equal(invalid.evidence.selected,0);assert.equal(invalid.evidence.pinErrors,1);
  assert.equal(f.uploads.length,0);assert.equal(f.requests.length,4);
  assert.doesNotMatch(f.responses.map(x=>x.text).join('\n'),/private diagnostic|private synthesis|MODEL_FAILURE|PROVIDER_FAILURE/);
 }finally{f.bot.close();}
});
test('circle success then scene/tool-result failure does not poison the next icon or TXT request; post-pin synthesis error preserves bytes',async()=>{
 const f=fixture();
 try{
  await f.run('Create an svg image round circle');assert.equal(f.uploads.length,1);
  const failed=await f.run('give an sunset image','errorAfterTool');assert.equal(f.uploads.length,1);assert.match(failed.last,/could not finish/);
  await f.run('create an gear icon');assert.equal(f.uploads.length,2);
  await f.run('Can you create an txt fiel written he');assert.equal(f.uploads.length,3);assert.equal(f.uploads.at(-1).bytes.toString(),'he');
  const pinned=await f.run('give an sunset image','errorAfterPin');assert.equal(f.uploads.length,4);assert.match(pinned.last,/Attached: drawing.png/);
  assert.equal(f.requests.length,5);assert.equal(f.evidence.length,5);assert.equal(f.warnings.length,1);
  assert.doesNotMatch(f.responses.map(x=>x.text).join('\n'),/retry delay|still active|private narration/);
 }finally{f.bot.close();}
});
