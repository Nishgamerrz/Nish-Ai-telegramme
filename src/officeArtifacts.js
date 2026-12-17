import {zipSync,strToU8} from 'fflate';
import {sanitizeWorkspacePath} from './fileTools.js';
const esc=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const xml=body=>'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'+body;
const rels=(type,target)=>xml(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/></Relationships>`);
// Small real OOXML encoders, not text renamed to a binary extension.
export function createOfficeArtifact(call){
 const args=call.args,docx=call.name==='create_docx_file';
 if(!['create_docx_file','create_xlsx_file'].includes(call.name)||!args||typeof args!=='object'||Array.isArray(args))throw new Error('Invalid office tool');
 const allowed=docx?['filename','title','paragraphs']:['filename','sheetName','rows'];
 if(Object.keys(args).some(key=>!allowed.includes(key))||typeof args.filename!=='string'||args.filename!==sanitizeWorkspacePath(args.filename)||!args.filename.toLowerCase().endsWith(docx?'.docx':'.xlsx'))throw new Error('Invalid office filename/schema');
 const encoded=JSON.stringify(args);
 if(encoded.length>18000||/\\u00(?:0[0-8bcef]|1[0-9a-f])/i.test(encoded))throw new Error('Office content limit');
 const parts={};let main,mime;
 if(docx){
  if(!Array.isArray(args.paragraphs)||!args.paragraphs.length||args.paragraphs.length>80||args.paragraphs.some(p=>typeof p!=='string')||(args.title!==undefined&&typeof args.title!=='string'))throw new Error('Paragraph limit');
  const paragraph=(text,title=false)=>`<w:p>${title?'<w:pPr><w:spacing w:after="240"/></w:pPr>':''}<w:r>${title?'<w:rPr><w:b/><w:sz w:val="36"/></w:rPr>':''}<w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p>`;
  parts['word/document.xml']=xml(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${args.title?paragraph(args.title,true):''}${args.paragraphs.map(p=>paragraph(p)).join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body></w:document>`);
  main='/word/document.xml';mime='application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
  parts['_rels/.rels']=rels('officeDocument','word/document.xml');
 }else{
  const name=args.sheetName??'Sheet1';
  if(typeof name!=='string'||!name.trim()||name.length>31||/[\\/?*\[\]:]/.test(name)||!Array.isArray(args.rows)||!args.rows.length||args.rows.length>100||args.rows.some(row=>!Array.isArray(row)||row.length>20||row.some(v=>!['string','number','boolean'].includes(typeof v)||(typeof v==='number'&&!Number.isFinite(v)))))throw new Error('Spreadsheet limits');
  if(!args.rows.some(row=>row.some(v=>String(v).trim())))throw new Error('Empty spreadsheet');
  const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  parts['xl/workbook.xml']=xml(`<workbook xmlns="${ns}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${esc(name)}" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  parts['xl/_rels/workbook.xml.rels']=rels('worksheet','worksheets/sheet1.xml');
  parts['xl/worksheets/sheet1.xml']=xml(`<worksheet xmlns="${ns}"><sheetData>${args.rows.map((row,i)=>`<row r="${i+1}">${row.map((value,j)=>{const ref=`${String.fromCharCode(65+j)}${i+1}`;return typeof value==='number'?`<c r="${ref}"><v>${value}</v></c>`:typeof value==='boolean'?`<c r="${ref}" t="b"><v>${value?1:0}</v></c>`:`<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(value)}</t></is></c>`;}).join('')}</row>`).join('')}</sheetData></worksheet>`);
  main='/xl/workbook.xml';mime='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';
  parts['_rels/.rels']=rels('officeDocument','xl/workbook.xml');
 }
 parts['[Content_Types].xml']=xml(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="${main}" ContentType="${mime}"/>${docx?'':'<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'}</Types>`);
 const buffer=Buffer.from(zipSync(Object.fromEntries(Object.entries(parts).map(([path,value])=>[path,strToU8(value)])),{level:6}));
 if(buffer.length>300000){buffer.fill(0);throw new Error('Office output limit');}
 try{return {filename:args.filename,encoding:'base64',mediaType:docx?'application/vnd.openxmlformats-officedocument.wordprocessingml.document':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',content:buffer.toString('base64')};}finally{buffer.fill(0);}
}
