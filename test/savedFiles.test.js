import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createBusiness} from '../src/business.js';
const message=id=>({chat:{id,type:'private'},from:{id}});
test('saved original bytes, extracted workspace and explicit preferences survive restart and remain private; deletion persists',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'saved-files-'));const env={BOT_CHAT_PASSWORD:'fake-pass',BUSINESS_DB_PATH:join(dir,'data.sqlite')};let app,reply='',download;
 const telegram={sendDocument:async(id,filename,buffer)=>{download={id,filename,body:buffer.toString()};}};
 const call=(id,text,command,args='')=>app.handle({message:message(id),text,rawText:text,command,args,send:async s=>{reply=s;}});
 try{
 app=await createBusiness({env,telegram});await call(1,'/login fake-pass','login','fake-pass');await call(2,'/login fake-pass','login','fake-pass');
 const file={filename:'note.txt',buffer:Buffer.from('invoice twenty five'),files:[{filename:'note.txt',content:'invoice twenty five'}]};
 const originalId=await app.savedFiles.save(message(1),{...file,files:[]});assert.equal(app.savedFiles.load(message(1)).length,0);
 const id=await app.savedFiles.save(message(1),file);assert.equal(id,originalId);assert.equal(await app.savedFiles.save(message(1),file),id);assert.equal(app.savedFiles.list(message(1)).length,1);
 assert.equal(app.savedFiles.list(message(2)).length,0);assert.throws(()=>app.savedFiles.get(message(2),id));
 await call(1,'call me Bro');await call(1,'reply in short sentences');await app.close();app=await createBusiness({env,telegram});
 assert.equal(app.savedFiles.get(message(1),id).buffer.toString(),'invoice twenty five');assert.match(app.savedFiles.load(message(1))[0].content,/twenty five/);
 assert.match(app.context(message(1)),/name: Bro/);assert.match(app.context(message(1)),/style: in short sentences/);assert.doesNotMatch(app.context(message(2)),/Bro|note.txt/);
 await call(1,'list my files');assert.match(reply,/note.txt/);await call(1,`download file ${id}`);assert.equal(download.body,'invoice twenty five');assert.equal(download.filename,'note.txt');
 await call(1,`delete file ${id}`);assert.equal(app.savedFiles.list(message(1)).length,0);await app.close();app=await createBusiness({env,telegram});assert.equal(app.savedFiles.list(message(1)).length,0);
 await call(1,'/forget','forget');assert.doesNotMatch(app.context(message(1)),/Bro/);
 }finally{await app?.close();await rm(dir,{recursive:true,force:true});}
});
test('saved file byte/count limits reject visibly and unauthenticated access fails',async()=>{
 const app=await createBusiness({env:{BOT_CHAT_PASSWORD:'fake-pass'},telegram:{}});
 try{
 assert.throws(()=>app.savedFiles.list(message(1)),/Unlock/);
 await app.handle({message:message(1),command:'login',args:'fake-pass',send:async()=>{}});
 await assert.rejects(()=>app.savedFiles.save(message(1),{filename:'big.bin',buffer:Buffer.alloc(2097153)}),/limit/);
 for(let i=0;i<20;i++)await app.savedFiles.save(message(1),{filename:`${i}.txt`,buffer:Buffer.from(String(i))});
 await assert.rejects(()=>app.savedFiles.save(message(1),{filename:'extra.txt',buffer:Buffer.from('extra')}),/quota/);
 assert.equal(app.savedFiles.list(message(1)).length,20);
 }finally{await app.close();}
});
test('Telegram upload is durably restored into scoped AI workspace after application restart',async()=>{
 const {startApplication}=await import('../src/index.js');
 const dir=await mkdtemp(join(tmpdir(),'saved-upload-'));let app,handler;const requests=[],responses=[];
 const env={TELEGRAM_BOT_TOKEN:'fake-bot',TEMPAICHAT_API_TOKEN:'fake-provider',BOT_CHAT_PASSWORD:'fake-pass',BUSINESS_DB_PATH:join(dir,'bot.sqlite'),TELEGRAM_MODE:'webhook',TELEGRAM_WEBHOOK_URL:'https://example.test/webhook',TELEGRAM_WEBHOOK_SECRET:'fake_webhook'};
 const start=()=>startApplication(env,{
 telegramFactory:()=>({getMe:async()=>({id:42}),setMyCommands:async()=>{},setWebhook:async()=>{},deleteMessage:async()=>{},downloadFile:async()=>Buffer.from('uploaded invoice total twenty five'),sendMessage:async(id,text)=>{responses.push(text);return{message_id:1};},editMessageText:async()=>{}}),
 aiFactory:()=>({streamChat:async request=>{requests.push(request);return{content:'Read file.'};}}),serverFactory:({botHandler})=>{handler=botHandler;return{listen:async()=>{},close:async()=>{}};},
 });
 const update=(id,text,document)=>handler.handleUpdate({message:{...message(id),message_id:1,text,document}});
 try{
 app=await start();await update(1,'/login fake-pass');await update(1,'Read this',{file_id:'fake-file',file_name:'invoice.txt',file_size:33});
 assert.match(requests.at(-1).workspaceFiles[0].content,/invoice total twenty five/);
 await app.shutdown();app=await start();await update(1,'Read my invoice again');assert.match(requests.at(-1).workspaceFiles[0].content,/invoice total twenty five/);
 const filename=requests.at(-1).workspaceFiles[0].filename;assert.match(filename,/^[a-f0-9]{24}_invoice.txt$/);
 await update(2,'/login fake-pass');await update(2,'Show my files');assert.equal(responses.at(-1),'No saved files.');await update(2,'Read invoices');assert.equal(requests.at(-1).workspaceFiles.length,0);
 await update(1,`delete file ${filename.slice(0,24)}`);await update(1,'Read it again');assert.equal(requests.at(-1).workspaceFiles.length,0);
 }finally{await app?.shutdown();await rm(dir,{recursive:true,force:true});}
});
test('Continue restores the latest interrupted request after restart instead of an older PDF topic',async()=>{
 const {startApplication}=await import('../src/index.js');const {NishAiError}=await import('../src/nishAiClient.js');
 const dir=await mkdtemp(join(tmpdir(),'resume-chat-'));let app,handler,calls=0;const requests=[],captions=[];
 const env={TELEGRAM_BOT_TOKEN:'fake-bot',TEMPAICHAT_API_TOKEN:'fake-provider',BOT_CHAT_PASSWORD:'fake-pass',BUSINESS_DB_PATH:join(dir,'bot.sqlite'),TELEGRAM_MODE:'webhook',TELEGRAM_WEBHOOK_URL:'https://example.test/hook',TELEGRAM_WEBHOOK_SECRET:'fake_webhook'};
 const start=()=>startApplication(env,{
 telegramFactory:()=>({getMe:async()=>({id:42}),setMyCommands:async()=>{},setWebhook:async()=>{},deleteMessage:async()=>{},sendMessage:async()=>({message_id:1}),editMessageText:async()=>{},sendDocument:async(id,name,buffer,caption)=>captions.push(caption)}),
 aiFactory:()=>({streamChat:async request=>{requests.push(request);calls++;if(calls===1){request.onArtifact({filename:'trees.pdf',mediaType:'application/pdf',encoding:'base64',content:Buffer.from('%PDF-1.4 mock').toString('base64')});return{content:'Trees PDF.'};}if(calls===2){await request.onContent('Partial link inspection, not complete.');throw new NishAiError('Tool budget reached',{code:'TOOL_LIMIT'});}return{content:'Resumed website links inline.'};}}),
 serverFactory:({botHandler})=>{handler=botHandler;return{listen:async()=>{},close:async()=>{}};},
 });
 const update=text=>handler.handleUpdate({message:{...message(1),message_id:1,text}});
 try{
 app=await start();await update('/login fake-pass');await update('Make a trees PDF');assert.deepEqual(captions,['']);
 await update('Fetch links from https://example.com no PDF');await app.shutdown();app=await start();await update('Continue');
 const latest=requests.at(-1).messages.at(-1).content;assert.match(latest,/Resume the latest unfinished request/);assert.match(latest,/Fetch links from https:\/\/example.com no PDF/);assert.match(latest,/Partial link inspection/);
 const recalled=await requests.at(-1).executeTool({name:'recall_chat_memory',args:{limit:5}});assert.equal(recalled.ok,true);assert.match(recalled.content,/Fetch links/);
 }finally{await app?.shutdown();await rm(dir,{recursive:true,force:true});}
});
test('file list has real buttons; callbacks and named delivery enforce authentication and user scope',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'file-buttons-'));let app,reply,extra;const sent=[];
 const env={BOT_CHAT_PASSWORD:'fake-pass',BUSINESS_DB_PATH:join(dir,'bot.sqlite')};
 const telegram={sendDocument:async(chat,name,buffer)=>sent.push({chat,name,body:buffer.toString()})};
 const call=(id,text,command,args='')=>app.handle({message:message(id),text,rawText:text,command,args,send:async(body,options)=>{reply=body;extra=options;}});
 try{
 app=await createBusiness({env,telegram});await call(1,'/login fake-pass','login','fake-pass');await call(2,'/login fake-pass','login','fake-pass');
 const id=await app.savedFiles.save(message(1),{filename:'report.pdf',buffer:Buffer.from('%PDF-1.4 saved')});
 await call(1,'list my files');assert.match(reply,/report.pdf/);assert.equal(extra.reply_markup.inline_keyboard[0][0].callback_data,`file:${id}`);
 await app.close();app=await createBusiness({env,telegram});
 await app.fileCallback({from:{id:1},message:{chat:{id:1,type:'private'}},data:`file:${id}`});assert.equal(sent.length,1);assert.equal(sent[0].name,'report.pdf');
 await assert.rejects(()=>app.fileCallback({from:{id:2},message:{chat:{id:2,type:'private'}},data:`file:${id}`}));
 await assert.rejects(()=>app.fileCallback({from:{id:1},message:{chat:{id:-1,type:'group'}},data:`file:${id}`}));
 await call(1,'send me report.pdf');assert.equal(sent.length,2);
 await assert.rejects(()=>app.sendSavedFile(message(1),{id,userId:2}));
 await call(1,'/logout','logout');await assert.rejects(()=>app.fileCallback({from:{id:1},message:{chat:{id:1,type:'private'}},data:`file:${id}`}));assert.equal(sent.length,2);
 }finally{await app?.close();await rm(dir,{recursive:true,force:true});}
});
test('generated file mention gets a working download button and AI send_saved_file delivers actual saved bytes',async()=>{
 const {startApplication}=await import('../src/index.js');const dir=await mkdtemp(join(tmpdir(),'generated-buttons-'));let app,handler,calls=0;
 const sends=[],keyboards=[],acks=[];
 const env={TELEGRAM_BOT_TOKEN:'fake-bot',TEMPAICHAT_API_TOKEN:'fake-provider',BOT_CHAT_PASSWORD:'fake-pass',BUSINESS_DB_PATH:join(dir,'bot.sqlite'),TELEGRAM_MODE:'webhook',TELEGRAM_WEBHOOK_URL:'https://example.test/hook',TELEGRAM_WEBHOOK_SECRET:'fake_webhook'};
 const start=()=>startApplication(env,{
 telegramFactory:()=>({getMe:async()=>({id:42}),setMyCommands:async()=>{},setWebhook:async()=>{},deleteMessage:async()=>{},answerCallbackQuery:async id=>acks.push(id),sendMessage:async(id,text,options)=>{if(options?.reply_markup)keyboards.push(options.reply_markup);return{message_id:1};},editMessageText:async()=>{},sendDocument:async(id,name,buffer)=>sends.push({id,name,body:buffer.toString()})}),
 aiFactory:()=>({streamChat:async r=>{calls++;if(calls===1){r.onArtifact({filename:'result.pdf',mediaType:'application/pdf',encoding:'base64',content:Buffer.from('%PDF-1.4 generated').toString('base64')});return{content:'Here is **result.pdf**'};}const result=await r.executeTool({name:'send_saved_file',args:{filename:'result.pdf'}});assert.equal(result.ok,true);return{content:'Sent result.pdf.'};}}),
 serverFactory:({botHandler})=>{handler=botHandler;return{listen:async()=>{},close:async()=>{}};},
 });
 const update=text=>handler.handleUpdate({message:{...message(1),message_id:1,text}});
 try{
 app=await start();await update('/login fake-pass');await update('Make a PDF');assert.equal(sends.length,1);
 const button=keyboards.at(-1).inline_keyboard[0][0];assert.match(button.callback_data,/^file:[a-f0-9]{24}$/);
 await app.shutdown();app=await start();await handler.handleUpdate({callback_query:{id:'callback-1',from:{id:1},message:{chat:{id:1,type:'private'}},data:button.callback_data}});assert.equal(sends.length,2);assert.deepEqual(acks,['callback-1']);
 await update('Please return my earlier document');assert.equal(sends.length,3);assert.equal(sends[2].body,'%PDF-1.4 generated');
 }finally{await app?.shutdown();await rm(dir,{recursive:true,force:true});}
});
