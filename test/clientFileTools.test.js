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
test('text handoff accepts server-schema mediaType and ordered append/final chunks without early attachments',()=>{
 const files=[],textFileBuffers=new Map();const options={allowText:true,textFileBuffers,collectArtifact:artifact=>{files.push(artifact);return true;}};
 const run=args=>executeClientFileTool({name:'create_text_file',args},options);
 assert.equal(run({filename:'he.txt',content:'he',mediaType:'text/plain',append:false,final:true}).ok,true);assert.equal(files[0].content,'he');
 assert.equal(run({filename:'parts.txt',content:'hel',mediaType:'text/plain',final:false}).ok,true);assert.equal(files.length,1);
 assert.equal(run({filename:'parts.txt',content:'lo',append:true,final:true}).ok,true);assert.equal(files[1].content,'hello');assert.equal(textFileBuffers.size,0);
});
test('text chunks are isolated, bounded, metadata-consistent and cannot disguise binaries or overwrite pending work',()=>{
 const textFileBuffers=new Map(),files=[];const options={allowText:true,textFileBuffers,collectArtifact:a=>{files.push(a);return true;}};
 const run=args=>executeClientFileTool({name:'create_text_file',args},options);
 assert.equal(run({filename:'a.txt',content:'hello',final:false}).ok,true);
 for(const args of [
  {filename:'a.txt',content:'replace',append:false},
  {filename:'missing.txt',content:'x',append:true},
  {filename:'a.txt',content:'x',append:true,mediaType:'text/html'},
  {filename:'a.txt',content:'x',append:'yes'},
  {filename:'a.txt',content:'x',final:'false'},
  {filename:'a.txt',content:'x'.repeat(15001),append:true},
  {filename:'fake.pdf',content:'x',final:false},
  {filename:'fake.exe',content:'x',mediaType:'text/plain',final:false},
  {filename:'a.txt',content:'x',append:true,scope:'other-chat'},
 ])assert.equal(run(args).ok,false);
 assert.equal(textFileBuffers.get('a.txt').content,'hello');assert.equal(files.length,0);
 assert.equal(executeClientFileTool({name:'create_text_file',args:{filename:'a.txt',content:'x',append:true}},{...options,textFileBuffers:new Map()}).ok,false);
 assert.equal(run({filename:'a.txt',content:' ',append:true,final:false}).ok,true);
 assert.equal(run({filename:'a.txt',content:'world',append:true}).ok,true);assert.equal(files[0].content,'hello world');assert.equal(textFileBuffers.size,0);
});
test('pending text buffers enforce aggregate bounds without discarding earlier accepted chunks',()=>{
 const textFileBuffers=new Map();const options={allowText:true,textFileBuffers,collectArtifact:()=>true};
 const run=args=>executeClientFileTool({name:'create_text_file',args},options);
 for(let i=0;i<12;i++)assert.equal(run({filename:'large.txt',content:'a'.repeat(15000),append:i>0,final:false}).ok,true);
 assert.equal(run({filename:'large.txt',content:'x',append:true,final:false}).ok,false);assert.equal(textFileBuffers.get('large.txt').content.length,180000);
 assert.equal(run({filename:'other.txt',content:'x',final:false}).ok,false);assert.equal(textFileBuffers.size,1);
});
