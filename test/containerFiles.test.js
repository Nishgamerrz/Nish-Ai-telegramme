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
 const buffer=zip([['mimetype',mime],[extension==='epub'?'chapter.xhtml':'content.xml',extension==='ods'?'<table:table table:name="Sales"><table:table-row><table:table-cell><text:p>Business text</text:p></table:table-cell></table:table-row></table:table>':'<p>Business text</p>']]);assert.match((await parseRichUpload({filename:`doc.${extension}`,buffer})).files[0].content,/Business text/);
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
test('XLSM reads stored values but ignores macro binaries without executing them',async()=>{
 const buffer=zip([['[Content_Types].xml','application/vnd.ms-excel.sheet.macroEnabled.main+xml'],['xl/vbaProject.bin','MZ ignored macro bytes'],['xl/worksheets/sheet1.xml','<worksheet><c r="A1" t="inlineStr"><is><t>Sales</t></is></c><c r="B1"><v>250</v></c><c r="C1" t="b"><v>1</v></c><c r="D1"><f>1+1</f></c></worksheet>']]);
 const text=(await parseRichUpload({filename:'sales.xlsm',buffer})).files[0].content;
 assert.match(text,/A1: Sales/);assert.match(text,/B1: 250/);assert.match(text,/C1: true/);assert.match(text,/formula has no cached value; not evaluated/);assert.doesNotMatch(text,/ignored macro|MZ/);
 await assert.rejects(()=>parseRichUpload({filename:'fake.xlsm',buffer:zip([['[Content_Types].xml','not macro workbook'],['xl/worksheets/sheet1.xml','<c/>']])}));
});
test('ODS preserves sheet/row/cell data and summarizes repeated values without expanding a bomb',async()=>{
 const xml='<table:table table:name="Sales"><table:table-row><table:table-cell><text:p>Item</text:p></table:table-cell><table:table-cell><text:p>Total</text:p></table:table-cell></table:table-row><table:table-row table:number-rows-repeated="3"><table:table-cell><text:p>Tea</text:p></table:table-cell><table:table-cell office:value="25" table:number-columns-repeated="2"/></table:table-row></table:table>';
 const text=(await parseRichUpload({filename:'sales.ods',buffer:zip([['mimetype','application/vnd.oasis.opendocument.spreadsheet'],['content.xml',xml]])})).files[0].content;
 assert.match(text,/Sheet Sales/);assert.match(text,/Row 1: C1: Item \| C2: Total/);assert.match(text,/Row 2-4 \(repeated 3\)/);assert.match(text,/C2-C3 \(repeated 2\): 25/);
 await assert.rejects(()=>parseRichUpload({filename:'bad.ods',buffer:zip([['mimetype','application/vnd.oasis.opendocument.spreadsheet'],['content.xml',xml.replace('repeated="3"','repeated="999999999999999999"')]])}));
});
test('additional notebook/subtitle/flat-document formats are inert UTF-8 text',()=>{
 for(const ext of ['ipynb','srt','vtt','tex','rst','properties','cfg','fodt','fods','fodp'])assert.equal(parseUploadedFileBuffer({filename:`file.${ext}`,buffer:Buffer.from('readable data')}).files[0].content,'readable data');
});
test('unknown and extensionless Unicode text is readable; env secret values stay out of extracted context',()=>{
 for(const filename of ['README','file.custom-extension','.env.production','source.unlisted'])assert.equal(parseUploadedFileBuffer({filename,buffer:Buffer.from('hello fields')}).files[0].content,'hello fields');
 const utf16=Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from('Name\tTotal\nTea\t25','utf16le')]);
 assert.match(parseUploadedFileBuffer({filename:'sheet.tsv',buffer:utf16}).files[0].content,/Tea\t25/);
 const content=parseUploadedFileBuffer({filename:'.env',buffer:Buffer.from('PUBLIC_PORT=3000\nOPENAI_API_KEY=fake-user-secret\nexport BOT_PASSWORD="fake-password"\nDATABASE_URL=postgresql://fake\n')}).files[0].content;
 assert.match(content,/PUBLIC_PORT=3000/);assert.match(content,/OPENAI_API_KEY=\[REDACTED_SECRET\]/);assert.doesNotMatch(content,/fake-user-secret|fake-password|postgresql:\/\/fake/);
 const pem=parseUploadedFileBuffer({filename:'test.pem',buffer:Buffer.from('-----BEGIN PRIVATE KEY-----\nfake-key-data\n-----END PRIVATE KEY-----')}).files[0].content;assert.equal(pem,'[REDACTED_PRIVATE_KEY]');
 assert.throws(()=>parseUploadedFileBuffer({filename:'file.unknown',buffer:Buffer.from([0,0,0,1])}));
 assert.throws(()=>parseUploadedFileBuffer({filename:'file.unknown',buffer:Buffer.from('PK\x03\x04zip')}));
});
