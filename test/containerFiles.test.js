import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseRichUpload} from '../src/richFiles.js';
import {parseUploadedFileBuffer} from '../src/fileTools.js';
import {zip} from './zipFixture.js';
test('bounded XLSX shared strings/cell references and PPTX slide text extract without evaluating code',async()=>{
 const buffer=zip([['[Content_Types].xml','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'],['xl/sharedStrings.xml','<sst><si><t>Revenue</t></si></sst>'],['xl/worksheets/sheet1.xml','<worksheet><row><c r="A1" t="s"><v>0</v></c><c r="B1"><f>1+1</f><v>2</v></c></row></worksheet>']]);
 const result=await parseRichUpload({filename:'book.xlsx',buffer});assert.match(result.files[0].content,/A1: Revenue/);assert.match(result.files[0].content,/B1: 2/);assert.doesNotMatch(result.files[0].content,/1\+1/);
 const slides=zip([['[Content_Types].xml','application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml'],['ppt/slides/slide1.xml','<p:sld><a:t>Hello deck</a:t></p:sld>']]);assert.match((await parseRichUpload({filename:'deck.pptx',buffer:slides})).files[0].content,/Hello deck/);
});
test('ODF and EPUB text extraction validates container MIME; ZIP traversal/entities/bombs and fake office reject',async()=>{
 for(const [extension,mime] of [['odt','application/vnd.oasis.opendocument.text'],['ods','application/vnd.oasis.opendocument.spreadsheet'],['odp','application/vnd.oasis.opendocument.presentation'],['epub','application/epub+zip']]){
 const buffer=zip([['mimetype',mime],[extension==='epub'?'chapter.xhtml':'content.xml','<p>Business text</p>']]);assert.match((await parseRichUpload({filename:`doc.${extension}`,buffer})).files[0].content,/Business text/);
 }
 assert.match((await parseRichUpload({filename:'notes.zip',buffer:zip([['note.txt','Hello archive']])})).files[0].content,/Hello archive/);
 for(const [filename,buffer] of [['fake.xlsx',zip([['xl/worksheets/sheet1.xml','<c/>']])],['danger.zip',zip([['../secret.txt','bad']])],['entities.odt',zip([['mimetype','application/vnd.oasis.opendocument.text'],['content.xml','<!DOCTYPE a><p>bad</p>']])],['huge.zip',zip([['big.txt','a'.repeat(1000001)]])]])await assert.rejects(()=>parseRichUpload({filename,buffer}));
});
test('expanded text formats remain inert validated UTF-8, not executable or binary conversion',()=>{
 for(const ext of ['rtf','xhtml','jsonl','env','eml','mbox','ics','vcf','bat','ps1'])assert.equal(parseUploadedFileBuffer({filename:`file.${ext}`,buffer:Buffer.from('inert text')}).files[0].content,'inert text');
 assert.throws(()=>parseUploadedFileBuffer({filename:'mail.pst',buffer:Buffer.from('binary')}));
});
test('gzip text is bounded and nested binary or expanded bombs are rejected',async()=>{
 const {gzipSync}=await import('node:zlib');
 assert.match((await parseRichUpload({filename:'notes.txt.gz',buffer:gzipSync('compressed note')})).files[0].content,/compressed note/);
 await assert.rejects(()=>parseRichUpload({filename:'bomb.txt.gz',buffer:gzipSync('x'.repeat(1000001))}));
 await assert.rejects(()=>parseRichUpload({filename:'nested.zip.gz',buffer:gzipSync('PK\x03\x04nested')}));
});
test('tar and tgz text archives validate checksums and reject traversal and links',async()=>{
 const {gzipSync}=await import('node:zlib');
 const tar=(name,type='0')=>{const h=Buffer.alloc(512);h.write(name);h.write('00000000005\0',124);h.fill(32,148,156);h.write(type,156);const sum=h.reduce((a,b)=>a+b,0);h.write(sum.toString(8).padStart(6,'0')+'\0 ',148);return Buffer.concat([h,Buffer.from('hello'),Buffer.alloc(507),Buffer.alloc(1024)]);};
 assert.match((await parseRichUpload({filename:'notes.tar',buffer:tar('note.txt')})).files[0].content,/hello/);
 assert.match((await parseRichUpload({filename:'notes.tgz',buffer:gzipSync(tar('note.txt'))})).files[0].content,/hello/);
 await assert.rejects(()=>parseRichUpload({filename:'traversal.tar',buffer:tar('../private.txt')}));
 await assert.rejects(()=>parseRichUpload({filename:'link.tar',buffer:tar('link.txt','2')}));
 const bad=tar('note.txt');bad[0]=1;await assert.rejects(()=>parseRichUpload({filename:'bad.tar',buffer:bad}));
});
