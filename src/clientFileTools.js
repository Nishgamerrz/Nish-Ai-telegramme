import {createDocumentArtifact,DOCUMENT_TOOLS} from './documentArtifacts.js';
import {createOfficeArtifact} from './officeArtifacts.js';
import {artifactToTelegramBuffer,sanitizeWorkspacePath} from './fileTools.js';
import {validateSvg} from './svgSafety.js';
export const CLIENT_FILE_TOOLS=['create_text_file','create_svg_image','create_docx_file','create_xlsx_file',...DOCUMENT_TOOLS];
// Client-owned inert artifact production. Never filesystem writes or program execution.
export function executeClientFileTool(call,{allowText=false,allowSvg=false,collectArtifact,redact=value=>value}){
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
  if(!args||Array.isArray(args)||typeof args!=='object'||Object.keys(args).some(key=>!['filename',svg?'svg':'content'].includes(key)))throw new Error();
  if(typeof args.filename!=='string'||args.filename!==sanitizeWorkspacePath(args.filename)||args.filename.length>120)throw new Error();
  const content=args[svg?'svg':'content'];
  if(typeof content!=='string'||!content.trim()||content.length>900000)throw new Error();
  if(svg&&!/\.svg$/i.test(args.filename)||!svg&&/\.(?:pdf|svg)$/i.test(args.filename))throw new Error();
  const artifact={filename:args.filename,content,mediaType:svg?'image/svg+xml':undefined};
  const checked=artifactToTelegramBuffer(artifact);if(!checked)throw new Error();
  try{if(svg)validateSvg(checked.buffer.toString('utf8'));}finally{checked.buffer.fill(0);}
  if(collectArtifact(artifact)!==true)throw new Error();
  return {ok:true,content:JSON.stringify({filename:args.filename,state:'artifact accepted; rendering and Telegram delivery are still pending'})};
 }catch{return {ok:false,error:'File tool requires a currently requested supported artifact, valid filename/content, and available quota. No delivery confirmed.'};}
}
