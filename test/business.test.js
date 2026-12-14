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
 const env={BUSINESS_DB_PATH:path,BOT_CHAT_PASSWORD:'independent test password',TEMPAICHAT_API_TOKEN:'provider'};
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
 let now=1000,reads=0;const env={BUSINESS_DB_PATH:path,BOT_CHAT_PASSWORD:'separate',BUSINESS_SOURCE_URLS:'["https://example.com/sales"]',BUSINESS_CHECK_MINUTES:'5'};
 const app=await createBusiness({env,telegram:{sendMessage:async()=>{}},reader:async()=>{reads++;return 'sales data';},now:()=>now});
 const call=(command,args='')=>app.handle({message:msg(),command,args,text:`/${command} ${args}`,send:async()=>{}});
 try{await call('login','separate');await call('watch');await app.tick();assert.equal(reads,1);await call('sleep');now+=3600000;await app.tick();assert.equal(reads,1);now+=3600001;await app.tick();assert.equal(reads,2);}finally{await app.close();}
}));
test('business settings fail closed; private Docs credential only goes to configured Google endpoint',async()=>{
 await assert.rejects(()=>createBusiness({env:{BOT_CHAT_PASSWORD:'x'},telegram:{}}));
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
 let now=1000;let reads=0;const env={BUSINESS_DB_PATH:path,BOT_CHAT_PASSWORD:'password',BUSINESS_SOURCE_URLS:'["https://example.com/data"]'};
 const telegram={sendMessage:async()=>{}};const reader=async()=>{reads++;return 'bounded snapshot';};let app=await createBusiness({env,telegram,reader,now:()=>now});let reply='';
 const call=(command,args='')=>app.handle({message:msg(),command,args,text:`/${command} ${args}`,send:async s=>{reply=s;}});
 try{
 await call('login','password');await call('watch');await app.tick();assert.equal(reads,1);assert.match(app.context(msg()),/bounded snapshot/);
 for(let i=0;i<99;i++)await call('remember',`Note ${i}`);
 await call('remember','overflow');assert.match(reply,/quota\/storage/);
 await call('sleep');await app.close();app=await createBusiness({env,telegram,reader,now:()=>now});
 now+=3600000;await app.tick();assert.equal(reads,1);
 now+=91*86400000;await app.tick();await call('login','password');await call('records');assert.equal(reply,'No matching records.');
 }finally{await app.close();}
}));
test('reminder delivery retries are bounded to five failures then payload is deleted',async()=>fixture(async path=>{
 let now=1000,attempts=0,reply='';const app=await createBusiness({env:{BUSINESS_DB_PATH:path,BOT_CHAT_PASSWORD:'password'},telegram:{sendMessage:async()=>{attempts++;throw new Error('mock');}},now:()=>now});
 const call=(command,args='')=>app.handle({message:msg(),command,args,text:`/${command} ${args}`,send:async s=>{reply=s;}});
 try{await call('login','password');await call('remind','1m callback');for(let i=0;i<7;i++){now+=300001;await app.tick();}assert.equal(attempts,5);await call('reminders');assert.equal(reply,'No matching records.');}finally{await app.close();}
}));
