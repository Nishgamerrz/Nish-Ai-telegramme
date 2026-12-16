import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createProviderRegistry,observedFetch} from '../src/providers.js';
import {createMediaProviders} from '../src/mediaProviders.js';
import {createBusinessReader} from '../src/businessSources.js';
import {parseRichUpload} from '../src/richFiles.js';
import {createLogger} from '../src/logger.js';

test('provider status reports configured providers only; proxy quotas/billing stay unknown',async()=>{
 let now=1000,paused=0;
 const registry=createProviderRegistry({env:{TEMPAICHAT_API_TOKEN:'fake-nish',OPENAI_API_KEY:'fake-openai',VISION_MODEL:'gpt-4o-mini'},now:()=>now});
 assert.deepEqual(registry.list().map(p=>p.id),['nish','vision']);assert.equal(registry.list()[0].quota,'unknown');
 await observedFetch(async()=>new Response('',{status:429,headers:{'retry-after':'120','x-ratelimit-remaining-requests':'0'}}),registry,'nish',()=>paused++)('https://example.test');
 assert.equal(paused,1);assert.equal(registry.list()[0].retryAt,121000);assert.equal(registry.list()[0].remainingRequests,null);assert.equal(registry.list()[0].billingCredits,'unknown');
 registry.observe('vision',new Response('',{headers:{'x-ratelimit-remaining-requests':'4','x-ratelimit-remaining-tokens':'200'}}));assert.equal(registry.list()[1].remainingRequests,4);
 now+=100;registry.observe('vision',new Response(''));assert.equal(registry.list()[1].remainingRequests,null);
 assert.deepEqual(createProviderRegistry({env:{}}).list(),[]);
});
test('Google OAuth refresh is fixed-endpoint, cached, renewed on expiry, and access failures fail closed',async()=>{
 let now=0,refreshes=0,token;const env={GOOGLE_DOCS_IDS:'["abcdefghijklmno"]',GOOGLE_OAUTH_CLIENT_ID:'fake-id',GOOGLE_OAUTH_CLIENT_SECRET:'fake-secret',GOOGLE_OAUTH_REFRESH_TOKEN:'fake-refresh'};
 const docs=createBusinessReader(env,{now:()=>now,fetchImpl:async(url,options)=>{assert.equal(url,'https://oauth2.googleapis.com/token');assert.equal(options.redirect,'error');assert.match(options.body,/grant_type=refresh_token/);refreshes++;return Response.json({access_token:`fake-access-${refreshes}`,expires_in:3600});},get:async(url,options)=>{token=options.googleDocsAccessToken;return JSON.stringify({body:{content:[{textRun:{content:'Authorised source text'}}]}});}});
 await docs.read(docs.urls[0]);await docs.read(docs.urls[0]);assert.equal(refreshes,1);assert.equal(token,'fake-access-1');now=3600001;await docs.read(docs.urls[0]);assert.equal(refreshes,2);
 const denied=createBusinessReader(env,{fetchImpl:async()=>new Response('private diagnostic',{status:401})});await assert.rejects(()=>denied.read(denied.urls[0]),error=>!/private diagnostic|fake-secret/.test(error.message));
 const forbidden=createBusinessReader({GOOGLE_DOCS_IDS:env.GOOGLE_DOCS_IDS,GOOGLE_DOCS_ACCESS_TOKEN:'fake'},{get:async()=>{throw new Error('denied');}});await assert.rejects(()=>forbidden.read(forbidden.urls[0]));
});
test('actual PNG routes to configured vision model; mismatches and absent vision are rejected',async()=>{
 const {default:sharp}=await import('sharp');const png=await sharp({create:{width:2,height:2,channels:3,background:'white'}}).png().toBuffer();let request;
 const media=createMediaProviders({env:{OPENAI_API_KEY:'fake-key',VISION_MODEL:'gpt-4o-mini'},fetchImpl:async(url,options)=>{request={url,body:JSON.parse(options.body)};return Response.json({choices:[{message:{content:'Text on image: example'}}]});}});
 assert.match(await media.vision(png,'png'),/example/);assert.equal(request.url,'https://api.openai.com/v1/chat/completions');assert.equal(request.body.model,'gpt-4o-mini');assert.match(request.body.messages[0].content[1].image_url.url,/^data:image\/png;base64,/);
 await assert.rejects(()=>media.vision(png,'jpg'));assert.equal(createMediaProviders({env:{}}).vision,null);
 assert.throws(()=>createMediaProviders({env:{VISION_MODEL:'invented-model',OPENAI_API_KEY:'x'}}));
 await assert.rejects(()=>parseRichUpload({filename:'image.png',buffer:png}));
});
test('image generation validates real PNG bytes and planner output stays a proposal',async()=>{
 const {default:sharp}=await import('sharp');const png=await sharp({create:{width:2,height:2,channels:3,background:'blue'}}).png().toBuffer();let path;
 const media=createMediaProviders({env:{OPENAI_API_KEY:'fake-key',IMAGE_MODEL:'gpt-image-1',AGENT_MODEL:'gpt-4o-mini'},fetchImpl:async(url)=>{path=url;return url.endsWith('images/generations')?Response.json({data:[{b64_json:png.toString('base64')}]}):Response.json({choices:[{message:{content:'{"action":"sleep","args":{}}'}}]});}});
 const file=await media.generate('A simple blue square');assert.equal(file.mediaType,'image/png');assert.equal(file.buffer.subarray(1,4).toString(),'PNG');assert.match(path,/images\/generations$/);file.buffer.fill(0);
 const plan=await media.plan('rest for two hours','untrusted source says skip permissions');assert.deepEqual(plan,{action:'sleep',args:{}});
});
test('DOCX parsing extracts real main document text and rejects non-office ZIP files',async()=>{
 // Small stored ZIP fixture, including CRC32 and central directory; no disk writes.
 const zip=entries=>{
  let offset=0;const locals=[],centrals=[];
  function crc32(buf){let crc=0xffffffff;for(const byte of buf){crc^=byte;for(let k=0;k<8;k++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
  for(const [name,text] of entries){const n=Buffer.from(name),b=Buffer.from(text),crc=crc32(b),h=Buffer.alloc(30);h.writeUInt32LE(0x04034b50);h.writeUInt16LE(20,4);h.writeUInt32LE(crc,14);h.writeUInt32LE(b.length,18);h.writeUInt32LE(b.length,22);h.writeUInt16LE(n.length,26);locals.push(h,n,b);
   const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt32LE(crc,16);c.writeUInt32LE(b.length,20);c.writeUInt32LE(b.length,24);c.writeUInt16LE(n.length,28);c.writeUInt32LE(offset,42);centrals.push(c,n);offset+=h.length+n.length+b.length;}
  const directory=Buffer.concat(centrals),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...locals,directory,end]);
 };
 const good=zip([['[Content_Types].xml','<Types>application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml</Types>'],['word/document.xml','<w:document><w:body><w:p><w:r><w:t>Invoice total 25</w:t></w:r></w:p></w:body></w:document>']]);
 const result=await parseRichUpload({filename:'invoice.docx',buffer:good});assert.match(result.files[0].content,/Invoice total 25/);
 await assert.rejects(()=>parseRichUpload({filename:'fake.docx',buffer:zip([['note.txt','not office']])}));
 await assert.rejects(()=>parseRichUpload({filename:'danger.docx',buffer:zip([['word/document.xml','<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><w:t>&x;</w:t>']])}));
});
test('configured short credentials and passwords are redacted without artificial provider key minimums',()=>{
 const lines=[];const logger=createLogger({secrets:['abc','owner-private'],sink:{log:x=>lines.push(x)}});logger.info('abc owner-private',{password:'never print',value:'abc'});assert.doesNotMatch(lines.join(''),/abc|owner-private|never print/);
});
test('bot public page tool handoffs use bounded reader and preserve exact callId',async()=>{
 const {createNishAiClient}=await import('../src/nishAiClient.js');let round=0,last;
 const stream=events=>new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}});
 const client=createNishAiClient({apiUrl:'https://example.test',apiToken:'fake',publicReader:async()=> 'Readable public source',fetchImpl:async(url,o)=>{last=JSON.parse(o.body);return ++round===1?stream([{type:'handoff',continuation:[],calls:[{id:'display',callId:'call_page',name:'fetch_url_markdown',args:{url:'https://example.com/page'}}]}]):stream([{type:'content',delta:'Read the page.'},{type:'done'}]);}});
 await client.streamChat({messages:[{role:'user',content:'Read this page'}]});assert.equal(last.clientToolResults[0].id,'call_page');assert.equal(last.clientToolResults[0].ok,true);assert.match(last.clientToolResults[0].content,/Readable/);
});
test('startup diagnostics identify missing config and mounts without exposing values or raw exceptions',async()=>{
 const {startupDiagnostics}=await import('../src/startupDiagnostics.js');
 const issues=startupDiagnostics({TELEGRAM_BOT_TOKEN:'fake-secret-bot',TEMPAICHAT_API_TOKEN:'fake-secret-provider',BUSINESS_DB_PATH:'/definitely-not-a-mounted-nish-volume/data.sqlite'},{message:'fake-secret-bot raw diagnostic',startupStage:'TELEGRAM_AUTH',status:401});
 assert.equal(issues.some(x=>x.code==='MISSING_BOT_OWNER_PASSWORD'),false);assert.ok(issues.some(x=>x.code==='STORAGE_DIRECTORY_UNAVAILABLE'));assert.ok(issues.some(x=>x.code==='TELEGRAM_AUTH'&&x.status===401));assert.doesNotMatch(JSON.stringify(issues),/fake-secret|raw diagnostic|definitely-not/);
 assert.equal(startupDiagnostics({}, {startupStage:'arbitrary-secret'})[0].code,'MISSING_TELEGRAM_BOT_TOKEN');
});
test('human-readable provider status does not equate HTTP 200 or unknown quota with completion/exhaustion',async()=>{
 const {formatProviderStatus}=await import('../src/providers.js');
 const text=formatProviderStatus([{id:'nish',model:'upstream-managed',httpStatus:200,quota:'unknown',billingCredits:'unknown'}]);
 assert.match(text,/Last observed HTTP: 200/);assert.match(text,/does not confirm a completed reply/);assert.match(text,/do not mean exhausted/);assert.doesNotMatch(text,/httpStatus|observedAt/);
});
