import {test} from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {readImageText} from '../src/imageReader.js';
import {parseUploadedFileBuffer,MAX_TELEGRAM_FILE_BYTES} from '../src/fileTools.js';
test('local image OCR reads real pixels without any provider key or network download',async()=>{
 const buffer=await sharp(Buffer.from('<svg width="900" height="180"><rect width="100%" height="100%" fill="white"/><text x="30" y="115" font-family="sans-serif" font-size="70" fill="black">INVOICE 12345</text></svg>')).png().toBuffer();
 const text=await readImageText(buffer);assert.match(text,/INVOICE/);assert.match(text,/12345/);
});
test('larger text upload is bounded to extracted workspace text rather than rejected at 256KiB',()=>{
 assert.equal(MAX_TELEGRAM_FILE_BYTES,2097152);const file=parseUploadedFileBuffer({filename:'large.txt',buffer:Buffer.from('readable '.repeat(60000))});assert.equal(file.files[0].content.length,20000);
});
test('Telegram JPG without vision credentials becomes OCR workspace text, not unsupported binary',async()=>{
 const {startApplication}=await import('../src/index.js');let handler,request;const sent=[];
 const jpg=await sharp(Buffer.from('<svg width="900" height="180"><rect width="100%" height="100%" fill="white"/><text x="30" y="115" font-family="sans-serif" font-size="70" fill="black">INVOICE 12345</text></svg>')).jpeg().toBuffer();
 const app=await startApplication({TELEGRAM_BOT_TOKEN:'fake-bot',TEMPAICHAT_API_TOKEN:'fake-provider',BOT_CHAT_PASSWORD:'fake-pass',TELEGRAM_MODE:'webhook',TELEGRAM_WEBHOOK_URL:'https://example.test/hook',TELEGRAM_WEBHOOK_SECRET:'fake_webhook'}, {
 telegramFactory:()=>({getMe:async()=>({id:42}),setMyCommands:async()=>{},setWebhook:async()=>{},downloadFile:async()=>Buffer.from(jpg),deleteMessage:async()=>{},sendMessage:async(id,text)=>{sent.push(text);return{message_id:1};},editMessageText:async(id,mid,text)=>{sent.push(text);}}),
 aiFactory:()=>({streamChat:async r=>{request=r;await r.onToolStatus({tools:[{name:'create_pdf_file',status:'running'}]});return{content:'Invoice text received.'};}}),
 serverFactory:({botHandler})=>{handler=botHandler;return{listen:async()=>{},close:async()=>{}};},
 });
 const message={chat:{id:1,type:'private'},from:{id:1},message_id:10};
 try{
 await handler.handleUpdate({message:{...message,text:'/login fake-pass'}});
 await handler.handleUpdate({message:{...message,document:{file_id:'fake-image',file_name:'invoice.jpg',file_size:300000}}});
 assert.match(request.workspaceFiles[0].content,/INVOICE/);assert.match(request.workspaceFiles[0].content,/12345/);
 assert.equal(sent.some(s=>s.includes('no supported text/vision extraction succeeded')),false);
 const answer=sent.find(s=>s.includes('Thought for'));assert.match(answer,/Thought for/);assert.doesNotMatch(answer,/— running|Thinking…/);assert.match(sent.at(-1),/durable memory could not be saved/);
 assert.match(request.messages.at(-1).content,/can save personal reminders/);
 }finally{await app.shutdown();}
});
