import {test} from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {parseRichUpload} from '../src/richFiles.js';
import {scannedPdf} from './pdfFixture.js';
const scan=()=>sharp(Buffer.from('<svg width="900" height="180"><rect width="100%" height="100%" fill="white"/><text x="30" y="115" font-family="sans-serif" font-size="70" fill="black">INVOICE 12345</text></svg>')).jpeg().toBuffer();
test('scanned PDF pixels are rendered locally and OCRed rather than claimed unreadable',async()=>{
 const result=await parseRichUpload({filename:'scan.pdf',buffer:scannedPdf(await scan())});
 assert.match(result.files[0].content,/INVOICE/);assert.match(result.files[0].content,/12345/);assert.match(result.summaryNote,/OCR used/);
});
test('mixed PDF preserves selectable text and OCRs scan-only pages with labeled partial limits',async()=>{
 const result=await parseRichUpload({filename:'mixed.pdf',buffer:scannedPdf(await scan(),{mixed:true,pages:4})});
 const text=result.files[0].content;assert.match(text,/Selectable business summary/);assert.match(text,/INVOICE/);assert.match(result.summaryNote,/3-page OCR limit/);assert.match(text,/\[Page 5\]/);
});
test('PDF extraction honors cancellation and rejects corrupt content without pretending a read',async()=>{
 const controller=new AbortController();controller.abort();await assert.rejects(()=>parseRichUpload({filename:'scan.pdf',buffer:Buffer.from('%PDF-1.4 cancelled'),signal:controller.signal}));
 await assert.rejects(()=>parseRichUpload({filename:'broken.pdf',buffer:Buffer.from('%PDF-1.4 broken')}));
});
test('long scanned PDF returns labeled first-40-page partial extraction rather than rejecting the whole file',async()=>{
 const result=await parseRichUpload({filename:'long.pdf',buffer:scannedPdf(await scan(),{pages:41})});
 assert.match(result.summaryNote,/first 40 of 41/);assert.match(result.files[0].content,/\[Page 40\]/);assert.doesNotMatch(result.files[0].content,/\[Page 41\]/);
});
test('PDF form values are extracted without running form scripts or XFA',async()=>{
 const {formPdf}=await import('./pdfFixture.js');const result=await parseRichUpload({filename:'form.pdf',buffer:formPdf()});assert.match(result.files[0].content,/CustomerName: Example Customer/);
});
