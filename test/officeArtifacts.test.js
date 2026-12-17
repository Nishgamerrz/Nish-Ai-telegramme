import {test} from 'node:test';
import assert from 'node:assert/strict';
import {unzipSync,strFromU8} from 'fflate';
import {createOfficeArtifact} from '../src/officeArtifacts.js';
import {artifactToTelegramBuffer} from '../src/fileTools.js';
import {parseRichUpload} from '../src/richFiles.js';
import {executeClientFileTool} from '../src/clientFileTools.js';
test('real DOCX and XLSX encoders roundtrip through existing bounded Office readers',async()=>{
 const calls=[{name:'create_docx_file',args:{filename:'trees.docx',title:'Trees & forests',paragraphs:['Roots anchor trees.','Leaves capture light.']}},{name:'create_xlsx_file',args:{filename:'trees.xlsx',sheetName:'Trees',rows:[['Species','Count'],['Oak',3],['=1+1',true]]}}];
 for(const call of calls){
  const artifact=createOfficeArtifact(call);const file=artifactToTelegramBuffer(artifact);assert.ok(file);
  try{
   assert.equal(file.buffer.subarray(0,4).toString('hex'),'504b0304');
   const zip=unzipSync(file.buffer);assert.ok(zip['[Content_Types].xml']);
   const extracted=await parseRichUpload({filename:file.filename,buffer:file.buffer});
   assert.match(extracted.files[0].content,call.name==='create_docx_file'?/Roots anchor trees/:/Oak/);
   if(call.name==='create_xlsx_file'){
    const xml=strFromU8(zip['xl/worksheets/sheet1.xml']);assert.match(xml,/t="inlineStr"/);assert.match(xml,/=1\+1/);assert.doesNotMatch(xml,/<f[ >]/);
   }
  }finally{file.buffer.fill(0);}
 }
});
test('Office tools enforce quotas, real encoders and text-only permission without leaking configured secrets',()=>{
 const collected=[];const opts={allowText:true,collectArtifact:file=>{collected.push(file);return true;},redact:text=>text.replaceAll('fixture-secret','[REDACTED]')};
 const call={name:'create_docx_file',args:{filename:'safe.docx',paragraphs:['fixture-secret']}};
 assert.equal(executeClientFileTool(call,opts).ok,true);
 const parts=unzipSync(Buffer.from(collected[0].content,'base64'));assert.doesNotMatch(strFromU8(parts['word/document.xml']),/fixture-secret/);
 assert.equal(executeClientFileTool(call,{...opts,allowText:false}).ok,false);
 for(const invalid of [
  {...call,args:{...call.args,filename:'../../private.docx'}},
  {...call,args:{...call.args,paragraphs:Array(81).fill('x')}},
  {name:'create_xlsx_file',args:{filename:'bad.xlsx',rows:Array(101).fill(['x'])}},
  {name:'create_xlsx_file',args:{filename:'bad.xlsx',rows:[[{formula:'1+1'}]]}},
  {name:'create_xlsx_file',args:{filename:'bad.xlsx',rows:[['x']],sheetName:'a/b'}},
 ])assert.equal(executeClientFileTool(invalid,opts).ok,false);
});
