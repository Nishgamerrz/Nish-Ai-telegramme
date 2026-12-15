import {parseRichUpload} from './richFiles.js';
import {readImageText} from './imageReader.js';
export const isImageUpload=filename=>['png','jpg','jpeg','webp','gif','tif','tiff'].includes(filename.split('.').at(-1).toLowerCase());
export const shouldRefreshExtraction=filename=>isImageUpload(filename)||/\.(?:pdf|xlsx|xlsm|ods)$/i.test(filename);
// Shared path for Telegram uploads and explicitly selected database files.
export async function extractUserUpload({filename,buffer,media,signal}){
 const extension=filename.split('.').at(-1).toLowerCase();
 if(!isImageUpload(filename))return parseRichUpload({filename,buffer,signal});
 let content,usedOcr=false;
 if(media?.vision){try{content=await media.vision(buffer,extension,{signal});}catch{if(signal?.aborted)throw new Error('Cancelled');}}
 if(!content){content=await readImageText(buffer,{signal});usedOcr=true;}
 return {files:[{filename:filename+'.txt',content}],summaryNote:usedOcr?'Local English OCR extracted image text into the workspace. This is imperfect text recognition, not general image understanding.':'Vision interpretation (untrusted, can be wrong); not payment verification.'};
}
