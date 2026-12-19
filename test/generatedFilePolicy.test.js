import {test} from 'node:test';
import assert from 'node:assert/strict';
import {GENERATED_FILE_RULE,cleanGeneratedText} from '../src/generatedFilePolicy.js';
import {artifactToTelegramBuffer,parseUploadedFileBuffer} from '../src/fileTools.js';
import {createNishAiClient} from '../src/nishAiClient.js';
test('generated text and SVG lose standalone vendor credits, not legitimate content or uploads',()=>{
 assert.equal(cleanGeneratedText('Trees\nCreated by Nish AI\nDetails'),'Trees\n\nDetails');
 assert.equal(cleanGeneratedText('Trees\r\n# Powered by Nish Productions!\r\nDetails'),'Trees\r\n\nDetails');
 const svg='<svg><text x="10">Trees overview</text><text x="10" y="80">Created by Nish AI</text></svg>';
 const generated=artifactToTelegramBuffer({filename:'trees.svg',mediaType:'image/svg+xml',content:svg});
 assert.match(generated.buffer.toString(),/Trees overview/);assert.doesNotMatch(generated.buffer.toString(),/Created by/);generated.buffer.fill(0);
 assert.equal(cleanGeneratedText('<p>Created by Nish AI</p><p>Trees</p>'),'<p>Trees</p>');
 const reference='An article discussing Nish AI and documents created by Nish AI for comparison.';
 assert.equal(cleanGeneratedText(reference),reference);
 assert.equal(parseUploadedFileBuffer({filename:'original.txt',buffer:Buffer.from('Created by Nish AI')}).files[0].content,'Created by Nish AI');
 const pdf=Buffer.from('%PDF-1.4 opaque Created by Nish AI');
 const result=artifactToTelegramBuffer({filename:'raw.pdf',mediaType:'application/pdf',encoding:'base64',content:pdf.toString('base64')});
 assert.deepEqual(result.buffer,pdf);result.buffer.fill(0);
});
test('live no-branding/custom-layout rule survives maximum context and tool continuation',async()=>{
 const payloads=[];
 const ai=createNishAiClient({apiUrl:'https://example.test/ai',apiToken:'fake-test-only',fetchImpl:async(url,init)=>{
  const payload=JSON.parse(init.body);payloads.push(payload);
  const event=payloads.length===1?{type:'handoff',continuation:[{role:'assistant',content:'read'}],calls:[{callId:'one',name:'read_workspace_file',args:{path:'notes.txt'}}]}:{type:'done'};
  return new Response(`data: ${JSON.stringify(event)}\n\n`,{headers:{'content-type':'text/event-stream'}});
 }});
 await ai.streamChat({currentUserRequest:'Make a custom trees PDF',fileOutputRequested:true,messages:[{role:'user',content:'x'.repeat(10000)+' Make a custom trees PDF'}],workspaceFiles:[{filename:'notes.txt',content:'Trees'}]});
 assert.equal(payloads.length,2);
 for(const payload of payloads){const text=payload.messages.at(-1).content;assert.ok(text.length<=8000);assert.ok(text.includes(GENERATED_FILE_RULE));assert.ok(text.endsWith('\n\nMake a custom trees PDF'));assert.equal(payload.currentUserRequest,'Make a custom trees PDF');assert.match(text,/Make a custom trees PDF/);assert.match(text,/original layout/);assert.match(text,/metadata/);}
});
test('base64 SVG vendor footer is stripped before actual raster/PDF rendering while subject text survives',async()=>{
 const {rasterizeArtifact}=await import('../src/richFiles.js');const {PDFDocument}=await import('pdf-lib');
 const svg='<svg xmlns="http://www.w3.org/2000/svg" width="300" height="160"><rect width="300" height="160" fill="white"/><text x="10" y="40">India guide</text><text x="10" y="130">Powered by Nish Productions</text></svg>';
 const file=artifactToTelegramBuffer({filename:'guide.svg',encoding:'base64',content:Buffer.from(svg).toString('base64'),mediaType:'image/svg+xml'});
 try{
  assert.match(file.buffer.toString(),/India guide/);assert.doesNotMatch(file.buffer.toString(),/Powered by/);
  const pdf=await rasterizeArtifact(file,{pdf:true});
  try{const doc=await PDFDocument.load(pdf.buffer,{updateMetadata:false});assert.equal(doc.getPageCount(),1);assert.equal(doc.getCreator(),'');assert.equal(doc.getProducer(),'');}finally{pdf.buffer.fill(0);}
 }finally{file.buffer.fill(0);}
});
test('illustration guidance requests a composed visible sunset without forcing a template or overriding minimal style',()=>{
 assert.match(GENERATED_FILE_RULE,/sun near the horizon/);assert.match(GENERATED_FILE_RULE,/explicitly minimal/);assert.match(GENERATED_FILE_RULE,/layer order/);assert.match(GENERATED_FILE_RULE,/solid opaque colors/);assert.match(GENERATED_FILE_RULE,/do not claim a visual inspection/i);assert.match(GENERATED_FILE_RULE,/not replace original artwork with a fixed sunset template/);
});
