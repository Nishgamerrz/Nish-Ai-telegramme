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
