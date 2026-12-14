import {parentPort,workerData} from 'node:worker_threads';
import yauzl from 'yauzl';
import {Parser} from 'htmlparser2';
const fail=()=>parentPort.postMessage({error:true});
yauzl.fromBuffer(Buffer.from(workerData),{lazyEntries:true,validateEntrySizes:true},(error,zip)=>{
 if(error){fail();return;}
 let count=0,total=0,contentType='',document='',settled=false;
 const stop=()=>{if(settled)return;settled=true;zip.close();fail();};
 zip.on('error',stop);
 zip.on('entry',entry=>{
  if(++count>64||entry.uncompressedSize>1000000||(total+=entry.uncompressedSize)>1000000||(entry.generalPurposeBitFlag&1)||/\.\.|^\/|\\|\.bin$/i.test(entry.fileName)){stop();return;}
  if(!['[Content_Types].xml','word/document.xml'].includes(entry.fileName)){zip.readEntry();return;}
  zip.openReadStream(entry,(error,stream)=>{
   if(error){stop();return;}const parts=[];let size=0;
   stream.on('data',chunk=>{size+=chunk.length;if(size>1000000){stream.destroy();stop();}else parts.push(chunk);});stream.on('error',stop);
   stream.on('end',()=>{if(settled)return;const xml=Buffer.concat(parts).toString('utf8');if(/<!DOCTYPE|<!ENTITY/i.test(xml)){stop();return;}if(entry.fileName==='word/document.xml')document=xml;else contentType=xml;zip.readEntry();});
  });
 });
 zip.on('end',()=>{
  if(settled)return;settled=true;
  if(!contentType.includes('application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml')||!document){fail();return;}
  let text='',inText=false;const parser=new Parser({onopentag(name){if(name==='w:t')inText=true;},ontext(s){if(inText)text+=s;},onclosetag(name){if(name==='w:t')inText=false;if(name==='w:p')text+='\n';}},{xmlMode:true,decodeEntities:true});
  parser.end(document);if(!text.trim()||text.length>20000){fail();return;}parentPort.postMessage({text});
 });zip.readEntry();
});
