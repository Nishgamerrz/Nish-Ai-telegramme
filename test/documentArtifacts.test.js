import {test} from 'node:test';
import assert from 'node:assert/strict';
import {unzipSync,strFromU8} from 'fflate';
import {posix} from 'node:path';
import {Parser} from 'htmlparser2';
import {createDocumentArtifact} from '../src/documentArtifacts.js';
import {artifactToTelegramBuffer} from '../src/fileTools.js';
import {parseRichUpload} from '../src/richFiles.js';
const calls=[
 {name:'create_pptx_file',args:{filename:'trees.pptx',background:'#f7fff9',foreground:'#123456',accent:'#127845',slides:[{title:'Tree biology',body:'Roots anchor trees.\nLeaves capture light.'},{title:'Conservation',body:'Protect native forests.'}]}},
 {name:'create_odt_file',args:{filename:'trees.odt',title:'Tree biology',paragraphs:['Roots anchor trees.','Protect native forests.']}},
 {name:'create_epub_file',args:{filename:'trees.epub',title:'Tree biology',chapters:[{title:'Roots',paragraphs:['Roots anchor trees.']},{title:'Conservation',paragraphs:['Protect native forests.']}]}}
];
test('PPTX/ODT/EPUB are real packages and roundtrip readable content through bounded readers',async()=>{
 for(const call of calls){
  const file=artifactToTelegramBuffer(createDocumentArtifact(call));assert.ok(file);
  try{
   const entries=unzipSync(file.buffer);const text=await parseRichUpload({filename:file.filename,buffer:file.buffer});
   assert.match(text.files[0].content,/Roots anchor trees/);assert.match(text.files[0].content,/Protect native forests/);
   if(call.name==='create_pptx_file'){
    assert.ok(entries['ppt/presentation.xml']);assert.ok(entries['ppt/slides/slide2.xml']);assert.ok(entries['ppt/theme/theme1.xml']);
    for(const [path,bytes] of Object.entries(entries).filter(([name])=>name.endsWith('.rels'))){
     const dir=path==='_rels/.rels'?'':posix.dirname(path).replace(/\/_rels$/,'');
     new Parser({onopentag(name,a){if(name==='Relationship')assert.ok(entries[posix.normalize(posix.join(dir,a.Target))],`${path} -> ${a.Target}`);}},{xmlMode:true}).end(strFromU8(bytes));
    }
   }else{
    assert.equal(file.buffer.readUInt16LE(8),0,'mimetype must be stored, not compressed');
    assert.equal(file.buffer.subarray(30,38).toString(),'mimetype','mimetype must be first');
    assert.equal(strFromU8(entries.mimetype),file.mediaType);
    if(call.name==='create_epub_file'){assert.ok(entries['EPUB/nav.xhtml']);assert.match(strFromU8(entries['EPUB/package.opf']),/<itemref idref="ch1"\/><itemref idref="ch2"\/>/);}
   }
  }finally{file.buffer.fill(0);}
 }
});
test('document encoders reject unsafe names, unknown schema, invalid colors and oversized content',()=>{
 for(const call of calls){
  assert.throws(()=>createDocumentArtifact({...call,args:{...call.args,filename:'../'+call.args.filename}}));
  assert.throws(()=>createDocumentArtifact({...call,args:{...call.args,tenant:'another-user'}}));
 }
 assert.throws(()=>createDocumentArtifact({...calls[0],args:{...calls[0].args,background:'url(http://example.test)'}}));
 assert.throws(()=>createDocumentArtifact({...calls[0],args:{...calls[0].args,slides:Array(13).fill(calls[0].args.slides[0])}}));
 assert.throws(()=>createDocumentArtifact({...calls[1],args:{...calls[1].args,paragraphs:['x'.repeat(19000)]}}));
 assert.throws(()=>createDocumentArtifact({...calls[2],args:{...calls[2].args,language:'" onload="bad'}}));
 const escaped=createDocumentArtifact({...calls[2],args:{...calls[2].args,title:'<script>bad</script>'}});
 const epub=unzipSync(Buffer.from(escaped.content,'base64'));assert.doesNotMatch(strFromU8(epub['EPUB/package.opf']),/<script>/);
});
