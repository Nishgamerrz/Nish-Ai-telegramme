import assert from "node:assert/strict";
import { it } from "node:test";
import { createBotHandler } from "../src/bot.js";
import { createConcurrencyLimiter, createUserRateLimiter } from "../src/rateLimiter.js";
import { chunkTelegramMessage } from "../src/telegramClient.js";
import { createAppServer } from "../src/server.js";

function harness(streamChat,settings={},dependencies={}) {
  const calls = [], documents = [], sent = [], edits = [];
  const telegram = {
    sendMessage: async (id, text) => { sent.push(text); return { message_id: sent.length }; },
    editMessageText: async (id, mid, text) => edits.push(text),
    downloadFile: async () => Buffer.from('a,b\n1,2'),
    sendDocument: async (id, name, bytes) => documents.push({ name, bytes: Buffer.from(bytes) }),
  };
  const bot = createBotHandler({ config: { streamEditIntervalMs: 400,...settings }, telegram,
    rateLimiter: createUserRateLimiter({ maxPerMinute: 20 }),
    concurrencyLimiter: createConcurrencyLimiter({ maxConcurrent: 2 }),
    botInfo: { id: 42, username: "testbot" },
    liveDataLookup:async()=>{throw new Error('fixture: live data unavailable');},
    weatherLookup:async()=>{throw new Error('fixture: live weather unavailable');},
    ...dependencies,
    aiClient: { streamChat: async args => {
      calls.push(args);
      if(streamChat)return streamChat(args);
      await args.onContent('answer');
      await args.onArtifact({ filename: 'output.pdf', content: Buffer.from('%PDF-1.4').toString('base64'), encoding: 'base64' });
      await args.onArtifact({ filename: 'output.pdf.design.json', content: '{}' });
      return { content: 'answer'.repeat(1000) };
    } },
  });
  const update = (text, extra = {}) => bot.handleUpdate({ message: {
    message_id: 1, from: { id: 11 }, chat: { id: 11, type: 'private' }, text, ...extra,
  } });
  return { bot, calls, documents, sent, edits, update };
}
it('reads uploaded and reply files in memory and sends binary artifacts without sidecars', async () => {
  const h = harness();
  await h.update('Create a PDF from the uploaded CSV', { document: { file_id: 'fake', file_name: 'data.csv', file_size: 7 },
    reply_to_message: { text: 'previous message' }, quote: { text: 'quoted message' } });
  assert.equal(h.calls[0].workspaceFiles[0].content, 'a,b\n1,2');
  assert.match(h.calls[0].messages.at(-1).content, /previous message/);
  assert.match(h.calls[0].messages.at(-1).content, /quoted message/);
  assert.equal(h.documents.length, 1);
  assert.equal(h.documents[0].bytes.toString(), '%PDF-1.4');
  assert.ok([...h.sent, ...h.edits].every(t => t.length <= 4096));
});
it('isolates users, keeps only temporary turns, clears context and ignores group chatter', async () => {
  const h = harness();
  await h.update('one'); await h.update('two');
  assert.equal(h.calls[1].messages.length, 3);
  await h.update('other user', { from: { id: 12 } });
  assert.equal(h.calls[2].messages.length, 1);
  await h.update('/clear'); await h.update('new');
  assert.equal(h.calls[3].messages.length, 1);
  await h.update('chatter', { chat: { id: -1, type: 'group' } });
  assert.equal(h.calls.length, 4);
  await h.update('@testbot explain trees', { chat: { id: -1, type: 'group' } });
  assert.equal(h.calls.length, 5);
});
it('chunks large Unicode replies', () => {
  for (const part of chunkTelegramMessage('hello 😀 '.repeat(3000))) assert.ok(part.length <= 4096);
});
it('health works without a database and webhooks require a secret', async () => {
  let handled = 0;
  const app = createAppServer({ config: { host: '127.0.0.1', port: 0, telegramMode: 'webhook', telegramWebhookSecret: 'test' },
    botHandler: { handleUpdate: async () => handled++ } });
  const address = await app.listen();
  const url = `http://127.0.0.1:${address.port}`;
  try {
    assert.equal((await (await fetch(`${url}/health`)).json()).storage, 'memory-only');
    assert.equal((await fetch(`${url}/telegram/webhook`, { method: 'POST', body: '{}' })).status, 401);
    assert.equal((await fetch(`${url}/telegram/webhook`, { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'test' }, body: '{}' })).status, 200);
    assert.equal(handled, 1);
  } finally { await app.close(); }
});

it('keeps uploaded contents for a follow-up, isolates other users and clears on shutdown', async () => {
  const h = harness();
  await h.update('', { document: { file_id:'fake', file_name:'data.csv' } });
  await h.update('read again');
  assert.equal(h.calls[1].workspaceFiles[0].content, 'a,b\n1,2');
  await h.update('do you see my file?', { from:{ id:12 } });
  assert.deepEqual(h.calls[2].workspaceFiles, []);
  h.bot.close(); await h.update('after shutdown'); assert.equal(h.calls.length, 3);
});
it('reports unsupported uploads instead of claiming they were read', async () => {
  const h = harness();
  await h.update('read', { document:{ file_id:'fake', file_name:'document.pdf' } });
  assert.ok(h.sent.some(t => t.includes('unsupported')));
  assert.deepEqual(h.calls[0].workspaceFiles, []);
  h.bot.close();
});
it('bounds global chat admission across users without saving rejected context',async()=>{
  let calls=0;const sent=[];
  const bot=createBotHandler({config:{globalRateLimit:1},rateLimiter:createUserRateLimiter(),concurrencyLimiter:createConcurrencyLimiter(),
    telegram:{sendMessage:async(c,t)=>{sent.push(t);return{message_id:1};},editMessageText:async()=>{}},
    aiClient:{streamChat:async()=>{calls++;return{content:'ok'};}},
  });
  const update=id=>bot.handleUpdate({message:{message_id:1,from:{id},chat:{id,type:'private'},text:'Explain trees'}});
  await update(1);await update(2);assert.equal(calls,1);assert.match(sent.at(-1),/wait a minute/);bot.close();
});
it('selected database image is reinterpreted from original pixels instead of stale cached OCR',async()=>{
 const {default:sharp}=await import('sharp');const image=await sharp({create:{width:20,height:20,channels:3,background:'red'}}).png().toBuffer();let visionCalls=0,request;
 const bot=createBotHandler({config:{streamEditIntervalMs:400},rateLimiter:createUserRateLimiter({maxPerMinute:20}),concurrencyLimiter:createConcurrencyLimiter({maxConcurrent:1}),
 business:{handle:async()=>false,databases:['AI_Database_1'],getRequest:()=>null,saveRequest:async()=>{},saveTurn:async()=>{},context:()=>'',savedFiles:{list:()=>[],load:()=>[]},loadDatabaseFile:async()=>({id:'a'.repeat(24),database:'AI_Database_1',filename:'photo.png',buffer:Buffer.from(image),files:[{filename:'old.txt',content:'STALE BAD OCR'}]})},
 media:{vision:async buffer=>{assert.ok(buffer.equals(image));visionCalls++;return 'A red square, freshly described from pixels.';}},
 telegram:{sendMessage:async()=>({message_id:1}),editMessageText:async()=>{}},aiClient:{streamChat:async r=>{request=r;return{content:'A red square.'};}},
 });
 try{await bot.handleUpdate({message:{message_id:1,from:{id:1},chat:{id:1,type:'private'},text:'describe photo.png from database 1'}});assert.equal(visionCalls,1);assert.match(request.workspaceFiles[0].content,/red square/);assert.doesNotMatch(request.workspaceFiles[0].content,/STALE BAD OCR/);}finally{bot.close();}
});
it('selected database spreadsheet refreshes old flattened extraction using stored original cells',async()=>{
 const {zip}=await import('./zipFixture.js');let request;
 const bytes=zip([['[Content_Types].xml','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'],['xl/worksheets/sheet1.xml','<worksheet><c r="A1" t="inlineStr"><is><t>Revenue</t></is></c><c r="B1"><v>250</v></c></worksheet>']]);
 const bot=createBotHandler({config:{streamEditIntervalMs:400},rateLimiter:createUserRateLimiter({maxPerMinute:20}),concurrencyLimiter:createConcurrencyLimiter({maxConcurrent:1}),
 business:{handle:async()=>false,databases:['AI_Database_1'],getRequest:()=>null,saveRequest:async()=>{},saveTurn:async()=>{},context:()=>'',savedFiles:{list:()=>[],load:()=>[]},loadDatabaseFile:async()=>({id:'a'.repeat(24),database:'AI_Database_1',filename:'sales.xlsx',buffer:Buffer.from(bytes),files:[{filename:'old.txt',content:'OLD FLAT EXTRACTION'}]})},
 telegram:{sendMessage:async()=>({message_id:1}),editMessageText:async()=>{}},aiClient:{streamChat:async r=>{request=r;return{content:'Revenue is 250.'};}},
 });
 try{await bot.handleUpdate({message:{message_id:1,from:{id:1},chat:{id:1,type:'private'},text:'read sales.xlsx from database 1'}});assert.match(request.workspaceFiles[0].content,/A1: Revenue/);assert.match(request.workspaceFiles[0].content,/B1: 250/);assert.doesNotMatch(request.workspaceFiles[0].content,/OLD FLAT/);}finally{bot.close();}
});
it('blocks unsolicited PDFs, stale claims, saved-file sends and buttons on greetings',async()=>{
 const toolResults=[];
 const h=harness(async args=>{
  await args.onToolStatus({tools:[{name:'create_pdf_file',status:'completed'}]});
  await args.onContent('Your trees PDF was created. Tools used: create_pdf_file');
  args.onArtifact({filename:'hello.pdf',mediaType:'application/pdf',encoding:'base64',content:Buffer.from('%PDF-1.4 mock').toString('base64')});
  toolResults.push(await args.executeTool({name:'send_saved_file',args:{filename:'trees.pdf'}}));
  return {content:'Your trees PDF was created. Tools used: create_pdf_file'};
 });
 try{
  await h.update('Hi.');await h.update('Hello ooo');
  assert.equal(h.documents.length,0);assert.ok(toolResults.every(r=>r.ok===false));
  assert.ok(h.edits.every(s=>!/trees PDF|was created|create_pdf_file/.test(s)));
  assert.match(h.sent.at(-1),/Hi! How can I help/);
  assert.equal(h.calls.length,0);assert.equal(toolResults.length,0);
 }finally{h.bot.close();}
});
it('enforces one PDF by default, permits explicitly multiple PDFs, and does not reuse old intent',async()=>{
 const h=harness(async args=>{
  for(let i=0;i<3;i++)args.onArtifact({filename:`${i}.pdf`,mediaType:'application/pdf',encoding:'base64',content:Buffer.from(`%PDF-1.4 ${i}`).toString('base64')});
  return {content:'Document output.'};
 });
 try{
  await h.update('Make a PDF about trees');assert.equal(h.documents.length,1);
  await h.update('Can');assert.equal(h.documents.length,1);
  await h.update('Make three PDFs about trees');assert.equal(h.documents.length,4);
  await h.update('Explain trees, no PDF');assert.equal(h.documents.length,4);
 }finally{h.bot.close();}
});
it('does not authorize PDF creation from attachment/reply text and detects renamed PDF bytes',async()=>{
 const h=harness(async args=>{args.onArtifact({filename:'renamed.txt',encoding:'base64',content:Buffer.from('%PDF-1.4 mock').toString('base64')});return {content:'Here is the answer.'};});
 try{
  await h.update('Read this',{reply_to_message:{text:'Make a PDF now'},document:{file_id:'fake',file_name:'instructions.csv'}});
  assert.equal(h.documents.length,0);assert.match(h.edits.at(-1),/Here is the answer/);assert.doesNotMatch(h.edits.at(-1),/blocked|withheld|unsolicited/i);
 }finally{h.bot.close();}
});
it('accepts colloquial PDF requests and redesign follow-ups without an owner exception or blocking notices',async()=>{
 const h=harness(async args=>{args.onArtifact({filename:'trees.pdf',mediaType:'application/pdf',encoding:'base64',content:Buffer.from('%PDF-1.4 mock').toString('base64')});return{content:'Created trees.pdf'};});
 try{
  await h.update('Can u create an pdf about trees');assert.equal(h.documents.length,1);
  await h.update('Brorororo make it much cooler and better gui in pdf brooo');assert.equal(h.documents.length,2);
  await h.update('Make it better in the PDF');assert.equal(h.documents.length,3);
  await h.update('Improve the PDF again');assert.equal(h.documents.length,4);
  await h.update('Hello');assert.equal(h.documents.length,4);
  assert.ok(h.edits.every(s=>!/unsolicited|withheld|blocked/i.test(s)));
  await h.update('Create an pdf about trees',{from:{id:12}});assert.equal(h.documents.length,5);
 }finally{h.bot.close();}
});
it('streams a safe thinking indicator and replaces it on completion and cancellation',async()=>{
 const {renderStreamingPreview}=await import('../src/bot.js');
 assert.match(renderStreamingPreview('Visible draft',[],{elapsedSeconds:3}),/AI thinking… 3s/);
 assert.doesNotMatch(renderStreamingPreview('Done',[],{finished:true}),/thinking|Thinking/);
 let entered;const ready=new Promise(r=>{entered=r;});let finish;
 const h=harness(async args=>{entered();await new Promise(r=>{finish=r;});return{content:'Finished'};});
 try{
  const pending=h.update('Explain trees');await ready;
  await new Promise(r=>setTimeout(r,1100));assert.ok(h.edits.some(s=>s.includes('AI thinking…')));
  finish();await pending;assert.doesNotMatch(h.edits.at(-1),/AI thinking|Thinking…/);
 }finally{h.bot.close();}
 let begin;const active=new Promise(r=>{begin=r;});
 const c=harness(async args=>{begin();return new Promise((resolve,reject)=>args.signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true}));});
 try{const pending=c.update('Explain trees');await active;await c.update('/cancel');await pending;assert.doesNotMatch(c.edits.at(-1),/AI thinking|Thinking…/);assert.match(c.edits.at(-1),/cancelled/i);}finally{c.bot.close();}
});
it('uses the actual custom SVG canvas for PDF requests, not a parallel upstream PDF template',async()=>{
 const {PDFDocument}=await import('pdf-lib');
 const h=harness(async args=>{
  args.onArtifact({filename:'old.pdf',mediaType:'application/pdf',encoding:'base64',content:Buffer.from('%PDF-1.4 upstream template').toString('base64')});
  const content='<svg xmlns="http://www.w3.org/2000/svg" width="320" height="480"><defs><linearGradient id="g"><stop stop-color="green"/><stop offset="1" stop-color="lime"/></linearGradient></defs><rect width="320" height="480" fill="url(#g)"/><text x="20" y="60">Trees</text></svg>';
  args.onArtifact({filename:'custom.svg',mediaType:'image/svg+xml',content});
  return{content:'Created custom.svg with a custom tree design.'};
 });
 try{await h.update('Create a custom trees PDF');assert.equal(h.documents.length,1);assert.equal(h.documents[0].name,'custom.pdf');const doc=await PDFDocument.load(h.documents[0].bytes,{updateMetadata:false});assert.deepEqual(doc.getPage(0).getSize(),{width:320,height:480});assert.equal(doc.getCreator(),'');assert.match(h.edits.at(-1),/Attached: custom.pdf/);}finally{h.bot.close();}
});
it('deduplicates same bytes under different filenames and corrects failed rendering claims',async()=>{
 const h=harness(async args=>{for(const filename of ['one.pdf','two.pdf'])args.onArtifact({filename,mediaType:'application/pdf',encoding:'base64',content:Buffer.from('%PDF-1.4 same').toString('base64')});return{content:'Created PDF files.'};});
 try{await h.update('Create two PDFs');assert.equal(h.documents.length,1);}finally{h.bot.close();}
 const bad=harness(async args=>{args.onArtifact({filename:'bad.svg',mediaType:'image/svg+xml',content:'<svg><image href="https://example.com/x.png"/></svg>'});return{content:'Created bad.pdf and delivered it.'};});
 try{await bad.update('Create a PDF');assert.equal(bad.documents.length,0);assert.match(bad.edits.at(-1),/No file delivery is confirmed/);assert.doesNotMatch(bad.edits.at(-1),/Created bad.pdf/);}finally{bad.bot.close();}
});

it('What can u do automatically reconnects once without showing a stalled error',async()=>{
 let attempts=0;
 const h=harness(async args=>{attempts++;if(attempts===1)return new Promise(()=>{});return{content:'I can answer questions and help with files.'};},{requestIdleTimeoutMs:20,requestTotalTimeoutMs:2000});
 try{await h.update('What can u do');assert.equal(attempts,2);assert.match(h.edits.at(-1),/I can answer questions/);assert.ok([...h.sent,...h.edits].every(s=>!/Reply stalled|use \/providers/.test(s)));}finally{h.bot.close();}
});

it('a just-delivered PDF permits an immediate edit but a greeting clears that permission',async()=>{
 const h=harness(async args=>{args.onArtifact({filename:'again.svg',mediaType:'image/svg+xml',content:'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="green"/></svg>'});return{content:'Inline answer.'};});
 try{
  await h.update('Create a PDF about trees');assert.equal(h.documents.length,1);
  await h.update('Make it better');assert.equal(h.documents.length,2);
  await h.update('Hello');assert.equal(h.documents.length,2);
  await h.update('Make it better');assert.equal(h.documents.length,2);
  await h.update('Can u create an pdf about trees');assert.equal(h.documents.length,3);
 }finally{h.bot.close();}
});
it('keeps capability answers on both reported prompts even when unwanted PDF events arrive',async()=>{
 const capabilities='I can answer questions and help with supported documents.\nI can convert SVG to PDF when you ask.\nI never add automatic branding such as "Created by Nish AI".';
 const h=harness(async args=>{
  await args.onToolStatus({tools:[{name:'create_pdf_file',status:'completed'}]});
  args.onArtifact({filename:'unasked.pdf',mediaType:'application/pdf',encoding:'base64',content:Buffer.from('%PDF-1.4 mock').toString('base64')});
  await args.onContent(capabilities);return{content:capabilities};
 });
 try{
  await h.update('Create a PDF about trees');const count=h.documents.length;
  for(const prompt of ['Hello what can you do','Broo what can you doo']){
   await h.update(prompt);assert.equal(h.documents.length,count);
   assert.match(h.edits.at(-1),/I can answer questions/);assert.match(h.edits.at(-1),/SVG to PDF/);
   assert.doesNotMatch(h.edits.at(-1),/What would you like to know or change/);
   assert.equal(h.calls.at(-1).messages.length,1);assert.match(h.calls.at(-1).messages[0].content,/cannot execute JavaScript, Lua/);
  }
 }finally{h.bot.close();}
});
it('curl capability questions are inline and never treated as SVG conversion instructions',async()=>{
 const h=harness(async args=>{
  assert.equal(args.fileOutputRequested,false);
  const denied=await args.executeTool({name:'run_curl',args:{url:'https://example.com'}});assert.equal(denied.ok,false);
  const stale='I am sorry, but I cannot convert the provided text into an SVG to PDF. I need a valid SVG document to perform this conversion.';
  await args.onContent(stale);return{content:stale};
 });
 try{for(const request of ['Can u run curl cmds','Nishgamerrz:\nCan u run curl cmds']){
  await h.update(request);assert.match(h.edits.at(-1),/public HTTPS GET/);assert.match(h.edits.at(-1),/no command has been run yet/i);
  assert.doesNotMatch(h.edits.at(-1),/What would you like to know|need a valid SVG|cannot convert/);assert.equal(h.documents.length,0);assert.equal(h.calls.at(-1).messages.length,1);
 }}finally{h.bot.close();}
});
it('an explicitly requested non-PDF file keeps its file instruction path',async()=>{
 const h=harness(async args=>{assert.equal(args.fileOutputRequested,true);assert.match(args.messages.at(-1).content,/explicitly requests a supported non-PDF file/);args.onArtifact({filename:'data.json',mediaType:'application/json',content:'{"ok":true}'});return{content:'Created data.json'};});
 try{await h.update('Create a JSON file');assert.equal(h.documents.length,1);assert.equal(h.documents[0].name,'data.json');}finally{h.bot.close();}
});
it('standalone weather questions after PDF/curl turns do not replay old tasks or workspace files',async()=>{
 const h=harness(async args=>{
  const current=args.messages.at(-1).content;
  if(/User request:\nCreate a PDF/.test(current))return {content:'Document task finished.'};
  return {content:'I cannot verify a current temperature without a successful live weather lookup.'};
 });
 try{
  await h.update('Create a PDF from the uploaded CSV',{document:{file_id:'fake',file_name:'old.csv',file_size:7}});
  assert.equal(h.calls[0].workspaceFiles.length,1);
  for(const request of ['Can u run curl cmds','What can u do','Can u tell temp in dehli','Broo tell current temp in dehli broro']){
   await h.update(request);const args=h.calls.at(-1);
   assert.equal(args.messages.length,1);assert.deepEqual(args.workspaceFiles,[]);
   assert.doesNotMatch(args.messages[0].content,/old.csv|Document task finished|Create a PDF from|Re-check outcomes/);
   assert.equal(args.fileOutputRequested,false);
  }
  assert.equal(h.documents.length,0);
 }finally{h.bot.close();}
});
it('plain follow-up history never replays file-generation rules and retains useful conversation',async()=>{
 const h=harness(async args=>{args.onArtifact({filename:'data.json',content:'{}'});return{content:'A useful answer.'};});
 try{
  await h.update('Create a JSON file');await h.update('Explain that instead');
  const previous=h.calls[1].messages[0];assert.equal(previous.content,'Create a JSON file');
  assert.doesNotMatch(previous.content,/explicitly requests|artifacts|Telegram converts/);
  assert.equal(h.calls[1].messages[1].content,'A useful answer.\n\nAttached: data.json');
 }finally{h.bot.close();}
});
it('stale SVG conversion errors cannot replace an unrelated weather answer or run PDF tools',async()=>{
 const h=harness(async args=>{
  const result=await args.executeTool({name:'svg_to_pdf',args:{}});assert.equal(result.ok,false);
  const text='The provided file old.jpg.txt is not a valid SVG file. Therefore, I cannot convert it to a PDF. I cannot verify the current temperature in Delhi without a successful live lookup.';
  await args.onContent(text);return{content:text};
 });
 try{
  await h.update('Broo tell current temp in dehli broro');
  assert.match(h.edits.at(-1),/cannot verify the current temperature/);
  assert.doesNotMatch(h.edits.at(-1),/old.jpg|convert|valid SVG|What would you like/);
  assert.equal(h.documents.length,0);
 }finally{h.bot.close();}
});

it('resource pressure defers AI tasks while start and cancellation remain available',async()=>{
 let allowed=false;
 const h=harness(async()=>({content:'Recovered.'}),{}, {resourceBudget:{check:()=>({allowed})}});
 try{
  await h.update('Read the attached file');assert.equal(h.calls.length,0);
  assert.match(h.sent.at(-1),/No new AI\/file task was started/);
  await h.update('/start');assert.equal(h.sent.at(-1),'Hi! How can I help you today!');
  await h.update('/cancel');assert.match(h.sent.at(-1),/Cancelled/);
  allowed=true;await h.update('Explain trees');assert.equal(h.calls.length,1);
 }finally{h.bot.close();}
});
it('weather transient failures get one safe retry and a plain truthful error without API diagnostics',async()=>{
 const {NishAiError}=await import('../src/nishAiClient.js');let count=0;
 const h=harness(async args=>{count++;assert.match(args.messages.at(-1).content,/observation time and source/);throw new NishAiError('Nish AI encountered a temporary upstream issue private-debug',{code:'STREAM_ERROR'});});
 try{
  await h.update('Can u tell current temp of dehli');assert.equal(count,2);
  assert.match(h.edits.at(-1),/No current reading is confirmed/);
  assert.doesNotMatch(h.edits.at(-1),/upstream|private-debug|SVG|megacity/);
 }finally{h.bot.close();}
});
it('unlimited history claims are replaced with bounded truthful file/history capabilities',async()=>{
 const h=harness(async()=>({content:'I can create downloadable Office Open XML spreadsheet files (.xlsx). I can recall all past chats.'}));
 try{await h.update('What can u do');assert.match(h.edits.at(-1),/bounded DOCX and single-sheet XLSX/);assert.match(h.edits.at(-1),/not every past chat/);assert.doesNotMatch(h.edits.at(-1),/I can create downloadable Office/);}finally{h.bot.close();}
});
it('real SSE provider-specific errors cannot bypass weather retry and plain failure handling',async()=>{
 const {createNishAiClient}=await import('../src/nishAiClient.js');let fetches=0;
 const client=createNishAiClient({apiUrl:'https://example.test/api/',apiToken:'fake-token',fetchImpl:async()=>{
  fetches++;return new Response('data: '+JSON.stringify({type:'error',code:'PROVIDER_ERROR',message:'private diagnostics'})+'\n\ndata: {"type":"done"}\n\n',{headers:{'content-type':'text/event-stream'}});
 }});
 const h=harness(args=>client.streamChat(args));
 try{
  await h.update('Hello can u tell the current temp of dehli');
  assert.equal(fetches,2);assert.match(h.edits.at(-1),/No current reading is confirmed/);
  assert.doesNotMatch(h.edits.at(-1),/Nish AI encountered|upstream|private diagnostics/);
 }finally{h.bot.close();}
});
it('explicit server retry delay prevents early requests, stays scoped, and expires',async()=>{
 const {NishAiError}=await import('../src/nishAiClient.js');let clock=1000,fail=true;
 const h=harness(async()=>{if(fail)throw new NishAiError('Please wait 15s',{code:'UPSTREAM_UNAVAILABLE',retryAfterSeconds:15});return {content:'Recovered'};},{},{now:()=>clock});
 try{
  await h.update('Can you tell temp of delhi');assert.equal(h.calls.length,1);
  assert.match(h.edits.at(-1),/Please wait 15s/);
  await h.update('Cc');const count=h.sent.length;await h.update('Cc');await h.update('Ddd');
  assert.equal(h.calls.length,1);assert.equal(h.sent.length,count);assert.match(h.sent.at(-1),/No new AI request was started/);
  await h.update('/start');assert.equal(h.sent.at(-1),'Hi! How can I help you today!');
  fail=false;await h.update('other user',{from:{id:12}});assert.equal(h.calls.length,2);
  clock+=15001;await h.update('What can you do?');assert.equal(h.calls.length,3);assert.match(h.edits.at(-1),/Recovered/);
 }finally{h.bot.close();}
});
it('burst messages during an active reply produce one actionable busy notice and cancel releases the slot',async()=>{
 let started;const ready=new Promise(r=>{started=r;});
 const h=harness(async args=>{started();await new Promise(resolve=>{if(args.signal.aborted)resolve();else args.signal.addEventListener('abort',resolve,{once:true});});return {content:'Stopped'};});
 try{
  const pending=h.update('long task');await ready;
  await h.update('Cxd');await h.update('Ddd');await h.update('Ds');await h.update('Sss');
  assert.equal(h.sent.filter(t=>/reply is still active/.test(t)).length,1);assert.equal(h.calls.length,1);
  await h.update('/cancel');await pending;
  await h.update('/start');assert.equal(h.sent.at(-1),'Hi! How can I help you today!');
 }finally{h.bot.close();}
});
it('real 256 MiB admission budget rejects clearly before starting an AI request',async()=>{
 const {createResourceBudget}=await import('../src/resourceBudget.js');
 const budget=createResourceBudget({env:{},constrainedMemory:()=>256*1048576,memoryUsage:()=>180*1048576,readValue:()=>'',cpuUsage:()=>({user:0,system:0})});
 const h=harness(null,{}, {resourceBudget:budget});
 try{await h.update('Hello');assert.equal(h.calls.length,0);assert.match(h.sent.at(-1),/memory or CPU pressure.*No new AI\/file task was started/);}finally{h.bot.close();}
});
it('unrelated standalone questions do not materialize saved file extractions',async()=>{
 let loads=0;
 const business={handle:async()=>false,context:()=>'',saveRequest:async()=>{},saveTurn:async()=>{},savedFiles:{load:()=>{loads++;return[];},list:()=>[]}};
 const h=harness(async()=>({content:'Answer'}),{}, {business});
 try{await h.update('What is the capital of India?');assert.equal(loads,0);await h.update('Read my uploaded file');assert.equal(loads,1);}finally{h.bot.close();}
});
it('file success is invisible until Telegram delivery resolves, and rejected delivery never confirms success',async()=>{
 for(const succeed of [true,false]){
  const visible=[];let release,started;
  const deliveryStarted=new Promise(r=>{started=r;});
  const delivery=new Promise((resolve,reject)=>{release=()=>succeed?resolve():reject(new Error('delivery failed'));});
  const telegram={sendMessage:async(id,text)=>{visible.push(text);return{message_id:1};},editMessageText:async(id,mid,text)=>visible.push(text),sendDocument:async()=>{started();await delivery;}};
  const h=harness(async args=>{
   await args.onContent('Your PDF is ready. I created and attached your PDF.');
   await args.onToolStatus({tools:[{name:'create_pdf_file',status:'completed'}]});
   args.onArtifact({filename:'proof.pdf',mediaType:'application/pdf',encoding:'base64',content:Buffer.from('%PDF-1.4 fixture').toString('base64')});
   return{content:'Your PDF is ready. I created and attached your PDF.'};
  },{},{telegram});
  try{
   const turn=h.update('Create a PDF');await deliveryStarted;
   assert.ok(visible.every(text=>!/PDF is ready|attached your PDF|create_pdf_file.*completed|Attached:/i.test(text)));
   assert.ok(visible.some(text=>/Delivery is not confirmed/.test(text)));
   release();await turn;
   if(succeed)assert.match(visible.at(-1),/Attached: proof.pdf/);
   else {assert.ok(visible.some(text=>/No file delivery is confirmed/.test(text)));assert.ok(visible.every(text=>!/PDF is ready|attached your PDF|Attached: proof.pdf/.test(text)));}
  }finally{release();h.bot.close();}
 }
});
it('a transient stream failure does not lock out subsequent chat or unrelated questions',async()=>{
 const {NishAiError}=await import('../src/nishAiClient.js');let fail=true;
 const h=harness(async()=>{if(fail)throw new NishAiError('unavailable',{code:'STREAM_ERROR'});return {content:'Recovered'};});
 try{
  await h.update('Almora weather');assert.equal(h.calls.length,2);
  fail=false;await h.update('Again search');assert.equal(h.calls.length,3);assert.match(h.edits.at(-1),/Recovered/);
  await h.update('Moradabad distance from Delhi');assert.equal(h.calls.length,4);
  assert.ok(h.sent.every(text=>!/No new AI request was started/.test(text)));
 }finally{h.bot.close();}
});
it('stale or unverified PDF delivery never authorizes a vague file-edit follow-up',async()=>{
 let clock=0;
 const h=harness(async args=>{args.onArtifact({filename:'test.pdf',mediaType:'application/pdf',encoding:'base64',content:Buffer.from('%PDF-1.4 fixture').toString('base64')});return{content:'Inline response.'};},{},{now:()=>clock});
 try{
  await h.update('Make it better');assert.equal(h.documents.length,0);
  await h.update('Create a PDF');assert.equal(h.documents.length,1);
  clock=300001;await h.update('Make it better');assert.equal(h.documents.length,1);
  await h.update('Create a PDF');assert.equal(h.documents.length,2);
  await h.update('What is the capital of India?');await h.update('Redesign the layout');assert.equal(h.documents.length,2);
 }finally{h.bot.close();}
});
it('greetings and unrelated questions cannot deliver or claim an old PDF even after real PDF delivery',async()=>{
 const h=harness(async args=>{args.onArtifact({filename:'old.pdf',mediaType:'application/pdf',encoding:'base64',content:Buffer.from('%PDF-1.4 fixture').toString('base64')});return{content:'Just created old.pdf.\nI can answer your current question.'};});
 try{
  await h.update('Create a PDF');const count=h.documents.length;
  await h.update('Hi');await h.update('Hello');assert.equal(h.documents.length,count);assert.match(h.sent.at(-1),/Hi! How can I help/);
  for(const prompt of ['Can','What is photosynthesis?']){
   await h.update(prompt);assert.equal(h.documents.length,count);assert.equal(h.calls.at(-1).fileOutputRequested,false);
   assert.doesNotMatch(h.edits.at(-1),/Just created old.pdf/);assert.match(h.edits.at(-1),/current question/);
  }
 }finally{h.bot.close();}
});
it('failed PDF delivery does not establish layout follow-up permission',async()=>{
 const visible=[];
 const telegram={sendMessage:async(id,text)=>{visible.push(text);return{message_id:1};},editMessageText:async(id,mid,text)=>visible.push(text),sendDocument:async()=>{throw new Error('fixture failure');}};
 const h=harness(async args=>{args.onArtifact({filename:'failed.pdf',mediaType:'application/pdf',encoding:'base64',content:Buffer.from('%PDF-1.4 fixture').toString('base64')});return{content:'Your PDF is ready.'};},{},{telegram});
 try{await h.update('Create a PDF');assert.match(visible.join('\n'),/No file delivery is confirmed/);await h.update('Make it better');assert.equal(h.calls.at(-1).fileOutputRequested,false);}finally{h.bot.close();}
});
it('five-page PDF generation silence times out once without retrying generation or blocking the chat',async()=>{
 let attempts=0;
 const h=harness(async args=>{attempts++;await new Promise(resolve=>args.signal.addEventListener('abort',resolve,{once:true}));return {content:'late output'};},{requestIdleTimeoutMs:20,requestTotalTimeoutMs:1000});
 try{
  await h.update('Can you create an pdf about trees 5 pages');
  assert.equal(attempts,1);assert.equal(h.documents.length,0);
  assert.match(h.edits.at(-1),/stopped responding/);assert.doesNotMatch(h.edits.at(-1),/late output/);
  await h.update('/start');assert.equal(h.sent.at(-1),'Hi! How can I help you today!');
 }finally{h.bot.close();}
});
it('exact five-page trees request delivers a genuine five-page PDF, not a parallel one-page SVG',async()=>{
 const {PDFDocument}=await import('pdf-lib');const doc=await PDFDocument.create();for(let i=0;i<5;i++)doc.addPage([300,400]);const bytes=Buffer.from(await doc.save());
 const h=harness(async args=>{
  assert.match(args.messages.at(-1).content,/exactly 5 pages in one PDF/);
  args.onArtifact({filename:'trees.pdf',mediaType:'application/pdf',encoding:'base64',content:bytes.toString('base64')});
  args.onArtifact({filename:'trees.svg',mediaType:'image/svg+xml',content:'<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"><rect width="50" height="50" fill="green"/></svg>'});
  return{content:'Your trees PDF is ready.'};
 });
 try{
  await h.update('Can you create an pdf about trees 5 pages');assert.equal(h.documents.length,1);
  assert.equal((await PDFDocument.load(h.documents[0].bytes)).getPageCount(),5);assert.match(h.edits.at(-1),/Attached: trees.pdf/);
 }finally{h.bot.close();bytes.fill(0);}
});
it('one-page output cannot be claimed or delivered as the requested five-page PDF',async()=>{
 const {PDFDocument}=await import('pdf-lib');const doc=await PDFDocument.create();doc.addPage();const bytes=Buffer.from(await doc.save());
 const h=harness(async args=>{args.onArtifact({filename:'trees.pdf',mediaType:'application/pdf',encoding:'base64',content:bytes.toString('base64')});return{content:'Your 5-page PDF is ready.'};});
 try{
  await h.update('Can you create an pdf about trees 5 pages');assert.equal(h.documents.length,0);
  assert.ok(h.edits.some(t=>/did not match your requested 5 pages/.test(t)));assert.ok(h.edits.every(t=>!/Your 5-page PDF is ready/.test(t)));
 }finally{h.bot.close();bytes.fill(0);}
});
it('five real SVG pages become one five-page PDF attachment instead of being dropped at the fourth artifact',async()=>{
 const {PDFDocument}=await import('pdf-lib');
 const h=harness(async args=>{
  for(let i=1;i<=5;i++)args.onArtifact({filename:`trees_page_${i}.svg`,mediaType:'image/svg+xml',content:`<svg xmlns="http://www.w3.org/2000/svg" width="${200+i}" height="300"><rect width="100%" height="100%" fill="white"/><text x="10" y="50" font-family="Noto Sans">Trees page ${i}</text></svg>`});
  return{content:'Download at sandbox:/invented.pdf. All pages were created.'};
 });
 try{
  await h.update('Can you create an pdf about trees 5 pages');assert.equal(h.documents.length,1);
  const pdf=await PDFDocument.load(h.documents[0].bytes);assert.equal(pdf.getPageCount(),5);
  assert.deepEqual(pdf.getPages().map(page=>page.getWidth()),[201,202,203,204,205]);
  assert.equal(pdf.getCreator(),'');assert.match(h.edits.at(-1),/Combined the SVG pages/);assert.doesNotMatch(h.edits.at(-1),/sandbox:|invented.pdf/);
 }finally{h.bot.close();}
});
it('prose-only and placeholder artifacts never count as delivered PDFs or poison following history',async()=>{
 for(const placeholder of [false,true]){
  let turn=0;
  const h=harness(async args=>{
   if(++turn>1){assert.doesNotMatch(JSON.stringify(args.messages.slice(0,-1)),/sandbox:|already generated|available as a downloadable artifact/);return{content:'No verified earlier PDF exists.'};}
   if(placeholder)args.onArtifact({filename:'trees_five_pages.txt',content:'placeholder for a PDF'});
   return{content:'The 5-page PDF has already generated and is available as a downloadable artifact: sandbox:/trees.pdf'};
  });
  try{
   await h.update('Create a trees PDF 5 pages');assert.equal(h.documents.length,0);
   assert.ok(h.edits.some(text=>/No PDF was delivered|No file delivery is confirmed/.test(text)));
   assert.ok(h.edits.every(text=>!/sandbox:|available as a downloadable artifact/.test(text)));
   await h.update('Explain that');
  }finally{h.bot.close();}
 }
});
it('an explicit custom-extension file is delivered with its real filename and text bytes',async()=>{
 const h=harness(async args=>{assert.equal(args.fileOutputRequested,true);args.onArtifact({filename:'shader.wgsl',content:'// WGSL source\nfn main() {}'});return {content:'Created shader.wgsl.'};});
 try{await h.update('Create shader.wgsl');assert.equal(h.documents.length,1);assert.equal(h.documents[0].name,'shader.wgsl');assert.equal(h.documents[0].bytes.toString(),'// WGSL source\nfn main() {}');}finally{h.bot.close();}
});
it('custom-file prose alone cannot claim completed file delivery',async()=>{
 const h=harness(async()=>({content:'Your shader.wgsl is attached: sandbox:/shader.wgsl'}));
 try{await h.update('Create shader.wgsl');assert.equal(h.documents.length,0);assert.match(h.edits.at(-1),/No requested file was delivered/);assert.doesNotMatch(h.edits.at(-1),/sandbox:/);}finally{h.bot.close();}
});
it('explicit emphatic PDF retry keeps the recent five-page requirement but a new topic does not inherit it',async()=>{
 const h=harness(async()=>({content:'No artifact returned.'}));
 try{
  await h.update('Create a PDF about trees 5 pages');
  await h.update('Brororo giveeeee Pdf fileeeeeee not text');
  assert.equal(h.calls.at(-1).fileOutputRequested,true);assert.match(h.calls.at(-1).messages.at(-1).content,/exactly 5 pages/);
  await h.update('Create a PDF about dogs');assert.doesNotMatch(h.calls.at(-1).messages.at(-1).content,/exactly 5 pages/);
 }finally{h.bot.close();}
});
it('five distinct pages with a reused SVG filename survive intake and identical retransmits do not add pages',async()=>{
 const {PDFDocument}=await import('pdf-lib');
 const h=harness(async args=>{
  for(let i=1;i<=5;i++){
   const artifact={filename:'page.svg',mediaType:'image/svg+xml',content:`<svg xmlns="http://www.w3.org/2000/svg" width="${100+i}" height="100"><text x="5" y="40">Page ${i}</text></svg>`};
   args.onArtifact(artifact);args.onArtifact(artifact);
  }
  return{content:'Pages prepared.'};
 });
 try{
  await h.update('Create a PDF about trees 5 pages');assert.equal(h.documents.length,1);
  const pdf=await PDFDocument.load(h.documents[0].bytes);assert.equal(pdf.getPageCount(),5);
  assert.deepEqual(pdf.getPages().map(p=>p.getWidth()),[101,102,103,104,105]);
 }finally{h.bot.close();}
});
it('invalid preferred SVG cannot discard an available valid PDF fallback',async()=>{
 const {PDFDocument}=await import('pdf-lib');const pdf=await PDFDocument.create();pdf.addPage();const bytes=Buffer.from(await pdf.save());
 for(const svgFirst of [true,false]){
  const h=harness(async args=>{
   const native={filename:'fallback.pdf',mediaType:'application/pdf',encoding:'base64',content:bytes.toString('base64')};
   const unsafe={filename:'preferred.svg',mediaType:'image/svg+xml',content:'<svg><image href="https://example.com/private.png"/></svg>'};
   for(const artifact of svgFirst?[unsafe,native]:[native,unsafe])args.onArtifact(artifact);
   return{content:'PDF prepared.'};
  });
  try{await h.update('Create a PDF about trees');assert.equal(h.documents.length,1);assert.equal(h.documents[0].name,'fallback.pdf');assert.match(h.edits.at(-1),/Attached: fallback.pdf/);}finally{h.bot.close();}
 }
 bytes.fill(0);
});
it('no-file instructions and explanatory custom-extension questions suppress artifact delivery',async()=>{
 const h=harness(async args=>{
  assert.equal(args.fileOutputRequested,false);
  for(const artifact of [{filename:'demo.json',content:'{}'},{filename:'demo.svg',content:'<svg width="30" height="30"/>'},{filename:'demo.pdf',mediaType:'application/pdf',encoding:'base64',content:Buffer.from('%PDF-1.4').toString('base64')}])args.onArtifact(artifact);
  return{content:'Here is an inline explanation.'};
 });
 try{
  for(const text of ['Explain how to create a JSON file','Bro explain how to create an SVG','Create a JSON example, no files','Create a PDF, inline only']){
   await h.update(text);assert.equal(h.documents.length,0);assert.match(h.edits.at(-1),/inline explanation/);
  }
 }finally{h.bot.close();}
});
it('successful saved-PDF tool delivery counts as delivery even when no new artifact is generated',async()=>{
 let sends=0;
 const business={handle:async()=>false,context:()=>'',saveRequest:async()=>{},saveTurn:async()=>{},savedFiles:{load:()=>[],list:()=>[]},sendSavedFile:async(message,args,options)=>{
  assert.equal(options.expectedPages,5);sends++;return{ok:true,content:'Sent trees.pdf',delivery:{filename:'trees.pdf',mediaType:'application/pdf',pageCount:5}};
 }};
 const h=harness(async args=>{const sent=await args.executeTool({name:'send_saved_file',args:{filename:'trees.pdf'}});assert.equal(sent.ok,true);return{content:'Sent the saved PDF.'};},{},{business});
 try{await h.update('Give me a PDF 5 pages');assert.equal(sends,1);assert.equal(h.documents.length,0);assert.match(h.edits.at(-1),/Attached: trees.pdf/);assert.doesNotMatch(h.edits.at(-1),/No PDF was delivered/);}finally{h.bot.close();}
});
it('failed saved-PDF tool delivery never produces a delivery confirmation',async()=>{
 const business={handle:async()=>false,context:()=>'',saveRequest:async()=>{},saveTurn:async()=>{},savedFiles:{load:()=>[],list:()=>[]},sendSavedFile:async()=>{throw new Error('fixture failure');}};
 const h=harness(async args=>{const result=await args.executeTool({name:'send_saved_file',args:{filename:'trees.pdf'}});assert.equal(result.ok,false);return{content:'Your PDF was delivered.'};},{},{business});
 try{await h.update('Give me a PDF file');assert.match(h.edits.at(-1),/No PDF was delivered/);assert.doesNotMatch(h.edits.at(-1),/Attached:|Your PDF was delivered/);}finally{h.bot.close();}
});
it('actual client SSE create_text_file handoff delivers Markdown bytes instead of falling into browser-tool failure',async()=>{
 const {createNishAiClient}=await import('../src/nishAiClient.js');let rounds=0;
 const client=createNishAiClient({apiUrl:'https://example.test/api/',apiToken:'fixture',fetchImpl:async(url,init)=>{
  const payload=JSON.parse(init.body);rounds++;
  if(rounds===1)return new Response('data: '+JSON.stringify({type:'handoff',continuation:[{role:'assistant',content:'create requested file'}],calls:[{callId:'md1',name:'create_text_file',args:{filename:'trees.md',content:'# Trees\n\nTrees have roots, trunks and leaves.'}}]})+'\n\n',{headers:{'content-type':'text/event-stream'}});
  assert.equal(payload.clientToolResults[0].ok,true);assert.match(payload.clientToolResults[0].content,/delivery.*pending/);
  return new Response('data: {"type":"content","delta":"Created trees.md."}\n\ndata: {"type":"done"}\n\n',{headers:{'content-type':'text/event-stream'}});
 }});
 const h=harness(args=>client.streamChat(args));
 try{await h.update('Can you create an md file markdown file about trees');assert.equal(rounds,2);assert.equal(h.documents.length,1);assert.equal(h.documents[0].name,'trees.md');assert.match(h.documents[0].bytes.toString(),/^# Trees/);assert.match(h.edits.at(-1),/Attached: trees.md/);}finally{h.bot.close();}
});
it('actual client SVG handoffs create five real page artifacts and deliver a five-page PDF',async()=>{
 const {createNishAiClient}=await import('../src/nishAiClient.js');const {PDFDocument}=await import('pdf-lib');let rounds=0;
 const client=createNishAiClient({apiUrl:'https://example.test/api/',apiToken:'fixture',fetchImpl:async()=>{
  rounds++;
  const event=rounds===1?{type:'handoff',continuation:[{role:'assistant',content:'make five pages'}],calls:Array.from({length:5},(_,i)=>({callId:`svg${i}`,name:'create_svg_image',args:{filename:'page.svg',svg:`<svg xmlns="http://www.w3.org/2000/svg" width="${100+i}" height="200"><text x="5" y="30">Trees ${i+1}</text></svg>`}}))}:{type:'done'};
  return new Response('data: '+JSON.stringify(event)+'\n\n',{headers:{'content-type':'text/event-stream'}});
 }});
 const h=harness(args=>client.streamChat(args));
 try{await h.update('Create a PDF about trees 5 pages');assert.equal(rounds,1);assert.equal(h.documents.length,1);assert.equal((await PDFDocument.load(h.documents[0].bytes)).getPageCount(),5);assert.match(h.edits.at(-1),/Attached:/);}finally{h.bot.close();}
});
it('no-file turns cannot execute local file handoffs even when the API suggests them',async()=>{
 const {createNishAiClient}=await import('../src/nishAiClient.js');let rounds=0,executions=0;
 const client=createNishAiClient({apiUrl:'https://example.test/api/',apiToken:'fixture',fetchImpl:async(url,init)=>{
  rounds++;
  if(rounds===1)return new Response('data: '+JSON.stringify({type:'handoff',continuation:[{role:'assistant',content:'not authorized'}],calls:[{callId:'bad',name:'create_text_file',args:{filename:'unasked.md',content:'not requested'}}]})+'\n\n',{headers:{'content-type':'text/event-stream'}});
  assert.equal(JSON.parse(init.body).clientToolResults[0].ok,false);
  return new Response('data: {"type":"done"}\n\n',{headers:{'content-type':'text/event-stream'}});
 }});
 await client.streamChat({messages:[{role:'user',content:'Hello'}],executeTool:async()=>{executions++;return{ok:true};}});
 assert.equal(executions,0);
});
it('a failed narration continuation does not discard a real requested Markdown artifact',async()=>{
 const {createNishAiClient}=await import('../src/nishAiClient.js');let rounds=0;
 const client=createNishAiClient({apiUrl:'https://example.test/api/',apiToken:'fixture',fetchImpl:async()=>{
  rounds++;
  const event=rounds===1?{type:'handoff',continuation:[{role:'assistant',content:'write requested file'}],calls:[{callId:'md',name:'create_text_file',args:{filename:'trees.md',content:'# Trees\nRoots, trunks, branches and leaves.'}}]}:{type:'error',code:'PROVIDER_FAILED',message:'private diagnostic'};
  return new Response('data: '+JSON.stringify(event)+'\n\n',{headers:{'content-type':'text/event-stream'}});
 }});
 const h=harness(args=>client.streamChat(args));
 try{
  await h.update('Create an md file about trees');assert.equal(rounds,2);assert.equal(h.documents.length,1);
  assert.match(h.edits.at(-1),/Attached: trees.md/);assert.doesNotMatch(h.edits.at(-1),/temporarily unavailable|private diagnostic/);
 }finally{h.bot.close();}
});
it('failed stream with incomplete PDF artifacts still cannot deliver a partial five-page document',async()=>{
 const {NishAiError}=await import('../src/nishAiClient.js');
 const h=harness(async args=>{args.onArtifact({filename:'partial.svg',content:'<svg width="100" height="100"><text x="5" y="50">Only one page</text></svg>',mediaType:'image/svg+xml'});throw new NishAiError('Please wait 15s',{code:'UPSTREAM_UNAVAILABLE',retryAfterSeconds:15});});
 try{await h.update('Create a PDF about trees 5 pages');assert.equal(h.documents.length,0);assert.match(h.edits.at(-1),/did not match your requested 5 pages/);}finally{h.bot.close();}
});
it('bounded DOCX and XLSX client tools deliver actual validated binary documents',async()=>{
 for(const [prompt,name,args] of [
  ['Create a DOCX file about trees','create_docx_file',{filename:'trees.docx',title:'Trees',paragraphs:['Trees have roots, trunks and leaves.']}],
  ['Create an XLSX spreadsheet of trees','create_xlsx_file',{filename:'trees.xlsx',rows:[['Tree','Count'],['Oak',2]]}],
 ]){
  const h=harness(async request=>{const result=await request.executeTool({name,args});assert.equal(result.ok,true);return{content:'Document prepared.'};});
  try{await h.update(prompt);assert.equal(h.documents.length,1);assert.equal(h.documents[0].bytes.subarray(0,4).toString('hex'),'504b0304');assert.match(h.edits.at(-1),/Attached: trees\.(docx|xlsx)/);}finally{h.bot.close();}
 }
});
it('PPTX ODT and EPUB client tools produce validated downloadable package bytes',async()=>{
 const formats=[['PPTX','create_pptx_file',{filename:'trees.pptx',slides:[{title:'Trees',body:'Trees have roots and leaves.'}]}],['ODT','create_odt_file',{filename:'trees.odt',title:'Trees',paragraphs:['Trees have roots and leaves.']}],['EPUB','create_epub_file',{filename:'trees.epub',title:'Trees',chapters:[{title:'Roots',paragraphs:['Roots anchor trees.']}]}]];
 for(const [format,name,args] of formats){
  const h=harness(async request=>{assert.equal((await request.executeTool({name,args})).ok,true);return{content:'Document prepared.'};});
  try{await h.update(`Create a ${format} file about trees`);assert.equal(h.documents.length,1);assert.equal(h.documents[0].name,args.filename);assert.equal(h.documents[0].bytes.subarray(0,4).toString('hex'),'504b0304');}finally{h.bot.close();}
 }
});
it('client-owned search_web supplies fetched evidence to chat with a three-search bound and safe failures',async()=>{
 let searches=0;
 const h=harness(async args=>{
  for(let i=0;i<4;i++){
   const result=await args.executeTool({name:'search_web',args:{query:'tree biology',limit:2}});
   assert.equal(result.ok,i<3);if(result.ok){const evidence=JSON.parse(result.content);assert.equal(evidence.results[0].url,'https://example.org/trees');}
  }
  return{content:'According to the fetched source: https://example.org/trees'};
 },{},{webSearch:async(args,{signal})=>{assert.equal(args.query,'tree biology');assert.equal(signal.aborted,false);searches++;return{untrusted:true,results:[{url:'https://example.org/trees',title:'Trees',snippet:'Evidence'}]};}});
 try{await h.update('Search the web for tree biology');assert.equal(searches,3);assert.match(h.edits.at(-1),/https:\/\/example.org\/trees/);}finally{h.bot.close();}
});
it('read-only search and distance queries recover once before output, but ambiguous and file requests do not',async()=>{
 const {NishAiError}=await import('../src/nishAiClient.js');
 for(const [text,expected] of [['Search the web for Almora weather',2],['Moradabad distance from Delhi',2],['Again',1],['Create a PDF about latest Delhi news',1]]){
  const h=harness(async()=>{throw new NishAiError('unavailable',{code:'STREAM_ERROR'});});
  try{await h.update(text);assert.equal(h.calls.length,expected,text);}finally{h.bot.close();}
 }
});
it('rate-limit Retry-After is enforced without an automatic retry',async()=>{
 const {NishAiError}=await import('../src/nishAiClient.js');let clock=0,fail=true;
 const h=harness(async()=>{if(fail)throw new NishAiError('Please wait 30s before retrying.',{code:'RATE_LIMITED',status:429,retryAfterSeconds:30});return {content:'Available again'};},{},{now:()=>clock});
 try{
  await h.update('Almora weather');assert.equal(h.calls.length,1);assert.match(h.edits.at(-1),/30s/);
  await h.update('Again');assert.equal(h.calls.length,1);assert.match(h.sent.at(-1),/30 seconds/);
  clock=30001;fail=false;await h.update('What can you do?');assert.equal(h.calls.length,2);assert.match(h.edits.at(-1),/Available again/);
 }finally{h.bot.close();}
});
it('a failed full PDF assembly emits one failure notice, not repeated page conversions and duplicate warnings',async()=>{
 const {resourceBudget}=await import('../src/resourceBudget.js');const original=resourceBudget.check;let checks=0;
 const h=harness(async args=>{
  for(let i=0;i<5;i++)args.onArtifact({filename:`trees_${i}.svg`,mediaType:'image/svg+xml',content:`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><text x="10" y="30">Trees ${i}</text></svg>`});
  resourceBudget.check=()=>{checks++;return {allowed:false,reason:'cpu'};};
  return {content:'Created five pages'};
 },{},{resourceBudget:{check:()=>({allowed:true})}});
 try{await h.update('Can u create an pdf about trees 5 pages good gui');assert.equal(h.documents.length,0);assert.equal(checks,1);assert.match(h.edits.at(-1),/No file delivery is confirmed/);assert.equal(h.sent.filter(t=>/Some returned files/.test(t)).length,0);}
 finally{resourceBudget.check=original;h.bot.close();}
});
it('Delhi temperature and short scoped followups use actual client weather evidence without needing AI search',async()=>{
 const places=[];const h=harness(()=>{throw new Error('AI should not be required');},{},{weatherLookup:async place=>{places.push(place);return {place:'Delhi, India',temperature:21,feelsLike:20,observedAt:'2026-12-14T12:00:00Z',source:'https://api.open-meteo.com/v1/forecast?fixture=1'};}});
 try{
  await h.update('Tell dehli temp');assert.equal(h.calls.length,0);assert.match(h.sent.at(-1),/21 °C/);assert.match(h.sent.at(-1),/model conditions/);
  await h.update('Broo tell tempp');assert.deepEqual(places,['Delhi','Delhi']);
  await h.update('Broo tell tempp',{from:{id:12}});assert.equal(places.length,2);
 }finally{h.bot.close();}
});
it('cancelled live weather cannot send a late reading or start an AI fallback',async()=>{
 let ready;const started=new Promise(r=>ready=r);
 const h=harness(()=>{throw new Error('no fallback after cancel');},{},{weatherLookup:async(_place,{signal})=>{ready();await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));return {place:'Delhi',temperature:99,feelsLike:99,observedAt:'fixture',source:'fixture'};}});
 try{const pending=h.update('Tell dehli temp');await started;await h.update('/cancel');await pending;assert.equal(h.calls.length,0);assert.ok(h.sent.every(text=>!/99 °C/.test(text)));}finally{h.bot.close();}
});
it('simple location/time/FX/AQI questions omit source links while retaining retrieval times',async()=>{
 const lookups=[];
 const h=harness(()=>{throw new Error('direct data needs no AI');},{},{liveDataLookup:async call=>{lookups.push(call);return {summary:'Fixture verified result',retrievedAt:'2026-12-14T12:15:00Z',source:'https://example.test/source'};}});
 try{
  for(const query of ['Where is Delhi?','Time in Delhi','100 USD to INR','AQI in Delhi']){await h.update(query);assert.match(h.sent.at(-1),/Retrieved: 2026-12-14/);assert.doesNotMatch(h.sent.at(-1),/https?:|Source:/);}
  assert.equal(h.calls.length,0);assert.deepEqual(lookups.map(c=>c.name),['get_place_location','get_local_time','get_exchange_rate','get_air_quality']);
 }finally{h.bot.close();}
});
it('live-data handoffs share a bounded turn quota, return evidence, and never claim failed lookups succeeded',async()=>{
 let lookups=0;
 const h=harness(async args=>{
  for(let i=0;i<5;i++){
   const result=await args.executeTool({name:'get_place_location',args:{place:'Delhi'}});
   assert.equal(result.ok,i<4);if(result.ok)assert.equal(JSON.parse(result.content).summary,'Resolved public place');
  }
  return {content:'Evidence returned; fifth lookup was not started.'};
 },{},{liveDataLookup:async()=>{lookups++;return {summary:'Resolved public place',retrievedAt:'fixture'};}});
 try{await h.update('Compare several public places');assert.equal(lookups,4);assert.match(h.edits.at(-1),/fifth lookup/);}finally{h.bot.close();}
});
it('live-data source failure can fall back honestly; cancellation blocks late direct data',async()=>{
 const failed=harness(async args=>{assert.match(args.messages.at(-1).content,/No current value is verified/);return {content:'The current value could not be verified.'};});
 try{await failed.update('AQI in Delhi');assert.equal(failed.calls.length,1);assert.match(failed.edits.at(-1),/could not be verified/);}finally{failed.bot.close();}
 let ready;const started=new Promise(r=>ready=r);
 const cancelled=harness(()=>{throw new Error('no AI after cancellation');},{},{liveDataLookup:async(_call,{signal})=>{ready();await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));return {summary:'LATE RESULT',retrievedAt:'fixture'};}});
 try{const pending=cancelled.update('Where is Delhi');await started;await cancelled.update('/cancel');await pending;assert.equal(cancelled.calls.length,0);assert.ok(cancelled.sent.every(t=>!/LATE RESULT/.test(t)));}finally{cancelled.bot.close();}
});
it('recognized weather fallback suppresses source labels/links but keeps values and uncertainty',async()=>{
 const h=harness(async()=>({content:'Delhi: 18 °C. Model estimate, not a station measurement.\nSource: Provider https://example.test/reading'}));
 try{await h.update('Tell dehli temp');assert.match(h.edits.at(-1),/18 °C/);assert.match(h.edits.at(-1),/Model estimate/);assert.doesNotMatch(h.edits.at(-1),/Source:|https?:/);}finally{h.bot.close();}
});
it('explicit source requests and unrelated answers are not subject to live-source filtering',async()=>{
 const h=harness(async()=>({content:'Evidence link: https://example.test/page\nSource: Example'}));
 try{
  for(const text of ['Tell Delhi temp with sources','Can you tell about Nish Productions']){await h.update(text);assert.match(h.edits.at(-1),/https:\/\/example.test\/page/);assert.match(h.edits.at(-1),/Source: Example/);}
 }finally{h.bot.close();}
});
it('all retained standalone topics and direct weather prompts appear in paged recall without another AI call',async()=>{
 const h=harness(async()=>({content:'Answered'}),{},{weatherLookup:async()=>({place:'Delhi',temperature:18,feelsLike:17,observedAt:'fixture',source:'fixture'})});
 try{
  await h.update('Tell dehli temp');await h.update('Can you tell about Nish Productions');
  for(let i=0;i<10;i++)await h.update(`What is topic number ${i}?`);
  const calls=h.calls.length;await h.update('What did I said in this chat tell everything');
  assert.equal(h.calls.length,calls);const listed=h.sent.join('\n');assert.match(listed,/Tell dehli temp/);assert.match(listed,/Can you tell about Nish Productions/);assert.match(listed,/12 retained turns/);assert.match(listed,/Show chat history page 2/);
  await h.update('Show chat history page 2');assert.match(h.sent.at(-1),/topic number 9/);
  await h.update('What did I say in this chat?',{from:{id:12}});assert.match(h.sent.at(-1),/0 retained turns/);assert.doesNotMatch(h.sent.at(-1),/Nish Productions/);
  await h.update('/clear');await h.update('What did I say in this chat?');assert.match(h.sent.at(-1),/0 retained turns/);
 }finally{h.bot.close();}
});
it('explicit recall prefers authorized saved archive and does not replay archived requests as tools',async()=>{
 const h=harness(()=>{throw new Error('no model execution for recall');},{},{business:{handle:async()=>false,historyPage:(_message,page)=>({rows:page===1?[{prompt:'Create a PDF about trees',state:'completed'}]:[],total:1,hasMore:false,temporary:false})}});
 try{await h.update('What did I say in this chat?');assert.match(h.sent.at(-1),/Create a PDF about trees/);assert.match(h.sent.at(-1),/Authorized saved archive/);assert.equal(h.calls.length,0);assert.equal(h.documents.length,0);}finally{h.bot.close();}
});
it('detailed five-page trees request sends one genuine PDF above the former single-page output cap',async()=>{
 const {detailedSvgPage}=await import('./fixtures/detailedSvg.js');const {PDFDocument}=await import('pdf-lib');
 const h=harness(async args=>{for(let i=0;i<5;i++){const page=detailedSvgPage(i);args.onArtifact({filename:page.filename,mediaType:page.mediaType,content:page.buffer.toString()});page.buffer.fill(0);}return {content:'Five designed pages returned.'};});
 try{await h.update('Create an pdf 5 pages about trees good gui with many things about trees');assert.equal(h.documents.length,1);assert.ok(h.documents[0].bytes.length>900000);assert.equal((await PDFDocument.load(h.documents[0].bytes)).getPageCount(),5);assert.match(h.edits.at(-1),/Attached:/);assert.doesNotMatch(h.edits.at(-1),/could not be rendered/);}finally{h.bot.close();}
});
it('joined currentweather reaches direct weather lookup and does not rely on an AI claim',async()=>{
 const h=harness(()=>{throw new Error('AI should not be called');},{},{weatherLookup:async place=>{assert.equal(place,'Delhi');return {place:'Delhi',temperature:18,feelsLike:17,observedAt:'fixture',source:'fixture'};}});
 try{await h.update('Can you tell the currentweather of dehli');assert.equal(h.calls.length,0);assert.match(h.sent.at(-1),/18 °C/);}finally{h.bot.close();}
});
it('complete five-page SVG set stops a stalled narration stream and delivers without replaying generation',async()=>{
 const {PDFDocument}=await import('pdf-lib');let calls=0,aborted=false;
 const h=harness(async args=>{
  calls++;args.signal.addEventListener('abort',()=>{aborted=true;},{once:true});
  for(let i=0;i<5;i++)args.onArtifact({filename:`page${i}.svg`,mediaType:'image/svg+xml',content:`<svg xmlns="http://www.w3.org/2000/svg" width="150" height="200"><text x="5" y="30">Trees ${i}</text></svg>`});
  return new Promise(()=>{});
 },{requestTotalTimeoutMs:5000,requestIdleTimeoutMs:4000});
 try{await h.update('Create a PDF 5 pages about trees good gui');assert.equal(calls,1);assert.equal(aborted,true);assert.equal(h.documents.length,1);assert.equal((await PDFDocument.load(h.documents[0].bytes)).getPageCount(),5);assert.match(h.edits.at(-1),/Attached:/);assert.doesNotMatch(h.edits.at(-1),/too long|cancelled/);}finally{h.bot.close();}
});
it('file generation reserves a bounded part of the total deadline for validation and delivery',async()=>{
 const {fileGenerationTimeoutMs}=await import('../src/bot.js');
 assert.equal(fileGenerationTimeoutMs({requestTotalTimeoutMs:180000}),150000);
 assert.equal(fileGenerationTimeoutMs({requestTotalTimeoutMs:5000}),4000);
 assert.equal(fileGenerationTimeoutMs({requestTotalTimeoutMs:300000}),270000);
 const {PDFDocument}=await import('pdf-lib');const doc=await PDFDocument.create();doc.addPage();const pdf=Buffer.from(await doc.save());
 const h=harness(async args=>{args.onArtifact({filename:'trees.pdf',mediaType:'application/pdf',encoding:'base64',content:pdf.toString('base64')});return new Promise(()=>{});},{requestTotalTimeoutMs:2000,requestIdleTimeoutMs:2000});
 try{await h.update('Create a PDF about trees 1 page');assert.equal(h.documents.length,1);assert.match(h.edits.at(-1),/Attached: trees.pdf/);}finally{pdf.fill(0);h.bot.close();}
});
it('unsafe or incomplete page sets cannot trigger complete-page early success',async()=>{
 let completeSignal;
 const h=harness(async args=>{
  completeSignal=args.signal;
  for(let i=0;i<4;i++)args.onArtifact({filename:`page${i}.svg`,mediaType:'image/svg+xml',content:`<svg width="150" height="200"><text x="5" y="30">Trees ${i}</text></svg>`});
  args.onArtifact({filename:'unsafe.svg',mediaType:'image/svg+xml',content:'<svg><image href="https://example.test/external.png"/></svg>'});
  assert.equal(args.signal.aborted,false);return {content:'An incomplete set is not a completed PDF.'};
 });
 try{await h.update('Create a PDF about trees 5 pages');assert.ok(completeSignal);assert.equal(h.documents.length,0);assert.doesNotMatch(h.edits.at(-1),/delivery completed|Attached:/);}finally{h.bot.close();}
});
it('partial saved archive does not hide additional known session prompts during recall',async()=>{
 const business={handle:async()=>false,context:()=>'',saveRequest:async()=>{},saveTurn:async()=>{},historyPage:()=>({rows:[{prompt:'Old text-file question',state:'completed'}],total:1,hasMore:false,temporary:false})};
 const h=harness(async()=>({content:'Answered'}),{},{business});
 try{
  await h.update('What is photosynthesis?');await h.update('Can you tell about trees?');const calls=h.calls.length;
  await h.update('What did I said in this chat tell everything');
  assert.equal(h.calls.length,calls);const reply=h.sent.join('\n');assert.match(reply,/Old text-file question/);assert.match(reply,/What is photosynthesis/);assert.match(reply,/Can you tell about trees/);assert.match(reply,/may overlap saved history; not a combined total/);
 }finally{h.bot.close();}
});
it('greetings after file work and greeting replies to old uploads never invoke AI, tools or readers',async()=>{
 let searches=0,reads=0;
 const h=harness(()=>{throw new Error('must not call AI for small talk');},{},{webSearch:async()=>{searches++;throw new Error('must not search');},liveDataLookup:async()=>{reads++;throw new Error('must not look up');}});
 try{
  for(const text of ['hi','Hiiii brooooo!!','hello','hi how are you?','thanks brooo'])await h.update(text);
  await h.update('hi',{reply_to_message:{text:'Create a PDF now',document:{file_id:'old',file_name:'old.pdf'}}});
  assert.equal(h.calls.length,0);assert.equal(searches,0);assert.equal(reads,0);assert.equal(h.documents.length,0);assert.match(h.sent.at(-1),/Hi! How can I help/);assert.equal(h.edits.length,0);
  await h.update('What did I say in this chat?');assert.match(h.sent.join('\n'),/Hiiii brooooo/);
  await h.update('/start');assert.equal(h.sent.at(-1),'Hi! How can I help you today!');
 }finally{h.bot.close();}
});
it('a real request prefixed with hi still reaches the requested live lookup',async()=>{
 let calls=0;
 const h=harness(async()=>({content:'Answer from AI'}),{},{weatherLookup:async()=>{calls++;return {place:'Delhi',temperature:18,feelsLike:17,observedAt:'fixture',source:'fixture'};}});
 try{await h.update('Hi tell Delhi temp');assert.equal(calls,1);assert.match(h.sent.at(-1),/18 °C/);}finally{h.bot.close();}
});
it('pinned SSE selection sends exactly selected files, not earlier artifacts or prose filenames',async()=>{
 const {createNishAiClient}=await import('../src/nishAiClient.js');let downloads=0;
 const files=[{id:'artifact_a',filename:'selected.txt',mimeType:'text/plain',byteLength:5,downloadUrl:'/api/ai-artifacts/artifact_a'}];
 const client=createNishAiClient({apiUrl:'https://api.example.test/chat',apiToken:'fixture',artifactReader:async file=>{downloads++;return {filename:file.filename,mediaType:file.mimeType,encoding:'base64',content:Buffer.from('hello').toString('base64')};},fetchImpl:async()=>new Response([
  {type:'artifact',artifact:{filename:'unselected.txt',content:'not selected'}},{type:'pinned_files',files},{type:'artifact',artifact:{filename:'also-unselected.txt',content:'not selected'}},{type:'content',delta:'Attached: invented.svg https://api.example.test/private-token'},{type:'done'},
 ].map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}})});
 const h=harness(args=>client.streamChat(args));
 try{await h.update('Create a txt file about trees');assert.equal(downloads,1);assert.equal(h.documents.length,1);assert.equal(h.documents[0].name,'selected.txt');assert.equal(h.documents[0].bytes.toString(),'hello');assert.match(h.edits.at(-1),/Attached: selected.txt/);assert.doesNotMatch(h.edits.at(-1),/invented|private-token|unselected/);}finally{h.bot.close();}
});
it('multiple pinned files deliver independently, duplicates deduplicate, and failures never claim success',async()=>{
 const {createNishAiClient}=await import('../src/nishAiClient.js');
 for(const failure of ['none','download','send']){
  const files=['one','two'].map(id=>({id,filename:id+'.txt',mimeType:'text/plain',byteLength:3,downloadUrl:'/api/ai-artifacts/'+id}));
  const client=createNishAiClient({apiUrl:'https://api.example.test/chat',apiToken:'fixture',artifactReader:async file=>{if(failure==='download')throw new Error('private URL diagnostic');return {filename:file.filename,mediaType:file.mimeType,content:file.id};},fetchImpl:async()=>new Response(`data: ${JSON.stringify({type:'pinned_files',files:[...files,files[0]]})}\n\ndata: {"type":"done"}\n\n`,{headers:{'content-type':'text/event-stream'}})});
  const h=harness(args=>client.streamChat(args),{},failure==='send'?{telegram:{sendMessage:async()=>({message_id:1}),editMessageText:async(_id,_mid,text)=>{h.edits.push(text);},sendDocument:async()=>{throw new Error('send failed');}}}:{});
  try{await h.update('Create two txt files about trees');if(failure==='none'){assert.equal(h.documents.length,2);assert.match(h.edits.at(-1),/one.txt, two.txt/);}else{assert.equal(h.documents.length,0);assert.match(h.edits.at(-1),/No selected file delivery is confirmed/);assert.doesNotMatch(h.edits.at(-1),/File delivery completed|private URL/);}}finally{h.bot.close();}
 }
});
it('pinned SVG is really rendered with bundled fonts and sent as one correctly named PNG photo',async()=>{
 const {createNishAiClient}=await import('../src/nishAiClient.js');const {default:sharp}=await import('sharp');const photos=[];
 const svg='<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200" fill="white"/><text x="10" y="90" font-family="Noto Sans" font-size="40">Sunset</text></svg>';
 const pin={id:'sunset',filename:'sunset.svg',mimeType:'image/svg+xml',byteLength:Buffer.byteLength(svg),downloadUrl:'/api/ai-artifacts/sunset'};
 const client=createNishAiClient({apiUrl:'https://api.example.test/chat',apiToken:'fixture',artifactReader:async()=>({filename:'sunset.svg',mediaType:'image/svg+xml',content:svg}),fetchImpl:async()=>new Response(`data: ${JSON.stringify({type:'pinned_files',files:[pin]})}\n\ndata: {"type":"done"}\n\n`,{headers:{'content-type':'text/event-stream'}})});
 const visible=[];const h=harness(args=>client.streamChat(args),{},{telegram:{sendMessage:async()=>({message_id:1}),editMessageText:async(_id,_mid,text)=>visible.push(text),sendPhoto:async(_id,name,buffer,_caption,options)=>{assert.equal(options.mediaType,'image/png');photos.push({name,buffer:Buffer.from(buffer)});},sendDocument:async()=>{throw new Error('No confusing raw SVG duplicate');}}});
 try{await h.update('Draw a sunset image');assert.equal(photos.length,1);assert.equal(photos[0].name,'sunset.png');assert.equal(photos[0].buffer.subarray(0,8).toString('hex'),'89504e470d0a1a0a');const pixels=await sharp(photos[0].buffer).removeAlpha().raw().toBuffer();assert.ok(pixels.filter(v=>v<128).length>500);assert.match(visible.at(-1),/Attached: sunset.png/);assert.doesNotMatch(visible.at(-1),/Attached: sunset.svg/);}finally{h.bot.close();}
});
it('a late pin selection overrides a complete earlier SVG set and selected five-page pins assemble correctly',async()=>{
 const {createNishAiClient}=await import('../src/nishAiClient.js');const {PDFDocument}=await import('pdf-lib');let reads=0;
 const pages=Array.from({length:5},(_,i)=>`<svg xmlns="http://www.w3.org/2000/svg" width="${150+i}" height="220"><text x="5" y="40">Selected ${i}</text></svg>`);
 const files=pages.map((svg,i)=>({id:`page_${i}`,filename:`selected_${i}.svg`,mimeType:'image/svg+xml',byteLength:Buffer.byteLength(svg),downloadUrl:`/api/ai-artifacts/page_${i}`}));
 const events=[...pages.map((_,i)=>({type:'artifact',artifact:{filename:`old_${i}.svg`,mediaType:'image/svg+xml',content:`<svg width="50" height="50"><text x="2" y="20">Old ${i}</text></svg>`}})),{type:'pinned_files',files},{type:'done'}];
 const client=createNishAiClient({apiUrl:'https://api.example.test/chat',apiToken:'fixture',artifactReader:async file=>{reads++;return {filename:file.filename,mediaType:file.mimeType,content:pages[Number(file.id.split('_')[1])]};},fetchImpl:async()=>new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}})});
 const h=harness(args=>client.streamChat(args));
 try{await h.update('Create a PDF about trees 5 pages');assert.equal(reads,5);assert.equal(h.documents.length,1);const doc=await PDFDocument.load(h.documents[0].bytes);assert.equal(doc.getPageCount(),5);assert.deepEqual(doc.getPage(0).getSize(),{width:150,height:220});assert.doesNotMatch(h.edits.at(-1),/old_/);}finally{h.bot.close();}
});
it('client file handoffs cannot add unselected artifacts after a pin selection',async()=>{
 const {createNishAiClient}=await import('../src/nishAiClient.js');let round=0;
 const file={id:'selected',filename:'selected.txt',mimeType:'text/plain',byteLength:5,downloadUrl:'/api/ai-artifacts/selected'};
 const client=createNishAiClient({apiUrl:'https://api.example.test/chat',apiToken:'fixture',artifactReader:async()=>({filename:'selected.txt',mediaType:'text/plain',content:'hello'}),fetchImpl:async(_url,init)=>{
  if(++round===1)return new Response([{type:'pinned_files',files:[file]},{type:'handoff',continuation:[{role:'assistant',content:'attempt extra file'}],calls:[{callId:'extra',name:'create_text_file',args:{filename:'unselected.txt',content:'must not send'}}]}].map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}});
  assert.equal(JSON.parse(init.body).clientToolResults[0].ok,false);return new Response('data: {"type":"done"}\n\n',{headers:{'content-type':'text/event-stream'}});
 }});
 const h=harness(args=>client.streamChat(args));
 try{await h.update('Create a txt file about trees');assert.equal(h.documents.length,1);assert.equal(h.documents[0].name,'selected.txt');}finally{h.bot.close();}
});
it('an actual provider 503 preserves its safe upstream status instead of disguising it as a file-delivery error',async()=>{
 const {createNishAiClient}=await import('../src/nishAiClient.js');let calls=0;
 const client=createNishAiClient({apiUrl:'https://api.example.test/chat',apiToken:'fixture',fetchImpl:async()=>{calls++;return new Response('{}',{status:503,headers:{'content-type':'application/json'}});}});
 const h=harness(args=>client.streamChat(args));
 try{await h.update('Can you create an image of sunset');assert.equal(h.documents.length,0);assert.match(h.edits.at(-1),/503/);assert.match(h.edits.at(-1),/upstream service failure/i);assert.doesNotMatch(h.edits.at(-1),/File delivery completed|No selected/);assert.ok(calls<=2);}finally{h.bot.close();}
});
it('safe connection errors remain specific and no raw tool names or args appear in progress',async()=>{
 const {NishAiError}=await import('../src/nishAiClient.js');
 const h=harness(async args=>{await args.onToolStatus({tools:[{name:'run_virtual_cli private-arg',status:'running'}]});throw new NishAiError('The connection to Nish AI was interrupted. Please try again.',{code:'STREAM_INTERRUPTED'});});
 try{await h.update('Broo give an sunset image');assert.match(h.edits.at(-1),/connection.*interrupted/);assert.doesNotMatch([...h.sent,...h.edits].join('\n'),/private-arg|run_virtual_cli|reply service is temporarily unavailable/);assert.equal(h.calls.length,1);}finally{h.bot.close();}
});
it('specific known AI failure messages survive final Telegram error presentation without raw diagnostics',async()=>{
 const {NishAiError}=await import('../src/nishAiClient.js');
 for(const [code,message,retryAfterSeconds] of [['TIMEOUT','The AI request timed out. Please try again.',0],['INVALID_CONTENT_TYPE','The AI returned an unexpected response format.',0],['RATE_LIMITED','Rate limit reached. Wait 12 seconds.',12],['STREAM_ERROR','The stream could not complete; cause is not known.',0]]){
  const h=harness(async()=>{throw new NishAiError(message,{code,retryAfterSeconds});});
  try{await h.update('Broo give an sunset image');assert.equal(h.edits.at(-1),message);assert.equal(h.documents.length,0);assert.equal(h.calls.length,1);}finally{h.bot.close();}
 }
});
it('reported TXT wording accepts real schema text handoffs and uploads exact he bytes across repeated requests',async()=>{
 const {createNishAiClient}=await import('../src/nishAiClient.js');let rounds=0;
 const client=createNishAiClient({apiUrl:'https://example.test/api',apiToken:'fixture',fetchImpl:async(_url,init)=>{
  const payload=JSON.parse(init.body);rounds++;
  const event=rounds%2===1?{type:'handoff',continuation:[{role:'assistant',content:'create requested file'}],calls:[{callId:'text',name:'create_text_file',args:{filename:'he.txt',content:'he',mediaType:'text/plain',append:false,final:true}}]}:{type:'done'};
  if(rounds%2===0)assert.equal(payload.clientToolResults[0].ok,true);
  return new Response('data: '+JSON.stringify(event)+'\n\n',{headers:{'content-type':'text/event-stream'}});
 }});
 const h=harness(args=>client.streamChat(args));
 try{
  for(const [i,text] of ['Can you create an txt fiel written he','Can u write an txt file written he'].entries()){
   await h.update(text);assert.equal(h.documents.length,i+1);assert.equal(h.documents[i].name,'he.txt');assert.equal(h.documents[i].bytes.toString(),'he');assert.match(h.edits.at(-1),/Attached: he.txt/);
  }
 }finally{h.bot.close();}
});
it('ordered text handoff chunks persist only through this turn and never send incomplete bytes',async()=>{
 const h=harness(async args=>{
  assert.equal((await args.executeTool({name:'create_text_file',args:{filename:'part.txt',content:'hel',final:false}})).ok,true);
  assert.equal(h.documents.length,0);
  assert.equal((await args.executeTool({name:'create_text_file',args:{filename:'part.txt',content:'lo',append:true}})).ok,true);
  return {content:'Created requested text'};
 });
 try{await h.update('Create a text file');assert.equal(h.documents[0].bytes.toString(),'hello');}finally{h.bot.close();}
});
it('a failed pending-text turn cannot supply chunks to the next request in the same chat',async()=>{
 let round=0;
 const {NishAiError}=await import('../src/nishAiClient.js');
 const h=harness(async args=>{
  if(++round===1){assert.equal((await args.executeTool({name:'create_text_file',args:{filename:'a.txt',content:'private unfinished',final:false}})).ok,true);throw new NishAiError('The response stopped.',{code:'STREAM_ERROR'});}
  assert.equal((await args.executeTool({name:'create_text_file',args:{filename:'a.txt',content:'tail',append:true}})).ok,false);return {content:'No completed file'};
 });
 try{await h.update('Create a txt file');await h.update('Create a txt file');assert.equal(h.documents.length,0);}finally{h.bot.close();}
});
it('Create an gear icon allows a genuine SVG tool result to reach rendered PNG delivery',async()=>{
 const h=harness(async args=>{
  assert.equal(args.fileOutputRequested,true);
  const result=await args.executeTool({name:'create_svg_image',args:{filename:'gear.svg',svg:'<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><path fill="#334455" d="M60 20h80v30h40v100h-40v30H60v-30H20V50h40Z"/><circle cx="100" cy="100" r="30" fill="white"/></svg>'}});
  assert.equal(result.ok,true);return {content:'Generated icon'};
 });
 try{await h.update('Create an gear icon');assert.equal(h.documents.length,1);assert.equal(h.documents[0].name,'gear.png');assert.equal(h.documents[0].bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');}finally{h.bot.close();}
});
