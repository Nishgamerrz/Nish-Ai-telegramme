import {createDocumentArtifact,DOCUMENT_TOOLS} from './documentArtifacts.js';
import {createOfficeArtifact} from './officeArtifacts.js';
import {artifactToTelegramBuffer,sanitizeWorkspacePath,guessMediaType} from './fileTools.js';
import {validateSvg} from './svgSafety.js';
export const CLIENT_FILE_TOOLS=['create_text_file','create_svg_image','create_docx_file','create_xlsx_file',...DOCUMENT_TOOLS];
// Client-owned inert artifact production. Never filesystem writes or program execution.
export function executeClientFileTool(call,{allowText=false,allowSvg=false,collectArtifact,textFileBuffers,redact=value=>value}){
 try{
  if(['create_docx_file','create_xlsx_file',...DOCUMENT_TOOLS].includes(call.name)){
    if(!allowText)throw new Error();
    const safeCall={...call,args:JSON.parse(JSON.stringify(call.args,(_key,value)=>typeof value==='string'?redact(value):value))};
    const artifact=DOCUMENT_TOOLS.includes(call.name)?createDocumentArtifact(safeCall):createOfficeArtifact(safeCall);
    if(collectArtifact(artifact)!==true)throw new Error();
    return {ok:true,content:JSON.stringify({filename:artifact.filename,state:'office artifact accepted; validation and delivery pending'})};
  }
  const svg=call.name==='create_svg_image';
  if(!CLIENT_FILE_TOOLS.includes(call.name)||!(svg?allowSvg:allowText))throw new Error();
  const args=call.args;
  if(!args||Array.isArray(args)||typeof args!=='object'||Object.keys(args).some(key=>!(svg?['filename','svg']:['filename','content','mediaType','append','final']).includes(key)))throw new Error();
  if(typeof args.filename!=='string'||args.filename!==sanitizeWorkspacePath(args.filename)||args.filename.length>120)throw new Error();
  const content=args[svg?'svg':'content'];
  if(typeof content!=='string'||!content.length||(svg&&!content.trim())||content.length>900000)throw new Error();
  if(svg&&!/\.svg$/i.test(args.filename)||!svg&&/\.(?:pdf|svg)$/i.test(args.filename))throw new Error();
  let assembled=content,mediaType=svg?'image/svg+xml':args.mediaType;
  let previous,key;
  if(!svg){
    if(args.append!==undefined&&typeof args.append!=='boolean'||args.final!==undefined&&typeof args.final!=='boolean')throw new Error();
    key=args.filename.toLowerCase();previous=textFileBuffers?.get(key);
    if(args.append===true&&!previous||args.append!==true&&previous)throw new Error();
    mediaType=mediaType??previous?.mediaType??guessMediaType(args.filename);
    if(typeof mediaType!=='string')throw new Error();mediaType=mediaType.toLowerCase();
    if(previous&&(previous.filename!==args.filename||previous.mediaType!==mediaType))throw new Error();
    const probe=artifactToTelegramBuffer({filename:args.filename,mediaType,content:'validation'});
    if(!probe)throw new Error();probe.buffer.fill(0);
    const chunked=args.append!==undefined||args.final!==undefined||previous;
    if(chunked&&content.length>15000)throw new Error();
    assembled=(previous?.content||'')+content;
    if(chunked&&assembled.length>180000)throw new Error();
    if(args.final===false){
      if(!textFileBuffers||(!previous&&textFileBuffers.size>=4))throw new Error();
      const total=[...textFileBuffers.values()].reduce((n,f)=>n+f.content.length,0)-(previous?.content.length||0)+assembled.length;
      if(total>180000)throw new Error();
      textFileBuffers.set(key,{filename:args.filename,mediaType,content:assembled});
      return {ok:true,content:JSON.stringify({filename:args.filename,pending:true,characters:assembled.length,state:'chunk buffered only; no artifact or delivery yet'})};
    }
  }
  const artifact={filename:args.filename,content:redact(assembled),mediaType};
  const checked=artifactToTelegramBuffer(artifact);if(!checked)throw new Error();
  try{if(svg)validateSvg(checked.buffer.toString('utf8'));}finally{checked.buffer.fill(0);}
  if(collectArtifact(artifact)!==true)throw new Error();
  if(!svg)textFileBuffers?.delete(key);
  return {ok:true,content:JSON.stringify({filename:args.filename,state:'artifact accepted; rendering and Telegram delivery are still pending'})};
 }catch{return {ok:false,error:'File tool requires a currently requested supported artifact, valid filename/content, and available quota. No delivery confirmed.'};}
}
