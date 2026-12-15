import {withMediaBudget} from './mediaBudget.js';
import { Worker } from 'node:worker_threads';
import { parseUploadedFileBuffer, MAX_TELEGRAM_FILE_BYTES, sanitizeWorkspacePath } from './fileTools.js';

export async function parseRichUpload({filename,buffer}){
  if(buffer.length>MAX_TELEGRAM_FILE_BYTES)throw new Error('File too large');
  const extension=filename?.split('.').at(-1).toLowerCase();
  const compressed=['gz','tgz','tar'].includes(extension);
  const container=['xlsx','xlsm','pptx','odt','ods','odp','epub','zip'].includes(extension);
  const office=filename?.toLowerCase().endsWith('.docx');
  if(!compressed&&!container&&!office&&!filename?.toLowerCase().endsWith('.pdf'))return parseUploadedFileBuffer({filename,buffer});
  if(office&&buffer.subarray(0,4).toString('hex')!=='504b0304')throw new Error('Invalid DOCX');
  if(!compressed&&!container&&!office&&buffer.subarray(0,5).toString()!=='%PDF-')throw new Error('Invalid PDF');
  const text=await withMediaBudget(()=>new Promise((resolve,reject)=>{
    const worker=new Worker(new URL(compressed?'./compressedWorker.js':container?'./containerWorker.js':office?'./officeWorker.js':'./pdfWorker.js',import.meta.url),{workerData:compressed?{buffer,filename}:container?{buffer,extension}:buffer,stdout:true,stderr:true,resourceLimits:{maxOldGenerationSizeMb:96,stackSizeMb:4}});
    worker.stdout.resume();worker.stderr.resume();
    const timer=setTimeout(()=>finish(null),5000);let settled=false;
    function finish(value){if(settled)return;settled=true;clearTimeout(timer);void worker.terminate();if(value)resolve(value);else reject(new Error('Document could not be extracted within supported limits'));}
    worker.once('message',m=>finish(m.text));worker.once('error',()=>finish(null));worker.once('exit',()=>finish(null));
  }));
  return {files:[{filename:sanitizeWorkspacePath(filename)+'.txt',content:text}],summaryNote:compressed?'Read bounded inert text from compressed content; no execution or nested archive processing.':container?'Read bounded container text/cell values only; no execution, formulas, embedded media or layout interpretation.':office?'Read DOCX main document text only; embedded images and layout are not interpreted.':'Read bounded PDF text (up to 20 pages); images/scans, layout and charts are not interpreted.'};
}
export async function rasterizeArtifact(file){
  if(file.mediaType!=='image/svg+xml')return file;
  const source=file.buffer.toString('utf8');
  // Deny external/local references before libvips sees input; generated SVG only.
  if(/<!|\b(?:href|src)\s*=|url\s*\(|@import|<image\b|<use\b|<foreignObject\b|<script\b|\bon\w+\s*=|javascript:/i.test(source))throw new Error('Unsupported SVG references');
  return withMediaBudget(async()=>{
  const {default:sharp}=await import('sharp');
  sharp.cache(false);sharp.concurrency(1);
  const buffer=await sharp(file.buffer,{limitInputPixels:4000000}).resize({width:1600,height:1600,fit:'inside',withoutEnlargement:true}).png().timeout({seconds:4}).toBuffer();
  if(buffer.length>900000){buffer.fill(0);throw new Error('Image too large');}
  return {filename:file.filename.replace(/\.svg$/i,'.png'),mediaType:'image/png',buffer};
  });
}
