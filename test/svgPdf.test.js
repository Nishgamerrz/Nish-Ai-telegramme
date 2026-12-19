import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PDFDocument} from 'pdf-lib';
import {rasterizeArtifact} from '../src/richFiles.js';
import {validateSvg} from '../src/svgSafety.js';
const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600"><!-- AI custom page --><defs><linearGradient id="shade"><stop stop-color="#124522"/><stop offset="1" stop-color="#6bfabe"/></linearGradient><g id="leaf"><circle r="10" fill="green"/></g></defs><rect width="400" height="600" fill="url(#shade)"/><use href="#leaf" x="30" y="30"/><text x="30" y="100" font-size="32" fill="white">Trees</text></svg>`;
test('AI-drawn local gradients/references convert to unbranded PDF canvas, without a layout template',async()=>{
 validateSvg(svg);
 const output=await rasterizeArtifact({filename:'trees.svg',mediaType:'image/svg+xml',buffer:Buffer.from(svg)},{pdf:true});
 try{assert.equal(output.filename,'trees.pdf');assert.equal(output.mediaType,'application/pdf');const doc=await PDFDocument.load(output.buffer,{updateMetadata:false});assert.equal(doc.getPageCount(),1);assert.equal(doc.getAuthor(),'');assert.equal(doc.getCreator(),'');assert.equal(doc.getProducer(),'');assert.deepEqual(doc.getPage(0).getSize(),{width:400,height:600});}finally{output.buffer.fill(0);}
});
test('SVG resources remain self-contained; scripts/DTD/escaped CSS/external links/images reject',()=>{
 for(const source of [
 '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg/>',
 '<svg><script/></svg>', '<svg><foreignObject/></svg>',
 '<svg><image href="https://example.com/image.png"/></svg>',
 '<svg><use href="https://example.com/x#id"/></svg>',
 '<svg><use href="&#104;ttps://example.com/x"/></svg>',
 '<svg><rect fill="url(https://example.com/a)"/></svg>',
 '<svg><style>@import "https://example.com/a";</style></svg>',
 '<svg><style>rect{fill:u\\72l(https://example.com/a)}</style></svg>',
 '<svg><rect onclick="run()"/></svg>',
 '<?xml-stylesheet href="https://example.com/x"?><svg/>',
 ])assert.throws(()=>validateSvg(source),source);
});
test('base64 SVG with inert CDATA styles, gradients and nbsp reaches the real PDF renderer',async()=>{
 const {artifactToTelegramBuffer}=await import('../src/fileTools.js');
 const source='<svg xmlns="http://www.w3.org/2000/svg" width="300" height="500"><style><![CDATA[text{fill:white}]]></style><defs><linearGradient id="g"><stop stop-color="green"/><stop offset="1" stop-color="lime"/></linearGradient></defs><rect width="300" height="500" fill="url(#g)"/><text x="20" y="50">Trees&nbsp;Guide</text></svg>';
 const file=artifactToTelegramBuffer({filename:'trees.svg',mediaType:'application/octet-stream',encoding:'base64',content:Buffer.from(source).toString('base64').match(/.{1,60}/g).join('\n')});
 assert.ok(file);assert.equal(file.mediaType,'image/svg+xml');
 try{const output=await rasterizeArtifact(file,{pdf:true});try{const doc=await PDFDocument.load(output.buffer,{updateMetadata:false});assert.deepEqual(doc.getPage(0).getSize(),{width:300,height:500});assert.equal(doc.getCreator(),'');}finally{output.buffer.fill(0);}}finally{file.buffer.fill(0);}
 assert.equal(artifactToTelegramBuffer({filename:'bad.svg',encoding:'base64',content:'!!!!'}),null);
 assert.throws(()=>validateSvg('<svg><style><![CDATA[@import "https://example.com/x";]]></style></svg>'));
});
test('bundled fonts render visible text in minimal containers rather than blank output',async()=>{
 const {default:sharp}=await import('sharp');
 const {existsSync}=await import('node:fs');
 assert.ok(existsSync(new URL('../assets/fonts/NotoSans-Regular.ttf',import.meta.url)));
 const render=async text=>{
  const file={filename:'readable.svg',mediaType:'image/svg+xml',buffer:Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="500" height="150"><rect width="500" height="150" fill="white"/><text x="15" y="80" fill="black" font-family="Noto Sans" font-size="36">${text}</text></svg>`)};
  const png=await rasterizeArtifact(file);try{return await sharp(png.buffer).raw().toBuffer();}finally{png.buffer.fill(0);}
 };
 const blank=await render(''),letters=await render('Delhi India 123');
 assert.notDeepEqual(letters,blank);assert.ok(letters.filter(x=>x<128).length>500);
 // Different letters must not collapse into identical missing-glyph boxes.
 assert.notDeepEqual(await render('iiii'),await render('WWWW'));
});
test('bounded page assembler rejects unsafe/incomplete types and respects cancellation',async()=>{
 const {assembleSvgPdf}=await import('../src/richFiles.js');
 const good={filename:'page.svg',mediaType:'image/svg+xml',buffer:Buffer.from(svg)};
 await assert.rejects(()=>assembleSvgPdf([good]),/limit/);
 await assert.rejects(()=>assembleSvgPdf(Array(13).fill(good)),/limit/);
 await assert.rejects(()=>assembleSvgPdf([good,{...good,mediaType:'text/plain'}]),/limit/);
 const abort=new AbortController();abort.abort();
 await assert.rejects(()=>assembleSvgPdf([good,good],{signal:abort.signal}));
 await assert.rejects(()=>assembleSvgPdf([good,{...good,buffer:Buffer.from('<svg><image href="file:///etc/passwd"/></svg>')}]),/Unsupported/);
});
test('five-page assembly does not re-admit its own CPU load between pages and still rejects pressure at job start',async()=>{
 const {assembleSvgPdf}=await import('../src/richFiles.js');
 const {resourceBudget}=await import('../src/resourceBudget.js');
 const original=resourceBudget.check;let admissions=0;
 const pages=Array.from({length:5},(_,i)=>({filename:'page.svg',mediaType:'image/svg+xml',buffer:Buffer.from(svg.replace('Trees',`Trees page ${i+1}`))}));
 resourceBudget.check=()=>++admissions===1?{allowed:true,reason:null}:{allowed:false,reason:'cpu'};
 try{
  const output=await assembleSvgPdf(pages);
  try{assert.equal(admissions,1);const doc=await PDFDocument.load(output.buffer);assert.equal(doc.getPageCount(),5);assert.equal(doc.getCreator(),'');}finally{output.buffer.fill(0);}
  await assert.rejects(()=>assembleSvgPdf(pages),/Resource pressure/);
  resourceBudget.check=()=>({allowed:true});
  // Denied admission and completed jobs must both release the single processing slot.
  const next=await rasterizeArtifact(pages[0],{pdf:true});next.buffer.fill(0);
 }finally{resourceBudget.check=original;}
});
test('detailed five-page PDF can exceed a single-page cap but remains within the aggregate document bound',async()=>{
 const {detailedSvgPage}=await import('./fixtures/detailedSvg.js');
 const {assembleSvgPdf,MAX_ASSEMBLED_PDF_BYTES}=await import('../src/richFiles.js');
 const pages=Array.from({length:5},(_,i)=>detailedSvgPage(i));
 const output=await assembleSvgPdf(pages);
 try{
  assert.ok(output.buffer.length>900000,'fixture reproduces old aggregate rejection');assert.ok(output.buffer.length<=MAX_ASSEMBLED_PDF_BYTES);
  const pdf=await PDFDocument.load(output.buffer,{updateMetadata:false});assert.equal(pdf.getPageCount(),5);assert.equal(pdf.getCreator(),'');assert.equal(pdf.getAuthor(),'');
  for(const page of pdf.getPages())assert.deepEqual(page.getSize(),{width:1100,height:1500});
 }finally{output.buffer.fill(0);for(const page of pages)page.buffer.fill(0);}
});
test('aggregate PDF allowance remains bounded rather than accepting arbitrarily many detailed bytes',async()=>{
 const {detailedSvgPage}=await import('./fixtures/detailedSvg.js');const {assembleSvgPdf}=await import('../src/richFiles.js');
 const page=detailedSvgPage(0);
 try{await assert.rejects(()=>assembleSvgPdf(Array(12).fill(page)),/Assembled PDF output limit/);}finally{page.buffer.fill(0);}
});
test('undefined SVG paints and symbols fail instead of silently dropping the scene; forward local references work',async()=>{
 const {validateSvg}=await import('../src/svgSafety.js');
 for(const body of ['<rect width="100" height="100" fill="url(#sky)"/>','<use href="#sun"/>','<style>rect{fill:url(#sky)}</style><rect/>','<g id="a"/><g id="a"/>'])assert.throws(()=>validateSvg(`<svg>${body}</svg>`),/Undefined SVG reference|Duplicate SVG ID/);
 assert.doesNotThrow(()=>validateSvg('<svg><rect fill="url(#sky)"/><defs><linearGradient id="sky"/></defs></svg>'));
});
test('a composed portable sunset preserves sky, sun and foreground colors through real PNG rendering',async()=>{
 const {rasterizeArtifact}=await import('../src/richFiles.js');const {default:sharp}=await import('sharp');
 const content='<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600"><rect width="800" height="600" fill="#e87962"/><path d="M0 220H800V390H0Z" fill="#f8b66c"/><circle cx="400" cy="300" r="70" fill="#ffe7a3"/><path d="M0 390H800V600H0Z" fill="#536c89"/><path d="M360 420H440L490 540H310Z" fill="#e6a87a"/><path d="M0 520Q160 460 300 550T800 510V600H0Z" fill="#293b50"/></svg>';
 const output=await rasterizeArtifact({filename:'sunset.svg',mediaType:'image/svg+xml',buffer:Buffer.from(content)});
 try{
  assert.equal(output.filename,'sunset.png');const {data,info}=await sharp(output.buffer).removeAlpha().raw().toBuffer({resolveWithObject:true});
  const pixel=(x,y)=>[...data.subarray((y*info.width+x)*info.channels,(y*info.width+x)*info.channels+3)];
  assert.deepEqual(pixel(20,20),[232,121,98]);assert.deepEqual(pixel(400,300),[255,231,163]);assert.deepEqual(pixel(20,450),[83,108,137]);assert.deepEqual(pixel(400,590),[41,59,80]);
 }finally{output.buffer.fill(0);}
});
