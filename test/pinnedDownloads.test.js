import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {validatePinnedFile,downloadPinnedFile} from '../src/pinnedDownloads.js';
const apiUrl='https://api.example.test/chat';
const pin={id:'artifact_a',filename:'notes.txt',mimeType:'text/plain',byteLength:5,downloadUrl:'/api/ai-artifacts/artifact_a'};
function transport({status=200,type='text/plain',body='hello'}={}){return(url,opts,callback)=>{assert.equal(url.origin,'https://api.example.test');assert.equal(opts.headers.Authorization,'Bearer fixture');assert.equal(opts.agent,false);const req=new EventEmitter();req.end=()=>{const res=new PassThrough();res.statusCode=status;res.headers={'content-type':type};callback(res);res.end(body);};return req;};}
test('pinned downloads are fixed-origin, DNS pinned, bounded, authenticated and exact-length',async()=>{
 const artifact=await downloadPinnedFile(pin,{apiUrl,apiToken:'fixture',resolve:async()=>[{address:'8.8.8.8',family:4}],transport:transport()});assert.equal(artifact.filename,'notes.txt');assert.equal(Buffer.from(artifact.content,'base64').toString(),'hello');
});
test('pin URLs cannot leak credentials to redirects, other origins, private addresses or arbitrary paths',async()=>{
 for(const downloadUrl of ['https://evil.example/api/ai-artifacts/artifact_a','https://api.example.test/other','http://api.example.test/api/ai-artifacts/artifact_a','https://u:p@api.example.test/api/ai-artifacts/artifact_a','https://api.example.test/api/ai-artifacts/other','https://api.example.test:8443/api/ai-artifacts/artifact_a'])assert.throws(()=>validatePinnedFile({...pin,downloadUrl},apiUrl));
 let called=0;await assert.rejects(()=>downloadPinnedFile(pin,{apiUrl,apiToken:'fixture',resolve:async()=>[{address:'127.0.0.1',family:4}],transport:()=>{called++;}}));assert.equal(called,0);
 for(const config of [{status:302},{type:'text/html'},{body:'longer than metadata'},{body:'x'}])await assert.rejects(()=>downloadPinnedFile(pin,{apiUrl,apiToken:'fixture',resolve:async()=>[{address:'8.8.8.8',family:4}],transport:transport(config)}));
 const controller=new AbortController();controller.abort();await assert.rejects(()=>downloadPinnedFile(pin,{apiUrl,signal:controller.signal,resolve:async()=>{throw new Error('must not resolve');}}));
});
test('mid-transfer cancellation rejects and destroys stalled response/request even without transport abort events',async()=>{
 const controller=new AbortController();let response,request,destroyed=false;
 const run=downloadPinnedFile(pin,{apiUrl,apiToken:'fixture',signal:controller.signal,resolve:async()=>[{address:'8.8.8.8',family:4}],transport:(_url,_options,callback)=>{
  request=new EventEmitter();request.destroy=()=>{destroyed=true;};request.end=()=>{response=new PassThrough();response.statusCode=200;response.headers={'content-type':'text/plain'};callback(response);response.write('he');queueMicrotask(()=>controller.abort());};return request;
 }});
 await assert.rejects(()=>run,/blocked or unavailable/);assert.equal(response.destroyed,true);assert.equal(destroyed,true);
});
test('successful transfer releases transport resources and does not mutate shared incoming chunks',async()=>{
 const incoming=Buffer.from('hello');let response,destroyed=false;
 const result=await downloadPinnedFile(pin,{apiUrl,apiToken:'fixture',resolve:async()=>[{address:'8.8.8.8',family:4}],transport:(_url,options,callback)=>{
  options.lookup('api.example.test',{},(_error,address,family)=>{assert.equal(address,'8.8.8.8');assert.equal(family,4);});
  const request=new EventEmitter();request.destroy=()=>{destroyed=true;};request.end=()=>{response=new PassThrough();response.statusCode=200;response.headers={'content-type':'text/plain'};callback(response);response.end(incoming);};return request;
 }});
 assert.equal(Buffer.from(result.content,'base64').toString(),'hello');assert.equal(incoming.toString(),'hello');assert.equal(response.destroyed,true);assert.equal(destroyed,true);
});
test('current stored-reference mediaType metadata is normalized for guarded authenticated downloads',async()=>{
 const {mimeType,...metadata}=pin;
 const artifact=await downloadPinnedFile({...metadata,mediaType:mimeType},{apiUrl,apiToken:'fixture',resolve:async()=>[{address:'8.8.8.8',family:4}],transport:transport()});assert.equal(artifact.mediaType,'text/plain');assert.equal(Buffer.from(artifact.content,'base64').toString(),'hello');
});
