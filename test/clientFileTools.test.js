import {test} from 'node:test';
import assert from 'node:assert/strict';
import {executeClientFileTool} from '../src/clientFileTools.js';
test('client file tools produce actual inert artifacts only with current permission and valid schema',()=>{
 const files=[];const options={allowText:true,allowSvg:true,collectArtifact:file=>{files.push(file);return true;}};
 assert.equal(executeClientFileTool({name:'create_text_file',args:{filename:'trees.md',content:'# Trees\nRoots and leaves.'}},options).ok,true);
 assert.equal(files[0].content,'# Trees\nRoots and leaves.');
 for(const call of [
  {name:'create_text_file',args:{filename:'../../secret.md',content:'x'}},
  {name:'create_text_file',args:{filename:'fake.pdf',content:'placeholder'}},
  {name:'create_text_file',args:{filename:'fake.xlsx',content:'placeholder'}},
  {name:'create_text_file',args:{filename:'x.md',content:'x',scope:'another-user'}},
  {name:'create_svg_image',args:{filename:'x.svg',svg:'<svg><image href="http://localhost/x"/></svg>'}},
 ])assert.equal(executeClientFileTool(call,options).ok,false);
 assert.equal(files.length,1);
 const call={name:'create_text_file',args:{filename:'x.md',content:'x'}};
 assert.equal(executeClientFileTool(call,{...options,allowText:false}).ok,false);
 assert.equal(executeClientFileTool(call,{...options,collectArtifact:()=>false}).ok,false);
});
