import { createHash, createHmac, timingSafeEqual, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { consumeSseStream } from './sse.js';
import { artifactToTelegramBuffer } from './fileTools.js';
import { safePath } from './workspace.js';
import { readPublicPage } from './publicReader.js';
import { sanitizeToolName, normalizeToolState, stripResidualModelMarkup } from './nishAiClient.js';
import { createUserRateLimiter } from './rateLimiter.js';

const MAX_BODY = 128000;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const equal = (a,b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a),Buffer.from(b));
const fail = () => { throw new Error('Invalid bounded API request or continuation'); };
const object = v => v && typeof v === 'object' && !Array.isArray(v);
const text = (v,max) => { if (typeof v !== 'string' || v.length > max) fail(); return v; };
const keys = (v,allowed) => { if (!object(v) || Object.keys(v).some(k=>!allowed.includes(k))) fail(); };
function files(value=[]) {
  if (!Array.isArray(value) || value.length>20) fail();
  const seen = new Set(); let total=0;
  return value.map(f=>{
    keys(f,['filename','content']); const filename=safePath(f.filename),content=text(f.content,20000);
    total+=content.length; if (total>24000 || seen.has(filename)) fail(); seen.add(filename);
    return {filename,content};
  });
}
function inputs(body) {
  keys(body,['messages','workspaceFiles','attachments','continuation','clientToolResults','resumeToken']);
  if (!Array.isArray(body.messages) || !body.messages.length || body.messages.length>32) fail();
  let total=0;
  const messages=body.messages.map(m=>{keys(m,['role','content']);if(!['user','assistant'].includes(m.role))fail();const content=text(m.content,8000);if(!content.trim())fail();total+=content.length;return{role:m.role,content};});
  if (total>32000 || messages.at(-1).role!=='user') fail();
  // Attachments are caller-extracted text, NOT binary or a fabricated upstream schema.
  const workspaceFiles=files([...(body.workspaceFiles || []),...(body.attachments || [])]);
  return {messages,workspaceFiles};
}
function validateCall(call) {
  keys(call,['id','callId','name','args']);
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(call.callId) || typeof call.callId!=='string') fail();
  const name=text(call.name,64),args=call.args;
  if(!/^[A-Za-z0-9_.-]{1,64}$/.test(name))fail();
  if(call.id!==undefined&&!(typeof call.id==='number'&&Number.isSafeInteger(call.id))&&!(typeof call.id==='string'&&/^[A-Za-z0-9_-]{1,120}$/.test(call.id)))fail();
  if (!object(args) || JSON.stringify(args).length>28000) fail();
  if (name==='run_virtual_cli') {
    keys(args,['command','path','query','code','files']);if(!text(args.command,500).trim())fail();
    if(args.path)safePath(args.path);if(args.query!==undefined)text(args.query,240);if(args.code!==undefined)text(args.code,10000);
    if(args.files!==undefined){
      const map=typeof args.files==='string'?JSON.parse(text(args.files,26000)):args.files;
      if(!object(map))fail();files(Object.entries(map).map(([filename,content])=>({filename,content})));
    }
  } else if (['read_workspace_file','inspect_workspace_tree'].includes(name)) {
    keys(args,name==='read_workspace_file'?['path','startLine','endLine']:['path']);
    if(name==='read_workspace_file'||args.path)safePath(args.path);
    for(const k of ['startLine','endLine'])if(args[k]!==undefined&&(!Number.isInteger(args[k])||args[k]<1||args[k]>100000))fail();
  } else if (['fetch_url_markdown','deep_scrape'].includes(name)) {
    keys(args,['url']);text(args.url,2048);
  } else return null;
  const id=typeof call.id==='string'?call.id.slice(0,120):typeof call.id==='number'?call.id:call.callId;
  return {id,callId:call.callId,name,args};
}
function resultsFor(value,calls) {
  if(!Array.isArray(value)||value.length!==calls.length)fail();
  const expected=new Map(calls.map(c=>[c.callId,c]));
  return value.map(r=>{
    keys(r,['id','name','ok','content','error']);const c=expected.get(r.id);
    if(!c||r.name!==c.name||typeof r.ok!=='boolean')fail();expected.delete(r.id);
    const result={id:r.id,name:r.name,ok:r.ok};
    if(r.ok){result.content=text(r.content,6000);if(r.error!==undefined)fail();}
    else {result.error=text(r.error,500);if(r.content!==undefined)fail();}
    if(JSON.stringify(result).length>7500)fail();return result;
  });
}

// No CLI import or execution capability in this API: only validated client handoffs.
export function createStatelessApi({ token='', apiUrl, apiToken, fetchImpl=fetch, reader=readPublicPage, now=Date.now,
  totalMs=90000, idleMs=30000, resumeSecret, providerRegistry }={}) {
  if(token && (token===apiToken || token===resumeSecret))throw new Error("Client, upstream and resume credentials must be separate");
  const signingKey=resumeSecret || randomBytes(32);
  const audience=hash(token);
  const encryptionKey=createHash('sha256').update('nish-continuation-v1:').update(signingKey).digest();
  const seal=value=>{
    const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',encryptionKey,nonce);
    cipher.setAAD(Buffer.from(audience));
    const data=Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final()]);
    return [nonce,cipher.getAuthTag(),data].map(b=>b.toString('base64url')).join('.');
  };
  const unseal=value=>{
    text(value,128000);const parts=value.split('.');if(parts.length!==3)fail();
    const [nonce,tag,data]=parts.map(p=>Buffer.from(p,'base64url'));
    if(nonce.length!==12||tag.length!==16)fail();
    const cipher=createDecipheriv('aes-256-gcm',encryptionKey,nonce);cipher.setAAD(Buffer.from(audience));cipher.setAuthTag(tag);
    const result=JSON.parse(Buffer.concat([cipher.update(data),cipher.final()]).toString());
    if(!Array.isArray(result))fail();return result;
  };
  let active=false,closed=false;
  const controllers=new Set();
  const rate=createUserRateLimiter({maxPerMinute:20,nowFn:now});
  const sign=p=>{const data=Buffer.from(JSON.stringify(p)).toString('base64url');return `${data}.${createHmac('sha256',signingKey).update(`nish-api-v1:${data}`).digest('base64url')}`;};
  const verify=value=>{
    text(value,32768);const [data,mac,...extra]=value.split('.');
    if(extra.length||!data||!equal(mac,createHmac('sha256',signingKey).update(`nish-api-v1:${data}`).digest('base64url')))fail();
    const p=JSON.parse(Buffer.from(data,'base64url').toString());if(p.audience!==audience||p.expires<=now()||p.expires>now()+300000)fail();return p;
  };
  return {
    status(req,res){
      if(!token||closed){res.writeHead(503);res.end();return;}
      if(!equal(req.headers.authorization,`Bearer ${token}`)){res.writeHead(401);res.end();return;}
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({providers:providerRegistry?.list()||[],billingCredits:'unknown'}));
    },
    get enabled(){return Boolean(token);},
    close(){closed=true;for(const c of controllers)c.abort();controllers.clear();rate.clear();},
    async handle(req,res) {
      const json=(status,error)=>{if(res.destroyed)return;res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({error}));};
      if(!token||closed){json(503,'Stateless API unavailable');return;}
      if(!equal(req.headers.authorization,`Bearer ${token}`)){json(401,'Unauthorized');return;}
      if(active||rate.check('trusted-client').limited){json(429,'API busy or rate limited');return;}
      active=true;
      const controller=new AbortController();controllers.add(controller);
      const abort=()=>{controller.abort();if(!req.complete)req.destroy();};res.on('close',abort);
      const timer=setTimeout(abort,totalMs);
      let idle,tools=[];
      const arm=()=>{clearTimeout(idle);idle=setTimeout(abort,idleMs);};arm();
      const emit=event=>{
        if(controller.signal.aborted||res.destroyed)throw new Error('Disconnected');
        if(res.writableLength>1100000)throw new Error('Slow client');
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      };
      try {
        const chunks=[];let size=0;
        for await(const chunk of req){size+=chunk.length;if(size>MAX_BODY)fail();chunks.push(chunk);}
        const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));chunks.length=0;
        const input=inputs(body),inputHash=hash(input);
        let continuation=[],clientToolResults=[],round=0,expires=now()+300000;
        const resuming=body.resumeToken!==undefined||body.continuation!==undefined||body.clientToolResults!==undefined;
        if(resuming){
          const ticket=verify(body.resumeToken);
          if(ticket.inputHash!==inputHash||hash(body.continuation)!==ticket.continuationHash)fail();
          continuation=unseal(body.continuation);clientToolResults=resultsFor(body.clientToolResults,ticket.calls);
          for(const local of ticket.localResults || []) {
            if(hash(clientToolResults.find(r=>r.id===local.id))!==local.hash)fail();
          }
          tools=ticket.tools;round=ticket.round;expires=ticket.expires;
          for(const r of clientToolResults){const t=tools.find(t=>t.callId===r.id);if(t)t.state=r.ok?'completed':'failed';}
        }
        res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','X-Accel-Buffering':'no','X-Content-Type-Options':'nosniff'});
        const record=(id,name,state,callId)=>{
          name=sanitizeToolName(name);state=normalizeToolState(state);
          id=typeof id==='number'?id:typeof id==='string'?id.replace(/[^A-Za-z0-9_-]/g,'_').slice(0,120):name;
          let t=tools.find(t=>String(t.id)===String(id)&&t.name===name);
          if(!t){if(tools.length>=32)throw new Error('Tool limit');t={id,name,state};tools.push(t);}
          t.state=state;if(callId)t.callId=callId;
          emit({type:'tool',id:t.id,name,state:state==='completed'?'complete':state});
        };
        for(const r of clientToolResults)emit({type:'tool',id:r.id,name:r.name,state:r.ok?'complete':'failed'});
        let complete=false,artifactCount=0,streamSize=0,contentSize=0;
        for(;round<6;round++){
          arm();
          const payload={...input,...(continuation.length?{continuation}:{}),...(clientToolResults.length?{clientToolResults}:{})};
          const serialized=JSON.stringify(payload);if(Buffer.byteLength(serialized)>512000)fail();
          const upstream=await fetchImpl(apiUrl,{method:'POST',headers:{Authorization:`Bearer ${apiToken}`,'Content-Type':'application/json',Accept:'text/event-stream'},body:serialized,signal:controller.signal,redirect:'error'});
          if(!upstream.ok||!String(upstream.headers.get('content-type')).includes('text/event-stream')){await upstream.body?.cancel();throw new Error('Upstream unavailable');}
          let handoff,terminal=false,streamFailure=false;
          await consumeSseStream(upstream.body,event=>{
            if(terminal)return;
            streamSize+=JSON.stringify(event).length;if(streamSize>4000000)throw new Error('Stream limit');
            switch(event.type){
              case 'content': {
                const delta=text(event.delta,64000);contentSize+=delta.length;if(contentSize>64000)throw new Error('Answer limit');
                emit({type:'content',delta:stripResidualModelMarkup(delta)});break;
              }
              case 'tool': record(event.id,event.name,event.state);break;
              case 'artifact': {
                if(String(event.artifact?.filename || '').endsWith('.design.json'))break;
                const file=artifactToTelegramBuffer(event.artifact);
                if(!file||artifactCount>=4){file?.buffer.fill(0);emit({type:'artifact_rejected',reason:'Unsupported or oversized artifact'});break;}
                const generatedContent=file.buffer.toString(event.artifact.encoding==='base64'?'base64':'utf8');
                artifactCount++;file.buffer.fill(0);
                emit({type:'artifact',artifact:{filename:file.filename,mediaType:file.mediaType,content:generatedContent,...(event.artifact.encoding?{encoding:event.artifact.encoding}:{})}});break;
              }
              case 'heartbeat':emit({type:'heartbeat'});break;
              case 'checkpoint':emit({type:'checkpoint'});break;
              case 'reset':if(!['request','provider'].includes(event.scope))fail();emit({type:'reset',scope:event.scope});break;
              case 'incomplete':emit({type:'incomplete'});break;
              case 'handoff':handoff=event;terminal=true;break;
              case 'error':case 'timeout':streamFailure=true;terminal=true;break;
              case 'done':complete=true;terminal=true;break;
              default:break; // No hidden reasoning, diagnostics or raw tool results.
            }
          },{signal:controller.signal,onActivity:arm,shouldStop:()=>terminal});
          if(streamFailure)throw new Error('Upstream failed');
          if(handoff){
            if(!Array.isArray(handoff.calls)||!handoff.calls.length||handoff.calls.length>8||!Array.isArray(handoff.continuation)||JSON.stringify(handoff.continuation).length>96000)fail();
            const seen=new Set();const pending=[],localResults=[];
            for(const raw of handoff.calls){
              const call=validateCall(raw);if(seen.has(raw.callId))fail();seen.add(raw.callId);
              if(!call){localResults.push({id:raw.callId,name:raw.name,ok:false,error:'Unsupported client tool'});record(raw.id,raw.name,'failed');continue;}
              record(call.id,call.name,'running',call.callId);
              if(['fetch_url_markdown','deep_scrape'].includes(call.name)){
                let result;
                try{const content=await reader(call.args.url,{signal:controller.signal});let bounded=content.slice(0,6000);while(JSON.stringify(bounded).length>6000)bounded=bounded.slice(0,-100);result={id:call.callId,name:call.name,ok:true,content:bounded};}
                catch{result={id:call.callId,name:call.name,ok:false,error:'Public page unavailable, blocked or too large'};}
                localResults.push(result);record(call.id,call.name,result.ok?'complete':'failed',call.callId);
              }else pending.push(call);
            }
            if(pending.length){
              if(round>=5)throw new Error("Continuation limit");
              // Client returns ALL results: signed local results must be echoed exactly too.
              const calls=handoff.calls.map(c=>({callId:c.callId,name:c.name}));
              const sealedContinuation=seal(handoff.continuation);
              const ticket=sign({audience,inputHash,continuationHash:hash(sealedContinuation),calls,localResults:localResults.map(r=>({id:r.id,hash:hash(r)})),tools,round:round+1,expires});
              const overhead=Buffer.byteLength(JSON.stringify({...input,continuation:sealedContinuation,resumeToken:ticket,clientToolResults:localResults}));
              if(overhead+pending.length*7600>MAX_BODY)throw new Error('Resume envelope too large');
              emit({type:'handoff',continuation:sealedContinuation,calls:pending,serverResults:localResults,resumeToken:ticket});
              res.end();return;
            }
            continuation=handoff.continuation;clientToolResults=localResults;continue;
          }
          if(!complete)throw new Error('Incomplete upstream stream');
          break;
        }
        if(!complete)throw new Error('Continuation limit');
        for(const t of tools)if(t.state==='running')t.state='failed';
        const summary=tools.length?[...new Set(tools.map(t=>`${t.name} (${t.state})`))].join(', '):'none';
        emit({type:'content',delta:`\n\nTools used: ${summary}.`});emit({type:'done'});res.end();
      }catch{
        if(!res.headersSent)json(400,'Invalid, oversized or expired request/continuation');
        else {if(!res.destroyed){
          for(const t of tools)if(t.state==='running'){t.state='failed';res.write(`data: ${JSON.stringify({type:'tool',id:t.id,name:t.name,state:'failed'})}\n\n`);}
          const summary=tools.length?[...new Set(tools.map(t=>`${t.name} (${t.state})`))].join(', '):'none';
          res.write(`data: ${JSON.stringify({type:'content',delta:`\n\nTools used: ${summary}.`})}\n\n`);
          res.write(`data: ${JSON.stringify({type:'error',message:'Request failed, timed out or exceeded safe limits'})}\n\n`);res.end();
        }}
      }finally{clearTimeout(timer);clearTimeout(idle);res.off('close',abort);controller.abort();controllers.delete(controller);active=false;}
    },
  };
}
