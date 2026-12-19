import {lookup} from 'node:dns/promises';
import {request} from 'node:https';
import {isIP} from 'node:net';
import {publicIPv4} from './safeHttp.js';
import {sanitizeWorkspacePath} from './fileTools.js';
export function normalizePinnedFile(file){
 if(!file||typeof file!=='object'||Array.isArray(file))throw new Error('Invalid pin');
 const mimeType=file.mediaType??file.mimeType;
 if(file.mediaType&&file.mimeType&&file.mediaType!==file.mimeType)throw new Error('Conflicting MIME');
 if(typeof file.id!=='string'||!/^[-\w]{1,120}$/.test(file.id)||typeof file.filename!=='string'||file.filename!==sanitizeWorkspacePath(file.filename)||file.filename.length>120||typeof mimeType!=='string'||mimeType.length>120||!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(mimeType)||!Number.isSafeInteger(file.byteLength)||file.byteLength<1||file.byteLength>2*1024*1024)throw new Error('Invalid pin');
 return {...file,mimeType};
}
export function validatePinnedFile(file,apiUrl){
 file=normalizePinnedFile(file);
 const base=new URL(apiUrl);
 if(typeof file.downloadUrl!=='string'||!file.downloadUrl||file.downloadUrl.length>2048)throw new Error('Missing download route');
 const url=new URL(file.downloadUrl,base);
 if(base.protocol!=='https:'||base.username||base.password||url.origin!==base.origin||url.username||url.password||url.hash||url.port||isIP(url.hostname)||url.pathname!==`/api/ai-artifacts/${file.id}`)throw new Error('Untrusted artifact destination');
 return url;
}
export async function downloadPinnedFile(file,{apiUrl,apiToken,signal,resolve=lookup,transport=request}={}){
 file=normalizePinnedFile(file);
 const url=validatePinnedFile(file,apiUrl),controller=new AbortController();
 const abort=()=>controller.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
 const timer=setTimeout(abort,8000),chunks=[];
 let req,res,onTransferAbort;
 try{
  controller.signal.throwIfAborted();
  const addresses=await Promise.race([resolve(url.hostname,{all:true,verbatim:true}),new Promise((_,reject)=>{if(controller.signal.aborted)reject(new Error('Aborted'));else controller.signal.addEventListener('abort',()=>reject(new Error('Aborted')),{once:true});})]);
  if(!addresses.length||addresses.some(a=>!publicIPv4(a.address)))throw new Error('Blocked address');
  controller.signal.throwIfAborted();
  const buffer=await new Promise((done,fail)=>{
   // Reject directly on cancellation, including transports that fail to emit a
   // request error on abort. Do not leave the response/body alive after failure.
   onTransferAbort=()=>{fail(new Error('Aborted'));res?.destroy();req?.destroy?.();};
   controller.signal.addEventListener('abort',onTransferAbort,{once:true});
   req=transport(url,{method:'GET',agent:false,signal:controller.signal,headers:{Authorization:`Bearer ${apiToken}`,Accept:file.mimeType,'Accept-Encoding':'identity'},lookup:(_host,options,cb)=>cb(null,...(options?.all?[[{address:addresses[0].address,family:4}]]:[addresses[0].address,4]))},response=>{
    res=response;
    if(controller.signal.aborted){res.destroy();fail(new Error('Aborted'));return;}
    const type=String(res.headers['content-type']||'').split(';')[0].trim().toLowerCase();
    if(res.statusCode!==200||type!==file.mimeType.toLowerCase()||Number(res.headers['content-length'])>file.byteLength||(res.headers['content-encoding']&&res.headers['content-encoding']!=='identity')){res.destroy();fail(new Error('Invalid download'));return;}
    let size=0;
    res.on('data',chunk=>{size+=chunk.length;if(size>file.byteLength){res.destroy();fail(new Error('Download limit'));}else chunks.push(Buffer.from(chunk));});
    res.on('error',fail);res.on('aborted',()=>fail(new Error('Download interrupted')));res.on('end',()=>size===file.byteLength?done(Buffer.concat(chunks)):fail(new Error('Wrong length')));
   });req.on('error',fail);req.end();
  });
  try{controller.signal.throwIfAborted();return {filename:file.filename,mediaType:file.mimeType,encoding:'base64',content:buffer.toString('base64')};}finally{buffer.fill(0);}
 }catch{throw new Error('Selected file download blocked or unavailable');}
 finally{
  clearTimeout(timer);signal?.removeEventListener('abort',abort);
  if(onTransferAbort)controller.signal.removeEventListener('abort',onTransferAbort);
  controller.abort();res?.destroy();req?.destroy?.();
  for(const chunk of chunks)chunk.fill(0);
 }
}
