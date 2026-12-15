import {parentPort,workerData} from 'node:worker_threads';
import {createWorker} from 'tesseract.js';
import english from '@tesseract.js-data/eng';
let worker;
try{
 worker=await createWorker('eng',1,{langPath:english.langPath,gzip:true,cacheMethod:'none',logger:()=>{},errorHandler:()=>{}});
 const result=await worker.recognize(Buffer.from(workerData));
 const text=result.data.text.trim();
 if(!text)throw new Error('No readable text');
 parentPort.postMessage({text:text.slice(0,12000)});
}catch{parentPort.postMessage({error:true});}
finally{await worker?.terminate();}
