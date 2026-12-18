import {fileURLToPath} from 'node:url';
// Minimal containers may have no system fonts: configure bundled OFL fonts before loading libvips.
process.env.FONTCONFIG_FILE ||= fileURLToPath(new URL('../assets/fonts/fonts.conf',import.meta.url));
import {validateSvg} from './svgSafety.js';
import {withMediaBudget} from './mediaBudget.js';
import { Worker } from 'node:worker_threads';
import { parseUploadedFileBuffer, MAX_TELEGRAM_FILE_BYTES, sanitizeWorkspacePath } from './fileTools.js';

export async function parseRichUpload({filename,buffer,signal}){
  if(buffer.length>MAX_TELEGRAM_FILE_BYTES)throw new Error('File too large');
  const extension=filename?.split('.').at(-1).toLowerCase();
  const compressed=['gz','tgz','tar'].includes(extension);
  const container=['xlsx','xlsm','pptx','odt','ods','odp','epub','zip'].includes(extension);
  const office=filename?.toLowerCase().endsWith('.docx');
  if(!compressed&&!container&&!office&&!filename?.toLowerCase().endsWith('.pdf'))return parseUploadedFileBuffer({filename,buffer});
  if(office&&buffer.subarray(0,4).toString('hex')!=='504b0304')throw new Error('Invalid DOCX');
  if(!compressed&&!container&&!office&&buffer.subarray(0,5).toString()!=='%PDF-')throw new Error('Invalid PDF');
  const pdf=!compressed&&!container&&!office;
  const extracted=await withMediaBudget(()=>new Promise((resolve,reject)=>{
    if(signal?.aborted){reject(new Error('Cancelled'));return;}
    const worker=new Worker(new URL(compressed?'./compressedWorker.js':container?'./containerWorker.js':office?'./officeWorker.js':'./pdfWorker.js',import.meta.url),{workerData:compressed?{buffer,filename}:container?{buffer,extension}:buffer,stdout:true,stderr:true,resourceLimits:{maxOldGenerationSizeMb:pdf?128:96,stackSizeMb:4}});
    worker.stdout.resume();worker.stderr.resume();
    const abort=()=>finish(null),timer=setTimeout(abort,pdf?45000:5000);let settled=false;
    function finish(value){if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);void worker.terminate();if(value?.text)resolve(value);else reject(new Error('Document locked, unsupported, unreadable or over processing limits'));}
    signal?.addEventListener('abort',abort,{once:true});
    worker.once('message',m=>finish(m));worker.once('error',abort);worker.once('exit',abort);
  }));
  return {files:[{filename:sanitizeWorkspacePath(filename)+'.txt',content:extracted.text}],summaryNote:extracted.summary||(compressed?'Read bounded inert text from compressed content; no execution or nested archive processing.':container?'Read bounded container text/cell values only; no execution, formulas, embedded media or layout interpretation.':office?'Read DOCX main document text only; embedded images and layout are not interpreted.':'Read bounded PDF text/OCR; complex layout, charts, signatures and recognition are not verified.')};
}
export async function rasterizeArtifact(file,options={}){
 if(file.mediaType!=='image/svg+xml')return file;
 return withMediaBudget(()=>renderSvgArtifact(file,options));
}
// Internal: caller must hold the process-wide media admission for the full job.
async function renderSvgArtifact(file,{pdf=false}={}){
  if(file.mediaType!=='image/svg+xml')return file;
  const source=file.buffer.toString('utf8').replace(/&nbsp;/g,'&#160;');
  validateSvg(source);
  const {default:sharp}=await import('sharp');
  sharp.cache(false);sharp.concurrency(1);
  const buffer=await sharp(Buffer.from(source),{limitInputPixels:4000000}).resize({width:1600,height:1600,fit:'inside',withoutEnlargement:true}).png().timeout({seconds:4}).toBuffer();
  if(buffer.length>900000){buffer.fill(0);throw new Error('Image too large');}
  if(pdf){
   try{
    const {PDFDocument}=await import('pdf-lib');const doc=await PDFDocument.create();
    doc.setAuthor('');doc.setCreator('');doc.setProducer('');
    const image=await doc.embedPng(buffer);doc.addPage([image.width,image.height]).drawImage(image,{x:0,y:0,width:image.width,height:image.height});
    const output=Buffer.from(await doc.save({useObjectStreams:true}));
    if(output.length>900000){output.fill(0);throw new Error('PDF output limit');}
    return {filename:file.filename.replace(/\.svg$/i,'.pdf'),mediaType:'application/pdf',buffer:output};
   }finally{buffer.fill(0);}
  }
  return {filename:file.filename.replace(/\.svg$/i,'.png'),mediaType:'image/png',buffer};
}

// Aggregate document allowance is distinct from the 900 KB per-page limit.
export const MAX_ASSEMBLED_PDF_BYTES=3000000;
// Assemble actual SVG artifacts in arrival order, never SVGs merely described in prose.
export async function assembleSvgPdf(files,{filename='document.pdf',signal}={}){
 if(!Array.isArray(files)||files.length<2||files.length>12||files.some(f=>f.mediaType!=='image/svg+xml')||files.reduce((n,f)=>n+f.buffer.length,0)>3000000)throw new Error('SVG page assembly limit');
 signal?.throwIfAborted();
 // One document is one admitted media job. Its own CPU use must not reject page 2.
 return withMediaBudget(async()=>{
 const {PDFDocument}=await import('pdf-lib');const document=await PDFDocument.create();
 let pageBytes=0;
 document.setAuthor('');document.setCreator('');document.setProducer('');
 for(const file of files){
  signal?.throwIfAborted();
  const page=await renderSvgArtifact(file,{pdf:true});
  try{
   signal?.throwIfAborted();
   pageBytes+=page.buffer.length;
   if(pageBytes>MAX_ASSEMBLED_PDF_BYTES)throw new Error('Assembled PDF output limit');
   const source=await PDFDocument.load(page.buffer,{updateMetadata:false});
   const [copied]=await document.copyPages(source,[0]);document.addPage(copied);
  }finally{page.buffer.fill(0);}
 }
 signal?.throwIfAborted();
 const buffer=Buffer.from(await document.save({useObjectStreams:true}));
 if(buffer.length>MAX_ASSEMBLED_PDF_BYTES){buffer.fill(0);throw new Error('Assembled PDF output limit');}
 return {filename:sanitizeWorkspacePath(filename).replace(/(?:\.pdf)?$/i,'.pdf'),mediaType:'application/pdf',buffer};
 });
}
