import assert from 'node:assert/strict';
import { it } from 'node:test';
import { startApplication } from '../src/index.js';
import { createNishAiClient } from '../src/nishAiClient.js';
import { createLogger } from '../src/logger.js';
import { loadConfig } from '../src/config.js';

const businessFactory=async()=>({handle:async()=>false,context:()=>'',saveTurn(){},pause(){},start(){},close:async()=>{}});
const env = { TELEGRAM_BOT_TOKEN:'fake-bot', TEMPAICHAT_API_TOKEN:'short_ok', VIRTUAL_CLI_API_TOKEN:'fake-cli', CLOUDFLARE_TUNNEL_TOKEN:'fake-tunnel', TELEGRAM_MODE:'webhook', TELEGRAM_WEBHOOK_URL:'https://example.test/telegram/webhook', TELEGRAM_WEBHOOK_SECRET:'fake_webhook' };
it('requires authenticated webhooks, ignores old storage settings and accepts actual short API tokens',()=>{
  assert.throws(()=>loadConfig({...env, TELEGRAM_WEBHOOK_SECRET:''}));
  const c=loadConfig({...env, DATABASE_URL:'postgres://unused', DATA_VOLUME_PATH:'/unused'});
  assert.equal(c.databaseUrls,undefined);assert.equal(c.dataVolumePath,undefined);assert.equal(c.apiToken,'short_ok');
});
it('normal startup starts internal services, ignores tunnel config and shutdown clears RAM',async()=>{
  let serverClosed=false, handler;
  const app=await startApplication(env,{businessFactory,
    telegramFactory:()=>({getMe:async()=>({id:42,username:'testbot'}),setMyCommands:async()=>{},setWebhook:async()=>{}}),
    aiFactory:()=>({}),
    serverFactory:({botHandler})=>{handler=botHandler;return { listen:async()=>{},close:async()=>{serverClosed=true;} };},
  });
  await app.shutdown();assert.equal(serverClosed,true);
  await handler.handleUpdate({message:{from:{id:1},chat:{id:1,type:'private'},text:'no response after shutdown'}});
});
it('startup failures close created services without logging provider secrets',async()=>{
  let closed=false;
  await assert.rejects(()=>startApplication(env,{businessFactory,
    telegramFactory:()=>({getMe:async()=>({id:42}),setMyCommands:async()=>{},setWebhook:async()=>{throw new Error('fake-tunnel private URL');}}),
    aiFactory:()=>({}),serverFactory:()=>({listen:async()=>{},close:async()=>{closed=true;}}),
  }),e=>!e.message.includes('fake-tunnel'));
  assert.equal(closed,true);
});
it('logger redacts configured credentials, authorization and secret keys',()=>{
  const lines=[];
  const sink={log:s=>lines.push(s),warn:s=>lines.push(s),error:s=>lines.push(s)};
  createLogger({sink,secrets:['fake-tunnel','fake-cli']}).warn('fake-tunnel fake-cli',{authorization:'Bearer private',token:'private'});
  assert.doesNotMatch(lines.join(''),/fake-tunnel|fake-cli|Bearer private/);
});
it('tool status is not execution permission; malformed handoffs fail and valid calls use exact callId',async()=>{
  let executed=0;
  const fetchEvents=events=>async()=>new Response(events.map(e=>`data: ${JSON.stringify(e)}\n\n`).join(''),{headers:{'content-type':'text/event-stream'}});
  const client=createNishAiClient({apiUrl:'https://example.test',apiToken:'fake',fetchImpl:fetchEvents([{type:'tool',name:'run_virtual_cli',state:'running'},{type:'done'}])});
  await client.streamChat({messages:[{role:'user',content:'hello'}],executeTool:()=>{executed++;}});
  assert.equal(executed,0);
  const malformed=createNishAiClient({apiUrl:'https://example.test',apiToken:'fake',fetchImpl:fetchEvents([{type:'handoff',calls:'not-array'}])});
  await assert.rejects(()=>malformed.streamChat({messages:[{role:'user',content:'hello'}]}),/invalid tool handoff/);
  let n=0, second;
  const valid=createNishAiClient({apiUrl:'https://example.test',apiToken:'fake',fetchImpl:async(u,o)=>{
    second=JSON.parse(o.body);
    return fetchEvents(++n===1?[{type:'handoff',continuation:[],calls:[{id:'display-1',callId:'actual-1',name:'run_virtual_cli',args:{command:'pwd'}}]}]:[{type:'done'}])();
  }});
  await valid.streamChat({messages:[{role:'user',content:'hello'}],executeTool:()=>{executed++;return{ok:true,content:'/workspace'};}});
  assert.equal(second.clientToolResults[0].id,'actual-1'); assert.equal(executed,1);
});

it('bot-bound session reads the actual Telegram workspace without serializing credentials',async()=>{
  const { createBotHandler }=await import('../src/bot.js');
  const { createWorkspaces,createSessions }=await import('../src/workspace.js');
  const { createVirtualCli }=await import('../src/virtualCli.js');
  const { createUserRateLimiter,createConcurrencyLimiter }=await import('../src/rateLimiter.js');
  const workspaces=createWorkspaces(), sessions=createSessions({token:'fake-cli-secret',allowedIds:new Set(['1'])});
  const cli=createVirtualCli({sessions,workspaces});
  const payloads=[], edited=[]; let n=0;
  const ai=createNishAiClient({apiUrl:'https://example.test',apiToken:'fake-ai-secret',fetchImpl:async(url,o)=>{
    const payload=JSON.parse(o.body);payloads.push(payload);
    const events=++n===1?[{type:'handoff',continuation:[],calls:[{id:'display',callId:'call_1',name:'run_virtual_cli',args:{command:'cat note.txt'}}]}]:[{type:'content',delta:'read successfully'},{type:'done'}];
    return new Response(events.map(e=>`data: ${JSON.stringify(e)}\n\n`).join(''),{headers:{'content-type':'text/event-stream'}});
  }});
  const bot=createBotHandler({config:{virtualCliToken:'fake-cli-secret',streamEditIntervalMs:1000},workspaces,sessions,virtualCli:cli,aiClient:ai,
    rateLimiter:createUserRateLimiter(),concurrencyLimiter:createConcurrencyLimiter(),
    telegram:{downloadFile:async()=>Buffer.from('hello from upload'),sendMessage:async()=>({message_id:1}),editMessageText:async(c,id,t)=>edited.push(t)},
  });
  await bot.handleUpdate({message:{message_id:1,from:{id:1},chat:{id:10,type:'private'},text:'read this file',document:{file_name:'note.txt',file_id:'fake'}}});
  assert.equal(payloads[0].workspaceFiles[0].content,'hello from upload');
  assert.equal(payloads[1].clientToolResults[0].content,'hello from upload');
  assert.doesNotMatch(JSON.stringify(payloads),/fake-cli-secret|fake-ai-secret/);
  assert.match(edited.join('\n'),/Working on the request/);
  assert.doesNotMatch(edited.join('\n'),/run_virtual_cli|hello from upload/);
  bot.close();assert.equal(workspaces.bytes,0);
});
it('AI deadlines replace Thinking, release the chat slot and ignore late callbacks',async()=>{
  const { createBotHandler }=await import('../src/bot.js');
  const { createUserRateLimiter,createConcurrencyLimiter }=await import('../src/rateLimiter.js');
  const edits=[]; let late,calls=0;
  const bot=createBotHandler({config:{requestTotalTimeoutMs:15,streamEditIntervalMs:1},
    rateLimiter:createUserRateLimiter(),concurrencyLimiter:createConcurrencyLimiter(),
    telegram:{sendMessage:async()=>({message_id:1}),editMessageText:async(c,id,text)=>edits.push(text)},
    aiClient:{streamChat:args=>{calls++;late=args.onContent;return new Promise(()=>{});}},
  });
  const update=()=>bot.handleUpdate({message:{message_id:1,from:{id:1},chat:{id:1,type:'private'},text:'Explain trees'}});
  await update();assert.match(edits.at(-1),/too long/);
  const count=edits.length;await late('should not appear');assert.equal(edits.length,count);
  await update();assert.equal(calls,2);bot.close();
});

it('automatically enables the internal CLI without extra env while preserving user isolation',async()=>{
  const minimal = {
    TELEGRAM_BOT_TOKEN:'fake-bot',TEMPAICHAT_API_TOKEN:'short_ok',
    TELEGRAM_MODE:'webhook',TELEGRAM_WEBHOOK_URL:'https://example.test/telegram/webhook',TELEGRAM_WEBHOOK_SECRET:'test_secret',
  };
  const first=loadConfig(minimal),second=loadConfig(minimal);
  assert.equal(first.virtualCliIds,null);
  assert.match(first.virtualCliToken,/^[a-f0-9]{64}$/);
  assert.notEqual(first.virtualCliToken,second.virtualCliToken);
  assert.equal(loadConfig({...minimal,VIRTUAL_CLI_ALLOWED_TELEGRAM_IDS:'1'}).virtualCliIds,null);
  const results=[];let handler;
  const app=await startApplication(minimal,{businessFactory,
    telegramFactory:()=>({getMe:async()=>({id:42}),setMyCommands:async()=>{},setWebhook:async()=>{},
      downloadFile:async()=>Buffer.from('private file'),sendMessage:async()=>({message_id:1}),editMessageText:async()=>{}}),
    serverFactory:({botHandler})=>{handler=botHandler;return{listen:async()=>{},close:async()=>{}};},
    aiFactory:()=>({streamChat:async args=>{
      const pwd=await args.executeTool({name:'run_virtual_cli',args:{command:'pwd'}});
      const read=await args.executeTool({name:'read_workspace_file',args:{path:'private.txt'}});
      results.push({pwd,read});return{content:'completed'};
    }}),
  });
  try {
    await handler.handleUpdate({message:{message_id:1,from:{id:1},chat:{id:10,type:'private'},text:'read',document:{file_id:'fake',file_name:'private.txt'}}});
    await handler.handleUpdate({message:{message_id:2,from:{id:2},chat:{id:10,type:'private'},text:'read'}});
    assert.equal(results[0].pwd.content,'/workspace');assert.equal(results[1].pwd.content,'/workspace');
    assert.equal(results[0].read.content,'private file');assert.equal(results[1].read.ok,false);
  } finally {await app.shutdown();}
});
it('production bot startup fails closed without durable password configuration',async()=>{
 await assert.rejects(()=>startApplication({TELEGRAM_BOT_TOKEN:'fake-bot',TEMPAICHAT_API_TOKEN:'fake-provider'},{telegramFactory:()=>({}),aiFactory:()=>({})}),/BOT_CHAT_PASSWORD/);
});
it('stalled visible progress times out even if upstream never finishes; /cancel frees the slot',async()=>{
 const {createBotHandler}=await import('../src/bot.js');const {createUserRateLimiter,createConcurrencyLimiter}=await import('../src/rateLimiter.js');
 let calls=0;const edits=[];const limiter=createConcurrencyLimiter({maxConcurrent:1});let started;
 const begin=new Promise(r=>{started=r;});
 const bot=createBotHandler({config:{requestIdleTimeoutMs:15,requestTotalTimeoutMs:1000,streamEditIntervalMs:1},rateLimiter:createUserRateLimiter(),concurrencyLimiter:limiter,telegram:{sendMessage:async()=>({message_id:1}),editMessageText:async(c,id,text)=>edits.push(text)},aiClient:{streamChat:async args=>{calls++;await args.onContent('One');started();return new Promise(()=>{});}}});
 const update=text=>bot.handleUpdate({message:{message_id:1,from:{id:1},chat:{id:1,type:'private'},text}});
 try{await update('Explain trees');assert.match(edits.at(-1),/stopped responding/);assert.equal(limiter.activeCount,0);
 const active=update('hello again');await begin;await new Promise(r=>setTimeout(r,2));await update('/cancel');await active;assert.equal(limiter.activeCount,0);assert.equal(calls,2);
 }finally{bot.close();}
});
it('preview transport stalls do not block consuming subsequent model deltas',async()=>{
 const {createBotHandler}=await import('../src/bot.js');const {createUserRateLimiter,createConcurrencyLimiter}=await import('../src/rateLimiter.js');
 let receivedSecond=false;
 const bot=createBotHandler({config:{requestTotalTimeoutMs:30,streamEditIntervalMs:0},rateLimiter:createUserRateLimiter(),concurrencyLimiter:createConcurrencyLimiter(),telegram:{sendMessage:async()=>({message_id:1}),editMessageText:async()=>new Promise(()=>{})},aiClient:{streamChat:async args=>{await args.onContent('One');await args.onContent('One two');receivedSecond=true;return new Promise(()=>{});}}});
 // The task's watchdog frees admission even if a Telegram mock ignores AbortSignal.
 const active=bot.handleUpdate({message:{message_id:1,from:{id:1},chat:{id:1,type:'private'},text:'Explain trees'}});
 await new Promise(r=>setTimeout(r,50));assert.equal(receivedSecond,true);bot.close();
 await active;
});
