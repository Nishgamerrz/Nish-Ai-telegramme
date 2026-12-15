import {parentPort,workerData} from 'node:worker_threads';
import {gunzipSync} from 'node:zlib';
import {parseUploadedFileBuffer} from './fileTools.js';
try{
 const {buffer,filename}=workerData;
 const gz=/\.(?:gz|tgz)$/i.test(filename);
 const bytes=gz?gunzipSync(Buffer.from(buffer),{maxOutputLength:1000000}):Buffer.from(buffer);
 const tar=/\.(?:tar|tgz|tar\.gz)$/i.test(filename);let text='';
 if(!tar){const name=filename.replace(/\.gz$/i,'');text=parseUploadedFileBuffer({filename:name,buffer:bytes}).files[0].content;}
 else{
  let position=0,count=0;
  while(position+512<=bytes.length){
   const header=bytes.subarray(position,position+512);if(header.every(b=>b===0))break;
   if(++count>64)throw new Error();
   const str=(start,length)=>header.subarray(start,start+length).toString('utf8').replace(/\0.*$/s,'');
   const name=str(0,100),prefix=str(345,155);const path=prefix?`${prefix}/${name}`:name;
   if(path.startsWith('/')||path.includes('\\')||path.split('/').includes('..'))throw new Error();
   const encoded=str(124,12).trim(),check=str(148,8).trim();if(!/^[0-7]+$/.test(encoded)||!/^[0-7]+$/.test(check))throw new Error();
   const size=parseInt(encoded,8);if(size>1000000||position+512+size>bytes.length)throw new Error();
   let sum=0;for(let i=0;i<512;i++)sum+=i>=148&&i<156?32:header[i];if(sum!==parseInt(check,8))throw new Error();
   const type=header[156];if(![0,48,53].includes(type))throw new Error(); // No links, devices or extended metadata.
   if(type!==53){try{text+=`\n[${path}]\n${parseUploadedFileBuffer({filename:path,buffer:bytes.subarray(position+512,position+512+size)}).files[0].content}\n`;}catch{throw new Error('Unsupported archive entry');}}
   if(text.length>20000)throw new Error();position+=512+Math.ceil(size/512)*512;
  }
 }
 if(!text.trim()||text.length>20000)throw new Error();parentPort.postMessage({text});
}catch{parentPort.postMessage({error:true});}
