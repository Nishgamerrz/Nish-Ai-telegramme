import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createTelegramClient} from '../src/telegramClient.js';
test('Telegram photo transport sends actual multipart image bytes with correct filename/MIME once',async()=>{
 let calls=0;
 const telegram=createTelegramClient({botToken:'fixture',fetchImpl:async(url,options)=>{
  calls++;assert.match(url,/\/sendPhoto$/);assert.equal(options.redirect,'error');const image=options.body.get('photo');assert.equal(image.name,'sunset.png');assert.equal(image.type,'image/png');assert.equal(Buffer.from(await image.arrayBuffer()).toString(),'fixture-png');assert.equal(options.body.get('document'),null);
  return new Response(JSON.stringify({ok:true,result:{message_id:1}}),{status:200});
 }});
 await telegram.sendPhoto(1,'sunset.png',Buffer.from('fixture-png'),'',{mediaType:'image/png'});assert.equal(calls,1);
});
