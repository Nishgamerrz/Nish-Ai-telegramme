import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createBusiness} from '../src/business.js';
import {createBusinessReader} from '../src/businessSources.js';
import {parseRichUpload,rasterizeArtifact} from '../src/richFiles.js';

async function fixture(run){const dir=await mkdtemp(join(tmpdir(),'nish-business-test-'));try{await run(join(dir,'data.sqlite'));}finally{await rm(dir,{recursive:true,force:true});}}
const msg=(id=1)=>({chat:{id,type:'private'},from:{id},message_id:10});
test('durable reminders survive restart, remain scoped, deliver then delete; password never reaches model',async()=>fixture(async path=>{
 let now=1000;const sent=[];const telegram={sendMessage:async(...a)=>sent.push(a),deleteMessage:async()=>{}};
 const env={BUSINESS_DB_PATH:path,BOT_OWNER_PASSWORD:'owner-pass',BOT_CHAT_PASSWORD:'independent test password',TEMPAICHAT_API_TOKEN:'provider'};
 let app=await createBusiness({env,telegram,now:()=>now});const replies=[];
 const send=async x=>replies.push(x);
 const call=(command,args='',id=1,text=`/${command} ${args}`)=>app.handle({message:msg(id),command,args,text,send});
 assert.equal(await call('remember','secret sale'),true);assert.equal(app.context(msg()),'');
 await call('login','wrong');assert.match(replies.at(-1),/Incorrect/);
 await call('login',env.BOT_CHAT_PASSWORD);await call('remember','Customer prefers email');await call('remind','1m call customer');
 assert.match(app.context(msg()),/prefers email/);assert.equal(app.context(msg(2)),'');
 await app.close();app=await createBusiness({env,telegram,now:()=>now});
 await call('login',env.BOT_CHAT_PASSWORD);assert.match(app.context(msg()),/prefers email/);now+=61000;await app.tick();
 assert.equal(sent.length,1);assert.match(sent[0][1],/call customer/);
 await app.tick();assert.equal(sent.length,1);
 await call('login',env.BOT_CHAT_PASSWORD);await call('reminders');assert.equal(replies.at(-1),'No matching records.');
 await call('forgetbusiness');assert.equal(app.context(msg()),'');await app.close();
}));
test('source checks obey durable two-hour sleep; reminders are not paused',async()=>fixture(async path=>{
 let now=1000,reads=0;const env={BUSINESS_DB_PATH:path,BOT_OWNER_PASSWORD:'owner-pass',BOT_CHAT_PASSWORD:'separate',BUSINESS_SOURCE_URLS:'["https://example.com/sales"]',BUSINESS_CHECK_MINUTES:'5'};
 const app=await createBusiness({env,telegram:{sendMessage:async()=>{}},reader:async()=>{reads++;return 'sales data';},now:()=>now});
 const call=(command,args='')=>app.handle({message:msg(),command,args,text:`/${command} ${args}`,send:async()=>{}});
 try{await call('ownerlogin','owner-pass');await call('watch');await app.tick();assert.equal(reads,1);await call('sleep');now+=3600000;await app.tick();assert.equal(reads,1);now+=3600001;await app.tick();assert.equal(reads,2);}finally{await app.close();}
}));
test('business settings fail closed; private Docs credential only goes to configured Google endpoint',async()=>{
 const temporary=await createBusiness({env:{BOT_CHAT_PASSWORD:'x'},telegram:{}});assert.equal(temporary.storageMode,'memory');await temporary.close();
 assert.throws(()=>createBusinessReader({GOOGLE_DOCS_IDS:'["invalid"]'}));
 let request;const adapter=createBusinessReader({GOOGLE_DOCS_IDS:'["abcdefghijklmno"]',GOOGLE_DOCS_ACCESS_TOKEN:'fake-oauth'},{get:async(...a)=>{request=a;return JSON.stringify({body:{content:[{paragraph:{elements:[{textRun:{content:'Sales 25'}}]}}]}});}});
 assert.match(await adapter.read(adapter.urls[0]),/Sales 25/);assert.equal(request[1].googleDocsAccessToken,'fake-oauth');
 await assert.rejects(()=>adapter.read('https://docs.googleapis.com/v1/documents/unconfigured'));
});
test('PDF extraction is bounded, rejects disguised binary; SVG artifacts rasterize to real PNG',async()=>{
 await assert.rejects(()=>parseRichUpload({filename:'fake.pdf',buffer:Buffer.from('not a pdf')}));
 const text=await parseRichUpload({filename:'shape.svg',buffer:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')});assert.match(text.files[0].content,/<svg/);
 const output=await rasterizeArtifact({filename:'shape.svg',mediaType:'image/svg+xml',buffer:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="blue"/></svg>')});
 assert.equal(output.filename,'shape.png');assert.equal(output.buffer.subarray(1,4).toString(),'PNG');output.buffer.fill(0);
 await assert.rejects(()=>rasterizeArtifact({filename:'bad.svg',mediaType:'image/svg+xml',buffer:Buffer.from('<svg><image href="file:///etc/passwd"/></svg>')}));
});
test('PDF worker extracts real text without filesystem temp files',async()=>{
 const objects=[
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
 ];
 const stream='BT /F1 12 Tf 72 720 Td (Sale total 25) Tj ET';objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
 let pdf='%PDF-1.4\n';const offsets=[0];for(let i=0;i<objects.length;i++){offsets.push(Buffer.byteLength(pdf));pdf+=`${i+1} 0 obj\n${objects[i]}\nendobj\n`;}
 const xref=Buffer.byteLength(pdf);pdf+=`xref\n0 ${objects.length+1}\n0000000000 65535 f \n`+offsets.slice(1).map(n=>`${String(n).padStart(10,'0')} 00000 n \n`).join('')+`trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
 const result=await parseRichUpload({filename:'sale.pdf',buffer:Buffer.from(pdf)});assert.match(result.files[0].content,/Sale total 25/);
});
test('record quotas and 90-day expiration bound storage; sleep persists across restart',async()=>fixture(async path=>{
 let now=1000;let reads=0;const env={BUSINESS_DB_PATH:path,BOT_OWNER_PASSWORD:'owner-pass',BOT_CHAT_PASSWORD:'password',BUSINESS_SOURCE_URLS:'["https://example.com/data"]'};
 const telegram={sendMessage:async()=>{}};const reader=async()=>{reads++;return 'bounded snapshot';};let app=await createBusiness({env,telegram,reader,now:()=>now});let reply='';
 const call=(command,args='')=>app.handle({message:msg(),command,args,text:`/${command} ${args}`,send:async s=>{reply=s;}});
 try{
 await call('ownerlogin','owner-pass');await call('watch');await app.tick();assert.equal(reads,1);assert.match(app.context(msg()),/bounded snapshot/);
 for(let i=0;i<99;i++)await call('remember',`Note ${i}`);
 await call('remember','overflow');assert.match(reply,/quota\/storage/);
 await call('sleep');await app.close();app=await createBusiness({env,telegram,reader,now:()=>now});
 now+=3600000;await app.tick();assert.equal(reads,1);
 now+=91*86400000;await app.tick();await call('ownerlogin','owner-pass');await call('records');assert.match(reply,/Note 98/);
 }finally{await app.close();}
}));
test('ambiguous reminder delivery is not retried automatically',async()=>fixture(async path=>{
 let now=1000,attempts=0,reply='';const app=await createBusiness({env:{BUSINESS_DB_PATH:path,BOT_OWNER_PASSWORD:'owner-pass',BOT_CHAT_PASSWORD:'password'},telegram:{sendMessage:async()=>{attempts++;throw new Error('mock');}},now:()=>now});
 const call=(command,args='')=>app.handle({message:msg(),command,args,text:`/${command} ${args}`,send:async s=>{reply=s;}});
 try{await call('ownerlogin','owner-pass');await call('remind','1m callback');for(let i=0;i<7;i++){now+=300001;await app.tick();}assert.equal(attempts,1);await call('deliveries');assert.match(reply,/uncertain/);}finally{await app.close();}
}));
test('durable password sessions, owner binding and expiry survive restart without ID env variables',async()=>fixture(async path=>{
 let now=Date.UTC(2026,11,14);const env={BUSINESS_DB_PATH:path,BOT_CHAT_PASSWORD:'employee-pass',BOT_OWNER_PASSWORD:'owner-pass'};let deleted=0,reply='';
 const telegram={deleteMessage:async()=>{deleted++;},sendMessage:async()=>{}};let app=await createBusiness({env,telegram,now:()=>now});
 const call=(command,args='',id=1)=>app.handle({message:msg(id),command,args,text:`/${command} ${args}`,send:async s=>{reply=s;}});
 try{
 await call('ownerlogin','owner-pass');assert.equal(reply,'');await call('remember','persistent secret note');await app.close();
 app=await createBusiness({env,telegram,now:()=>now});await call('memory');assert.match(reply,/persistent secret note/);
 await call('ownerlogin','owner-pass',2);assert.match(reply,/owner already bound/);
 for(let i=0;i<6;i++)await call('login','wrong',3);assert.match(reply,/Login locked/);
 await call('login','employee-pass',3);assert.match(reply,/Login locked/);
 now+=16*60000;reply='';await call('login','employee-pass',3);assert.equal(reply,'');
 now+=365*86400000;await call('memory');assert.match(reply,/persistent secret note/);await call('logout');await call('memory');assert.match(reply,/Please unlock/);assert.ok(deleted>=9);
 let group='';await app.handle({message:{...msg(9),chat:{id:-1,type:'group'}},command:'login',args:'anything',text:'/login anything',send:async s=>{group=s;}});assert.doesNotMatch(group,/password|\/login/);
 }finally{await app.close();}
}));
test('ten permission-aware workflows, confirmation replay protection and durable daily reporting',async()=>fixture(async path=>{
 let now=Date.UTC(2026,11,14,8),reply='';const sent=[];const env={BUSINESS_DB_PATH:path,BOT_CHAT_PASSWORD:'employee-pass',BOT_OWNER_PASSWORD:'owner-pass',BUSINESS_ID:'shop',BUSINESS_TIMEZONE:'Asia/Kolkata'};
 const telegram={sendMessage:async(...a)=>sent.push(a)};let app=await createBusiness({env,telegram,now:()=>now});
 const call=(command,args='',id=1)=>app.handle({message:msg(id),command,args,text:`/${command} ${args}`,send:async s=>{reply=s;}});
 const confirm=async(id=1)=>{const token=reply.match(/\/confirm ([a-f0-9]{24})/)?.[1];assert.ok(token,reply);await call('confirm',token,id);assert.match(reply,/Confirmed/);return token;};
 const workflow=async(action,body,id=1)=>{await call('workflow',`${action} ${JSON.stringify(body)}`,id);return confirm(id);};
 try{
 await call('ownerlogin','owner-pass');await call('login','employee-pass',2);
 await call('workflow','task {"ref":"x","title":"task","due":"2026-12-14T09:00:00Z"}',2);assert.match(reply,/failed/);
 await call('approve','2');await confirm();await call('ownerreport','',2);assert.match(reply,/failed/);
 const token=await workflow('sale',{ref:'invoice-1',amountMinor:2500,currency:'INR',date:'2026-12-14'});
 await call('confirm',token);assert.match(reply,/failed/);
 const due=new Date(now+60000).toISOString();
 await workflow('payment',{ref:'payment-1',title:'Invoice due',amountMinor:2500,currency:'INR',due});
 for(const action of ['task','followup','deadline'])await workflow(action,{ref:action,title:action,due,assignee:'2'});
 await workflow('shift',{ref:'shift-1',title:'Morning',due,end:new Date(now+3600000).toISOString(),assignee:'2'});
 await workflow('attendance',{ref:'attendance-2-in',date:'2026-12-14',status:'in'},2);
 await workflow('leave',{ref:'leave-2',from:'2026-12-15',to:'2026-12-16',reason:'Personal'},2);
 await workflow('stock',{ref:'SKU-1',title:'Pens',quantity:2,threshold:5});
 await call('remember','Owner private business fact');await call('sales');assert.match(reply,/"INR":2500/);assert.match(reply,/SKU-1/);assert.match(reply,/leave pending: 1/);
 assert.doesNotMatch(app.context(msg(2)),/Owner private business fact|invoice-1|payment-1/);
 await call('reports','on');await app.tick();const reports=()=>sent.filter(x=>String(x[1]).startsWith('Business shop;')).length;assert.equal(reports(),1);
 await app.close();app=await createBusiness({env,telegram,now:()=>now});await app.tick();assert.equal(reports(),1);
 now+=86400000;await app.tick();assert.equal(reports(),2);
 await call('login','employee-pass',2);await call('workflow','list',2);assert.match(reply,/task/);assert.doesNotMatch(reply,/invoice-1/);
 }finally{await app.close();}
}));
test('missing or reused owner password does not block chat startup or grant owner rights',async()=>{
 for(const owner of [undefined,'x']){
 const app=await createBusiness({env:{BOT_CHAT_PASSWORD:'x',BOT_OWNER_PASSWORD:owner,TEMPAICHAT_API_TOKEN:'x'},telegram:{}});let reply;
 try{await app.handle({message:msg(),command:'login',args:'x',text:'/login x',send:async s=>{reply=s;}});assert.equal(reply,undefined);
 await app.handle({message:msg(),command:'ownerreport',text:'/ownerreport',send:async s=>{reply=s;}});assert.match(reply,/failed/);
 }finally{await app.close();}}
});
test('untrusted model plans cannot elevate an employee; owner sleep and image jobs require confirmation',async()=>fixture(async path=>{
 let now=Date.UTC(2026,11,14),reply='',action='sleep',generated=0,reads=0;
 const env={BUSINESS_DB_PATH:path,BOT_CHAT_PASSWORD:'employee-pass',BOT_OWNER_PASSWORD:'owner-pass',BUSINESS_SOURCE_URLS:'["https://example.com/sales"]',BUSINESS_CHECK_MINUTES:'5'};
 const media={plan:async()=>({action,args:action==='image'?{prompt:'A blue logo'}:{}}),generate:async()=>{generated++;return {filename:'generated.png',mediaType:'image/png',buffer:Buffer.from('mock bytes')};}};
 const app=await createBusiness({env,media,reader:async()=>{reads++;return 'source';},telegram:{sendMessage:async()=>{},sendDocument:async()=>{}},now:()=>now});
 const call=(command,args='',id=1)=>app.handle({message:msg(id),command,args,text:`/${command} ${args}`,send:async s=>{reply=s;}});
 const confirm=async()=>{const token=reply.match(/\/confirm ([a-f0-9]{24})/)?.[1];assert.ok(token,reply);await call('confirm',token);assert.match(reply,/Confirmed/);};
 try{
 await call('ownerlogin','owner-pass');await call('login','employee-pass',2);await call('approve','2');await confirm();
 await call('agent','Please take a rest',2);assert.match(reply,/failed/);
 await call('watch');await app.tick();assert.equal(reads,1);
 await call('agent','Please take a rest');assert.match(reply,/Proposed sleep/);await confirm();now+=3600000;await app.tick();assert.equal(reads,1);
 now+=3600001;await app.tick();assert.equal(reads,2);
 action='image';await call('agent','Draw a blue logo');assert.match(reply,/Proposed image/);assert.equal(generated,0);await confirm();now+=300001;await app.tick();assert.equal(generated,1);await app.tick();assert.equal(generated,1);
 }finally{await app.close();}
}));
test('full local storage falls back to clearly labelled memory when no database exists',async()=>fixture(async path=>{
 const {DatabaseSync}=await import('node:sqlite');const notices=[];let reply='';
 const app=await createBusiness({env:{BUSINESS_DB_PATH:path,BOT_CHAT_PASSWORD:'employee-pass',BOT_OWNER_PASSWORD:'owner-pass'},telegram:{sendMessage:async(...a)=>notices.push(a)}});
 const call=(command,args='')=>app.handle({message:msg(),command,args,text:`/${command} ${args}`,send:async s=>{reply=s;}});
 let filler;
 try{
 await call('ownerlogin','owner-pass');filler=new DatabaseSync(path);filler.exec('PRAGMA max_page_count=4096; CREATE TABLE test_filler(data BLOB)');
 for(const size of [131072,1024,32]){for(let i=0;i<20000;i++){try{filler.prepare('INSERT INTO test_filler VALUES(zeroblob(?))').run(size);}catch{break;}}}
 for(let i=0;i<10&&!notices.length;i++)await call('remember','x'.repeat(1500));
 assert.match(reply,/Temporary memory only/);assert.equal(app.storageMode,'memory');
 }finally{filler?.close();await app.close();}
}));
test('production bot works without business URLs, Docs, planner or vision; ordinary chat stays gated and usable',async()=>fixture(async path=>{
 const {startApplication}=await import('../src/index.js');let handler,reply='',calls=0;
 const env={TELEGRAM_BOT_TOKEN:'fake-bot',TEMPAICHAT_API_TOKEN:'fake-provider',BOT_CHAT_PASSWORD:'employee-pass',BOT_OWNER_PASSWORD:'owner-pass',BUSINESS_DB_PATH:path,BUSINESS_SOURCE_URLS:'[]',GOOGLE_DOCS_IDS:'[]',TELEGRAM_MODE:'webhook',TELEGRAM_WEBHOOK_URL:'https://example.test/webhook',TELEGRAM_WEBHOOK_SECRET:'fake_webhook',USER_RATE_LIMIT_PER_MINUTE:'120',GLOBAL_RATE_LIMIT_PER_MINUTE:'60'};
 const app=await startApplication(env,{
 telegramFactory:()=>({getMe:async()=>({id:42}),setMyCommands:async()=>{},setWebhook:async()=>{},deleteMessage:async()=>{},sendMessage:async(id,text)=>{reply=text;return{message_id:7};},editMessageText:async(id,mid,text)=>{reply=text;}}),
 aiFactory:()=>({streamChat:async args=>{calls++;assert.doesNotMatch(JSON.stringify(args.messages),/employee-pass|owner-pass|fake-provider/);return{content:'Hello, I can help.'};}}),
 serverFactory:({botHandler,config})=>{handler=botHandler;assert.equal(config.businessStorage,true);return{listen:async()=>{},close:async()=>{}};},
 });
 const update=async text=>handler.handleUpdate({message:{...msg(),text}});
 try{
 await update('hello');assert.equal(calls,0);assert.match(reply,/unlock/);
 await update('/login employee-pass');await update('Explain trees');assert.equal(calls,1);assert.match(reply,/Hello/);
 await update('/agent help me');assert.equal(calls,2);assert.match(reply,/Hello/);assert.doesNotMatch(reply,/failed/);
 await update('/remember my business note');assert.match(reply,/Saved/);await update('/memory');assert.match(reply,/my business note/);
 await update('/remind 2m call customer');assert.match(reply,/Reminder saved/);
 await update('/ownerlogin owner-pass');await update('/watch');assert.match(reply,/No business sources configured/);assert.doesNotMatch(reply,/failed/);
 await update('/ownerreport');assert.match(reply,/Sales totals/);
 }finally{await app.shutdown();}
}));
test('inbound Telegram update claims suppress replay across restart without storing message bodies',async()=>fixture(async path=>{
 const env={BUSINESS_DB_PATH:path,BOT_CHAT_PASSWORD:'employee-pass',BOT_OWNER_PASSWORD:'owner-pass'};
 let app=await createBusiness({env,telegram:{}});
 assert.equal(await app.claimUpdate(123,'1:1'),true);assert.equal(await app.claimUpdate(123,'1:1'),false);await app.close();
 app=await createBusiness({env,telegram:{}});try{assert.equal(await app.claimUpdate(123,'1:1'),false);assert.equal(await app.claimUpdate(124,'1:1'),true);}finally{await app.close();}
}));
test('new users get a password entry UI and can unlock with plain password without leaking it to chat',async()=>fixture(async path=>{
 const env={BUSINESS_DB_PATH:path,BOT_CHAT_PASSWORD:'employee-pass',BOT_OWNER_PASSWORD:'owner-pass'};let body,extra,deleted=0;
 const app=await createBusiness({env,telegram:{deleteMessage:async()=>{deleted++;}}});
 const call=(text,command,args='')=>app.handle({message:msg(),text:command?text:'[REDACTED]',rawText:text,command,args,send:async(b,o)=>{body=b;extra=o;}});
 try{
 await call('hello');assert.match(body,/enter the bot password/);assert.equal(extra.reply_markup.force_reply,true);
 body=undefined;await call('employee-pass');assert.equal(body,undefined);assert.equal(deleted,1);
 assert.equal(await call('How can you help?'),false);
 }finally{await app.close();}
}));
test('chat-only production startup accepts a short chat key without owner or disk and shows elapsed thinking',async()=>{
 const {startApplication}=await import('../src/index.js');let handler,last='',calls=0;const replies=[];
 const env={TELEGRAM_BOT_TOKEN:'fake-bot',TEMPAICHAT_API_TOKEN:'fake-provider',CHAT_KEY:'x',TELEGRAM_MODE:'webhook',TELEGRAM_WEBHOOK_URL:'https://example.test/webhook',TELEGRAM_WEBHOOK_SECRET:'fake_webhook'};
 const app=await startApplication(env,{
 telegramFactory:()=>({getMe:async()=>({id:42}),setMyCommands:async()=>{},setWebhook:async()=>{},deleteMessage:async()=>{},sendMessage:async(id,text)=>{last=text;replies.push(text);return{message_id:1};},editMessageText:async(id,mid,text)=>{last=text;replies.push(text);}}),
 aiFactory:()=>({streamChat:async()=>{calls++;return{content:'Working answer'};}}),serverFactory:({botHandler})=>{handler=botHandler;return{listen:async()=>{},close:async()=>{}};},
 });
 const update=text=>handler.handleUpdate({message:{...msg(),text}});
 try{await update('/login x');assert.equal(last,'');await update('Explain trees');assert.equal(calls,1);const answer=replies.find(s=>s.includes('Thought for'));assert.match(answer,/Thought for \d+ second/);assert.match(answer,/Working answer/);assert.doesNotMatch(answer,/Thinking…/);assert.match(last,/durable memory could not be saved/);
 await update('/ownerlogin');assert.match(last,/Owner access is disabled/);
 }finally{await app.shutdown();}
});
test('natural seconds reminder persists and sends once; ambiguous intervals ask instead of guessing',async()=>fixture(async path=>{
 let now=1000;const sent=[],replies=[];const env={BUSINESS_DB_PATH:path,BOT_CHAT_PASSWORD:'password'};const telegram={sendMessage:async(...a)=>sent.push(a)};
 let app=await createBusiness({env,telegram,now:()=>now});
 const call=(text,command=null,args='')=>app.handle({message:msg(),text,rawText:text,command,args,send:async s=>replies.push(s)});
 try{
 await call('/login password','login','password');assert.equal(replies.length,0);
 await call('Remind me after 20 secend send another message after 3020');assert.match(replies.at(-1),/each reminder/);
 await call('Remind me after 20 seconds check oven');assert.match(replies.at(-1),/Reminder saved/);
 await app.close();app=await createBusiness({env,telegram,now:()=>now});now+=19999;await app.tick();assert.equal(sent.length,0);now++;await app.tick();assert.equal(sent.length,1);assert.match(sent[0][1],/check oven/);await app.tick();assert.equal(sent.length,1);
 await call('Remember that the shop opens at nine');assert.equal(replies.at(-1),'Saved.');now+=366*86400000;await app.tick();assert.match(app.context(msg()),/shop opens at nine/);
 }finally{await app.close();}
}));

test('full redacted chat archive survives restart, auto-loads privately, supports recall and forget',async()=>fixture(async path=>{
 let app;const env={BUSINESS_DB_PATH:path,BOT_CHAT_PASSWORD:'private-password'};let now=1000;
 const call=(id,command,args='')=>app.handle({message:msg(id),command,args,text:`/${command} ${args}`,send:async()=>{}});
 try{
  app=await createBusiness({env,telegram:{},now:()=>now});
  await call(1,'login',env.BOT_CHAT_PASSWORD);await call(2,'login',env.BOT_CHAT_PASSWORD);
  const prompt='Private long question '+ 'Q'.repeat(1500)+' unique-question-tail';
  const answer='Private long answer '+ 'A'.repeat(2000)+' unique-answer-tail';
  await app.saveRequest(msg(1),prompt,'','pending');await app.saveTurn(msg(1),prompt,answer);await app.saveRequest(msg(1),prompt,answer,'completed');
  await app.saveRequest(msg(2),'Other user question','other-private-answer','completed');
  assert.match(app.context(msg(1)),/unique-answer-tail/);assert.doesNotMatch(app.context(msg(2)),/unique-answer-tail/);
  assert.doesNotMatch(app.context(msg(1),{includeHistory:false,includeFiles:false}),/Private long question|Private long answer|unique-answer-tail/);
  const {DatabaseSync}=await import('node:sqlite');const disk=new DatabaseSync(path);
  const snapshot=JSON.parse(disk.prepare('SELECT body FROM nish_checkpoints').get().body);disk.close();
  const row=snapshot.tables.chat_history.find(r=>r.scope==='1:1');assert.equal(row.prompt,prompt);assert.equal(row.answer,answer);assert.equal(row.state,'completed');
  await app.close();now+=400*86400000;app=await createBusiness({env,telegram:{},now:()=>now});
  assert.match(app.context(msg(1)),/unique-answer-tail/);
  assert.match(app.recall(msg(1),{query:'unique-question-tail'}),/Private long question/);
  assert.doesNotMatch(app.recall(msg(2),{query:'unique-question-tail'}),/Private long question/);
  assert.throws(()=>app.recall(msg(2),{scope:'1:1'}),/Unsupported/);
  await call(1,'forget');assert.doesNotMatch(app.context(msg(1)),/unique-answer-tail/);
  await app.close();app=await createBusiness({env,telegram:{},now:()=>now});assert.doesNotMatch(app.recall(msg(1)),/Private long question/);assert.match(app.recall(msg(2)),/other-private-answer/);
 }finally{await app?.close();}
}));

test('restored finite sessions are extended, password rotation locks, logout persists and login is idempotent',async()=>fixture(async path=>{
 const {DatabaseSync}=await import('node:sqlite');let now=1000,app,reply='';let env={BUSINESS_DB_PATH:path,BOT_CHAT_PASSWORD:'original'};
 const call=(command,args='')=>app.handle({message:msg(),command,args,text:`/${command} ${args}`,send:async s=>{reply=s;}});
 try{
  app=await createBusiness({env,telegram:{},now:()=>now});await call('login','original');await app.close();
  const disk=new DatabaseSync(path),row=disk.prepare('SELECT body FROM nish_checkpoints').get();const value=JSON.parse(row.body);value.tables.auth_sessions[0].expires=now+3600000;
  disk.prepare('UPDATE nish_checkpoints SET body=?').run(JSON.stringify(value));disk.close();
  app=await createBusiness({env,telegram:{},now:()=>now});now+=365*86400000;
  reply='';await call('login');assert.equal(reply,'');assert.notEqual(app.context(msg()),null);
  await call('remember','session is alive');await app.close();app=await createBusiness({env,telegram:{},now:()=>now});await call('memory');assert.match(reply,/session is alive/);
  await app.close();env={...env,BOT_CHAT_PASSWORD:'rotated'};app=await createBusiness({env,telegram:{},now:()=>now});await call('memory');assert.match(reply,/Please unlock/);
  await call('login','rotated');await call('logout');await app.close();app=await createBusiness({env,telegram:{},now:()=>now});await call('memory');assert.match(reply,/Please unlock/);
 }finally{await app?.close();}
}));
test('ordinary saveTurn completes full archive without an extra saveRequest call, pages across restart and isolates owners',async()=>fixture(async path=>{
 let app;const env={BUSINESS_DB_PATH:path,BOT_CHAT_PASSWORD:'private-password'};
 const login=async id=>app.handle({message:msg(id),command:'login',args:env.BOT_CHAT_PASSWORD,text:'',send:async()=>{}});
 try{
  app=await createBusiness({env,telegram:{}});await login(1);await login(2);
  for(let i=0;i<13;i++){const prompt=`Standalone question ${i}`;await app.saveRequest(msg(1),prompt,'','pending');await app.saveTurn(msg(1),prompt,`Full answer ${i}`);}
  assert.equal(app.historyPage(msg(1)).total,13);assert.equal(app.historyPage(msg(1),2).rows.length,3);assert.ok(app.historyPage(msg(1)).rows.every(r=>r.state==='completed'));assert.equal(app.historyPage(msg(2)).total,0);
  const recall=JSON.parse(app.recall(msg(1),{limit:20}));assert.ok(recall.chat.length>2);assert.equal(recall.archive,13);
  await app.close();app=await createBusiness({env,telegram:{}});
  assert.equal(app.historyPage(msg(1)).total,13);assert.match(app.context(msg(1)),/Full answer 12/);
  await app.handle({message:msg(1),command:'forget',args:'',text:'/forget',send:async()=>{}});assert.equal(app.historyPage(msg(1)).total,0);
 }finally{await app?.close();}
}));
test('idle reminder ticks do not checkpoint empty nextCheck heartbeats to remote-capable storage',async()=>fixture(async path=>{
 const {createTieredStorage}=await import('../src/tieredStorage.js');let now=1000,saves=0;
 const app=await createBusiness({env:{BUSINESS_DB_PATH:path,BOT_CHAT_PASSWORD:'separate'},telegram:{},now:()=>now,storageFactory:async options=>{const storage=await createTieredStorage(options);return new Proxy(storage,{get(target,key){if(key==='save')return async(...args)=>{saves++;return target.save(...args);};return target[key];}});}});
 try{await app.tick();const baseline=saves;for(let i=0;i<10;i++){now+=30*60000;await app.tick();}assert.equal(saves,baseline);}finally{await app.close();}
}));
test('daily summary is owner opt-in, scoped, durable across restart and limited to one attempt per 24 hours',async()=>fixture(async path=>{
 let now=1000,calls=0,app;const env={BUSINESS_DB_PATH:path,BOT_CHAT_PASSWORD:'chat-pass',BOT_OWNER_PASSWORD:'owner-pass'};
 const summary=async context=>{calls++;assert.match(context,/Owner fact/);assert.doesNotMatch(context,/Other private fact/);return 'Useful owner summary';};
 const call=async(id,command,args='')=>{const replies=[];await app.handle({message:msg(id),command,args,text:`/${command} ${args}`,send:async text=>replies.push(text)});return replies.at(-1);};
 try{
  app=await createBusiness({env,telegram:{},now:()=>now,dailySummarize:summary});
  await call(1,'ownerlogin','owner-pass');await call(1,'remember','Owner fact');await call(2,'login','chat-pass');await call(2,'remember','Other private fact');
  assert.match(await call(2,'dailybrief','on'),/Owner access required/);await app.tick();assert.equal(calls,0);
  assert.match(await call(1,'dailybrief','on'),/Daily summary enabled/);now+=86400001;await app.tick();assert.equal(calls,1);assert.match(app.context(msg(1)),/AI daily summary \(unverified\): Useful owner summary/);assert.doesNotMatch(app.context(msg(2)),/Useful owner summary/);
  await app.tick();assert.equal(calls,1);await app.close();app=await createBusiness({env,telegram:{},now:()=>now,dailySummarize:summary});await app.tick();assert.equal(calls,1);
  now+=10*86400000;await app.tick();assert.equal(calls,2);await app.tick();assert.equal(calls,2);
  await call(1,'dailybrief','off');now+=86400001;await app.tick();assert.equal(calls,2);
  await call(1,'forget');assert.match(await call(1,'dailybrief','status'),/disabled/);
 }finally{await app?.close();}
}));
test('daily summary failure waits for next day and logout/temporary storage prevent work',async()=>fixture(async path=>{
 let now=1000,calls=0;const env={BUSINESS_DB_PATH:path,BOT_CHAT_PASSWORD:'chat-pass',BOT_OWNER_PASSWORD:'owner-pass'};
 const app=await createBusiness({env,telegram:{},now:()=>now,dailySummarize:async()=>{calls++;throw new Error('private provider diagnostic');}});
 const call=async(command,args='')=>{const replies=[];await app.handle({message:msg(),command,args,text:`/${command} ${args}`,send:async t=>replies.push(t)});return replies.at(-1);};
 try{await call('ownerlogin','owner-pass');await call('remember','Owner fact');await call('dailybrief','on');now+=86400001;await app.tick();await app.tick();assert.equal(calls,1);assert.match(await call('dailybrief','status'),/failed; next daily/);await call('logout');now+=86400001;await app.tick();assert.equal(calls,1);}finally{await app.close();}
 const temporary=await createBusiness({env:{BOT_CHAT_PASSWORD:'chat-pass',BOT_OWNER_PASSWORD:'owner-pass'},telegram:{},dailySummarize:async()=>{throw new Error('must not run');}});
 try{const replies=[];const send=async t=>replies.push(t);await temporary.handle({message:msg(),command:'ownerlogin',args:'owner-pass',text:'',send});await temporary.handle({message:msg(),command:'dailybrief',args:'on',text:'',send});assert.match(replies.at(-1),/verified durable storage/);}finally{await temporary.close();}
}));
test('daily summary uses only the summary API and disabling while in flight prevents a late memory write',async()=>fixture(async path=>{
 let now=1000,app,release,started;const ready=new Promise(r=>started=r);
 const env={BUSINESS_DB_PATH:path,BOT_CHAT_PASSWORD:'chat-pass',BOT_OWNER_PASSWORD:'owner-pass'};
 const call=async(command,args='')=>app.handle({message:msg(),command,args,text:`/${command} ${args}`,send:async()=>{}});
 try{
  app=await createBusiness({env,telegram:{},now:()=>now});
  app.attachDailyAi({summarizeConversation:async args=>{assert.equal(args.messages.length,2);assert.match(args.messages[0].content,/without|Do not execute/);assert.match(args.messages[0].content,/Scoped fact/);assert.equal(args.executeTool,undefined);started();return new Promise(r=>release=r);},streamChat:()=>{throw new Error('must not run agent tools');}});
  await call('ownerlogin','owner-pass');await call('remember','Scoped fact');await call('dailybrief','on');now+=86400001;const pending=app.tick();await ready;await call('dailybrief','off');release('Late generated summary');await pending;assert.doesNotMatch(app.context(msg()),/Late generated summary/);
 }finally{release?.('');await app?.close();}
}));
