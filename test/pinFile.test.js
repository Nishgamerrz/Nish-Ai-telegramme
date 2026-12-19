import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createBusiness} from '../src/business.js';
import {createBotHandler} from '../src/bot.js';
import {createConcurrencyLimiter,createUserRateLimiter} from '../src/rateLimiter.js';
const message=id=>({message_id:1,chat:{id,type:'private'},from:{id}});
test('Neon-compatible selected-source search and pin show only owned verified file buttons, never auto-send bytes',async()=>{
 let snapshot=null,offline=false;const keyboards=[],documents=[],sourceLabels=[];let results;
 const telegram={sendMessage:async(id,text,options)=>{if(options?.reply_markup)keyboards.push(options.reply_markup);return {message_id:1};},editMessageText:async()=>{},sendDocument:async(id,name,buffer)=>documents.push({id,name,text:buffer.toString()})};
 const store={initial:null,mode:'database-1',uncertain:false,warning:'',databases:['AI_Database_1','AI_Database_2'],
  async save(state){snapshot=structuredClone(state);},async close(){},
  async searchDatabaseFiles(label,scope,query,ids){sourceLabels.push(label);if(offline)throw new Error('offline');return snapshot.tables.saved_files.filter(f=>f.scope===scope&&ids.includes(f.id)&&f.filename.includes(query.split(' ')[0])).map(({id,filename})=>({id,filename}));},
  async readDatabaseFile(label,scope,{id}){sourceLabels.push(label);if(offline)throw new Error('offline');return snapshot.tables.saved_files.find(f=>f.scope===scope&&f.id===id)||null;},
 };
 const app=await createBusiness({env:{BOT_CHAT_PASSWORD:'fake-pass'},telegram,storageFactory:async()=>store});let bot;
 try{
  for(const id of [1,2])await app.handle({message:message(id),command:'login',args:'fake-pass',send:async()=>{}});
  const id=await app.savedFiles.save(message(1),{filename:'sales.csv',buffer:Buffer.from('item,total\nTea,25'),files:[{filename:'sales.csv',content:'item,total\nTea,25'}]});
  bot=createBotHandler({config:{streamEditIntervalMs:400},business:app,telegram,rateLimiter:createUserRateLimiter({maxPerMinute:30}),concurrencyLimiter:createConcurrencyLimiter(),aiClient:{streamChat:async args=>{
   const search=await args.executeTool({name:'search_database_files',args:{database:1,query:'sales'}});
   const pinned=await args.executeTool({name:'pin_file',args:{database:1,id}});
   const duplicate=await args.executeTool({name:'pin_file',args:{database:1,filename:'sales.csv'}});
   const otherDb=await args.executeTool({name:'pin_file',args:{database:2,id}});
   const forged=await args.executeTool({name:'pin_file',args:{id,scope:'1:1'}});
   results={search,pinned,duplicate,otherDb,forged};return {content:'Here are the matching files.'};
  }}});
  const update=(user,text)=>bot.handleUpdate({message:{...message(user),text}});
  await update(1,'Find sales in database 1');assert.equal(results.search.ok,true);assert.equal(results.pinned.ok,true);assert.equal(results.duplicate.ok,true);assert.equal(results.otherDb.ok,false);assert.equal(results.forged.ok,false);
  assert.equal(keyboards.length,1);assert.equal(keyboards[0].inline_keyboard[0][0].callback_data,`file:${id}`);assert.equal(documents.length,0);assert.ok(sourceLabels.every(label=>label==='AI_Database_1'));
  const beforeGreeting=results;await update(1,'Hello');assert.equal(results,beforeGreeting);assert.equal(keyboards.length,1);
  await update(2,'Find sales in database 1');assert.equal(results.pinned.ok,false);assert.equal(keyboards.length,1);
  offline=true;await update(1,'Find sales in database 1');assert.equal(results.pinned.ok,false);assert.equal(keyboards.length,1);offline=false;
  await assert.rejects(()=>app.fileCallback({from:{id:2},message:{chat:{id:2,type:'private'}},data:`file:${id}`}));
  await app.fileCallback({from:{id:1},message:{chat:{id:1,type:'private'}},data:`file:${id}`});assert.equal(documents.length,1);assert.match(documents[0].text,/Tea,25/);
  app.savedFiles.remove(message(1),id);await update(1,'Find sales in database 1');assert.equal(results.pinned.ok,false);assert.equal(keyboards.length,1);
 }finally{bot?.close();await app.close();}
});
