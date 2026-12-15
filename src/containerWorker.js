import {parentPort,workerData} from 'node:worker_threads';
import yauzl from 'yauzl';
import {Parser} from 'htmlparser2';
import {parseUploadedFileBuffer} from './fileTools.js';
const {buffer,extension}=workerData;
const plain=xml=>{let text='';const p=new Parser({ontext:s=>{text+=s;},onclosetag:()=>{text+=' ';}},{xmlMode:true,decodeEntities:true});p.end(xml);return text.replace(/[ \t]+/g,' ').trim();};
const wanted=name=>name==='[Content_Types].xml'||name==='mimetype'||(extension==='zip'||extension==='epub'?/\.(?:txt|md|csv|tsv|json|html|xhtml|xml|css)$/i.test(name):['odt','ods','odp'].includes(extension)?name==='content.xml':extension==='pptx'?/^ppt\/slides\/slide\d+\.xml$/.test(name):name==='xl/sharedStrings.xml'||/^xl\/worksheets\/sheet\d+\.xml$/.test(name));
yauzl.fromBuffer(Buffer.from(buffer),{lazyEntries:true,validateEntrySizes:true},(error,zip)=>{
 if(error){parentPort.postMessage({error:true});return;}
 let count=0,total=0,actual=0,done=false;const entries=[];
 const fail=()=>{if(done)return;done=true;zip.close();parentPort.postMessage({error:true});};zip.on('error',fail);
 zip.on('entry',e=>{
  if(++count>64||e.uncompressedSize>1000000||(total+=e.uncompressedSize)>1000000||e.generalPurposeBitFlag&1||e.fileName.split('/').includes('..')||(/^\/|\\/i.test(e.fileName)||(/\.bin$/i.test(e.fileName)&&extension!=='xlsm'))||(e.externalFileAttributes>>>16&0xf000)===0xa000){fail();return;}
  if(!wanted(e.fileName)||e.fileName.endsWith('/')){zip.readEntry();return;}
  zip.openReadStream(e,(err,stream)=>{
   if(err){fail();return;}const parts=[];
   stream.on('data',part=>{actual+=part.length;if(actual>1000000){stream.destroy();fail();}else parts.push(part);});stream.on('error',fail);
   stream.on('end',()=>{if(done)return;try{const b=Buffer.concat(parts);let text=new TextDecoder('utf-8',{fatal:true}).decode(b);if(/<!DOCTYPE|<!ENTITY/i.test(text))throw new Error();
    if(extension==='zip'){text=parseUploadedFileBuffer({filename:e.fileName,buffer:b}).files[0].content;}
    entries.push([e.fileName,text]);zip.readEntry();}catch{fail();}});
  });
 });
 zip.on('end',()=>{if(done)return;try{
  if(!entries.length)throw new Error();
  const mime=entries.find(([n])=>n==='mimetype')?.[1];
  const types=entries.find(([n])=>n==='[Content_Types].xml')?.[1]||'';
  if(extension==='xlsx'&&!types.includes('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'))throw new Error();
  if(extension==='xlsm'&&!types.includes('application/vnd.ms-excel.sheet.macroEnabled.main+xml'))throw new Error();
  if(extension==='pptx'&&!types.includes('application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml'))throw new Error();
  const mimes={odt:'application/vnd.oasis.opendocument.text',ods:'application/vnd.oasis.opendocument.spreadsheet',odp:'application/vnd.oasis.opendocument.presentation',epub:'application/epub+zip'};
  if(mimes[extension]&&mime!==mimes[extension])throw new Error();
  let output='';
  if(['xlsx','xlsm'].includes(extension)){
   const strings=[];let current='',inside=false;
   const parser=new Parser({onopentag(n){if(n==='si'){current='';inside=true;}},ontext(s){if(inside)current+=s;},onclosetag(n){if(n==='si'){strings.push(current);inside=false;}}},{xmlMode:true,decodeEntities:true});parser.end(entries.find(([n])=>n==='xl/sharedStrings.xml')?.[1]||'');
   for(const [name,xml] of entries.filter(([n])=>n.startsWith('xl/worksheets/')).sort()){
    output+=`\n[${name}]\n`;let type='',ref='',value='',inValue=false,hasFormula=false;
    const p=new Parser({onopentag(n,a){if(n==='c'){type=a.t||'';ref=a.r||'';value='';hasFormula=false;}if(n==='f')hasFormula=true;if(n==='v'||n==='t')inValue=true;},ontext(s){if(inValue)value+=s;},onclosetag(n){if(n==='v'||n==='t')inValue=false;if(n==='c')output+=`${ref}: ${type==='s'?(strings[Number(value)]??'[invalid shared string]'):type==='b'?(value==='1'?'true':'false'):(!value&&hasFormula?'[formula has no cached value; not evaluated]':value)}\n`;}},{xmlMode:true,decodeEntities:true});p.end(xml);
   }
  }else if(extension==='ods'){
   let row=1,col=1,rowRepeat=1,cellRepeat=1,value='',visible='',inParagraph=false,inCell=false,cells=[];
   const repeat=raw=>{const n=raw===undefined?1:Number(raw);if(!Number.isSafeInteger(n)||n<1||n>10000000)throw new Error('Invalid repeat');return n;};
   const p=new Parser({onopentag(n,a){
    if(n==='table:table'){output+=`\n[Sheet ${a['table:name']||'unnamed'}]\n`;row=1;}
    if(n==='table:table-row'){rowRepeat=repeat(a['table:number-rows-repeated']);col=1;cells=[];}
    if(n==='table:table-cell'||n==='table:covered-table-cell'){inCell=true;visible='';cellRepeat=repeat(a['table:number-columns-repeated']);value=a['office:value']??a['office:date-value']??a['office:time-value']??a['office:boolean-value']??a['office:string-value']??'';}
    if(n==='text:p'&&inCell)inParagraph=true;
   },ontext(s){if(inParagraph)visible+=s;},onclosetag(n){
    if(n==='text:p'){inParagraph=false;if(inCell)visible+=' ';}
    if(n==='table:table-cell'||n==='table:covered-table-cell'){
     const text=visible.trim()||value;if(text)cells.push(`C${col}${cellRepeat>1?`-C${col+cellRepeat-1} (repeated ${cellRepeat})`:''}: ${text}`);
     col+=cellRepeat;inCell=false;
    }
    if(n==='table:table-row'){if(cells.length)output+=`Row ${row}${rowRepeat>1?`-${row+rowRepeat-1} (repeated ${rowRepeat})`:''}: ${cells.join(' | ')}\n`;row+=rowRepeat;}
    if(output.length>20000)throw new Error('Text limit');
   }},{xmlMode:true,decodeEntities:true});p.end(entries.find(([n])=>n==='content.xml')?.[1]||'');
  }else for(const [name,xml] of entries.filter(([n])=>!['mimetype','[Content_Types].xml'].includes(n)).sort())output+=`\n[${name}]\n${extension==='zip'?xml:plain(xml)}\n`;
  if(!output.trim()||output.length>20000)throw new Error();done=true;parentPort.postMessage({text:output});
 }catch{fail();}});zip.readEntry();
});
