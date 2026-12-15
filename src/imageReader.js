import {Worker} from 'node:worker_threads';
import {withMediaBudget} from './mediaBudget.js';
import {MAX_TELEGRAM_FILE_BYTES} from './fileTools.js';
export async function readImageText(buffer,{signal}={}){
 return withMediaBudget(async()=>{
  if(buffer.length>MAX_TELEGRAM_FILE_BYTES)throw new Error('Image byte limit');
  const {default:sharp}=await import('sharp');sharp.cache(false);sharp.concurrency(1);
  const image=sharp(buffer,{limitInputPixels:12000000});
  const metadata=await image.metadata();
  if(!['jpeg','png','webp','gif','tiff'].includes(metadata.format)||metadata.pages>1)throw new Error('Unsupported image or animation');
  const png=await image.rotate().resize({width:1600,height:1600,fit:'inside',withoutEnlargement:true}).png().timeout({seconds:4}).toBuffer();
  try{return await new Promise((resolve,reject)=>{
   if(signal?.aborted){reject(new Error('Cancelled'));return;}
   const worker=new Worker(new URL('./ocrWorker.js',import.meta.url),{workerData:png,stdout:true,stderr:true,resourceLimits:{maxOldGenerationSizeMb:128,stackSizeMb:4}});
   worker.stdout.resume();worker.stderr.resume();let settled=false;
   const finish=text=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);void worker.terminate();if(text)resolve(text);else reject(new Error('OCR unavailable, timed out or no readable English text'));};
   const abort=()=>finish(null),timer=setTimeout(abort,25000);
   signal?.addEventListener('abort',abort,{once:true});worker.on('message',m=>finish(m.text));worker.on('error',abort);worker.on('exit',abort);
  });}finally{png.fill(0);}
 });
}
