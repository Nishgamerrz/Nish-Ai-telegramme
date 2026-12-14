import { parentPort, workerData } from 'node:worker_threads';
try {
  const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task=getDocument({verbosity:0,data:new Uint8Array(workerData),isEvalSupported:false,useSystemFonts:false,disableFontFace:true,useWorkerFetch:false,stopAtErrors:true});
  const doc=await task.promise;
  if(doc.numPages>20)throw new Error('Page limit');
  let text='';for(let i=1;i<=doc.numPages;i++){
    const page=await doc.getPage(i),content=await page.getTextContent();
    text+=content.items.map(x=>x.str || '').join(' ')+'\n';
    if(text.length>20000)throw new Error('Text limit');page.cleanup();
  }
  await task.destroy();if(!text.trim())throw new Error('No text');parentPort.postMessage({text});
}catch{parentPort.postMessage({error:true});}
