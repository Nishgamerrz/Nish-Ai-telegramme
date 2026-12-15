import {parentPort,workerData} from 'node:worker_threads';
let task,ocr;
try{
 const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
 task=getDocument({verbosity:0,data:new Uint8Array(workerData),isEvalSupported:false,useSystemFonts:false,disableFontFace:true,useWorkerFetch:false,stopAtErrors:false,enableXfa:false,maxImageSize:12000000});
 const doc=await task.promise;
 const limit=Math.min(doc.numPages,40),notes=[];
 let text='',ocrPages=0,readable=false;
 if(doc.numPages>limit)notes.push(`Only the first ${limit} of ${doc.numPages} pages were processed.`);
 const add=value=>{const available=20000-text.length;text+=value.slice(0,Math.max(0,available));return value.length>available;};
 for(let i=1;i<=limit;i++){
  if(text.length>=19800){notes.push('Extracted text reached the 20000-character limit; remaining content was omitted.');break;}
  let page;
  try{
   page=await doc.getPage(i);let pageText='';
   try{const content=await page.getTextContent();pageText=content.items.map(x=>(x.str||'')+(x.hasEOL?'\n':' ')).join('').trim();}catch{/* Try OCR below. */}
   const meaningful=(pageText.match(/[\p{L}\p{N}]/gu)||[]).length;
   if(meaningful<16){
    if(ocrPages<3){
     ocrPages++;
     try{
      const {createCanvas}=await import('@napi-rs/canvas');
      const natural=page.getViewport({scale:1});const scale=Math.min(2,1600/Math.max(natural.width,natural.height));
      const viewport=page.getViewport({scale});if(!Number.isFinite(viewport.width)||!Number.isFinite(viewport.height)||viewport.width<1||viewport.height<1||viewport.width*viewport.height>2600000)throw new Error('Render dimensions');
      const canvas=createCanvas(Math.ceil(viewport.width),Math.ceil(viewport.height));
      try{
       await page.render({canvasContext:canvas.getContext('2d'),viewport,background:'rgb(255,255,255)'}).promise;
       if(!ocr){const {createWorker}=await import('tesseract.js');const {default:english}=await import('@tesseract.js-data/eng');ocr=await createWorker('eng',1,{langPath:english.langPath,gzip:true,cacheMethod:'none',logger:()=>{},errorHandler:()=>{}});}
       const png=canvas.toBuffer('image/png');try{const result=await ocr.recognize(png);const recognized=result.data.text.trim();if(recognized){pageText=recognized;notes.push(`Page ${i}: local English OCR used; recognition may be wrong.`);}else notes.push(`Page ${i}: no readable OCR text.`);}finally{png.fill(0);}
      }finally{canvas.width=1;canvas.height=1;}
     }catch{notes.push(`Page ${i}: rendering/OCR failed; this page is incomplete.`);}
    }else notes.push(`Page ${i}: OCR not attempted after the 3-page OCR limit; any selectable text was retained.`);
   }
   // AcroForm values can be absent from ordinary page text. Never run JavaScript/XFA.
   try{const annotations=await page.getAnnotations({intent:'display'});const fields=annotations.slice(0,100).filter(a=>a.fieldName&&a.fieldValue!==undefined).map(a=>`${String(a.fieldName).slice(0,120)}: ${String(a.fieldValue).slice(0,1000)}`).join('\n');if(fields)pageText+=`\nForm fields:\n${fields}`;}catch{notes.push(`Page ${i}: form values unavailable.`);}
   if(pageText.trim())readable=true;
   if(add(`\n[Page ${i}]\n${pageText||'[No readable text extracted]'}\n`)){notes.push('Text truncated at 20000 characters.');break;}
  }catch{notes.push(`Page ${i}: extraction failed; page omitted.`);}
  finally{page?.cleanup();}
 }
 if(!readable)throw new Error('No readable text');
 const summary=`PDF extraction: ${doc.numPages} page(s); text/OCR output is bounded and may be partial. ${notes.join(' ')}`.slice(0,3000);
 parentPort.postMessage({text,summary});
}catch{parentPort.postMessage({error:true});}
finally{await ocr?.terminate();await task?.destroy();}
