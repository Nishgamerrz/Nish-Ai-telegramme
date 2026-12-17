import {zipSync,strToU8} from 'fflate';
import {createHash} from 'node:crypto';
import {sanitizeWorkspacePath} from './fileTools.js';
const esc=v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const xml=s=>'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'+s;
const rel=(id,type,target)=>`<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
const rels=s=>xml(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${s}</Relationships>`);
const namespaces='xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const treeStart='<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
export const DOCUMENT_TOOLS=['create_pptx_file','create_odt_file','create_epub_file'];
export function createDocumentArtifact(call){
 const args=call.args,ext={create_pptx_file:'pptx',create_odt_file:'odt',create_epub_file:'epub'}[call.name];
 if(!ext||!args||typeof args!=='object'||Array.isArray(args)||typeof args.filename!=='string'||args.filename!==sanitizeWorkspacePath(args.filename)||!args.filename.toLowerCase().endsWith('.'+ext))throw new Error('Invalid document request');
 const allowed=ext==='pptx'?['filename','slides','background','foreground','accent']:ext==='odt'?['filename','title','paragraphs']:['filename','title','chapters','language'];
 if(Object.keys(args).some(k=>!allowed.includes(k)))throw new Error('Invalid schema');
 const serialized=JSON.stringify(args);if(serialized.length>18000||/\\u00(?:0[0-8bcef]|1[0-9a-f])/i.test(serialized))throw new Error('Document content quota');
 const text=v=>typeof v==='string'&&v.trim().length>0;
 const paragraphs=p=>Array.isArray(p)&&p.length>0&&p.length<=80&&p.every(text);
 const parts={};let mediaType;
 if(ext==='pptx'){
  if(!Array.isArray(args.slides)||!args.slides.length||args.slides.length>12||args.slides.some(s=>!s||typeof s!=='object'||Array.isArray(s)||Object.keys(s).some(k=>!['title','body'].includes(k))||!text(s.title)||!text(s.body)||s.title.length>160||s.body.length>1200))throw new Error('Slide quota');
  const color=(value,fallback)=>{if(value===undefined)return fallback;if(!/^#[0-9a-f]{6}$/i.test(value))throw new Error('Invalid color');return value.slice(1);};
  const bg=color(args.background,'F7FAF8'),fg=color(args.foreground,'18342A'),accent=color(args.accent,'237A50');
  const box=(id,name,y,h,content,size)=>`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="548640" y="${y}"/><a:ext cx="11094720" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr wrap="square"><a:spAutoFit/></a:bodyPr><a:lstStyle/>${content.split('\n').map(line=>`<a:p><a:r><a:rPr lang="en-US" sz="${size}"><a:solidFill><a:srgbClr val="${id===2?accent:fg}"/></a:solidFill><a:latin typeface="Noto Sans"/></a:rPr><a:t>${esc(line)}</a:t></a:r></a:p>`).join('')}</p:txBody></p:sp>`;
  args.slides.forEach((slide,i)=>{
   parts[`ppt/slides/slide${i+1}.xml`]=xml(`<p:sld ${namespaces}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bg}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>${treeStart}${box(2,'Title',365760,1097280,slide.title,3200)}${box(3,'Body',1645920,4572000,slide.body,2000)}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`);
   parts[`ppt/slides/_rels/slide${i+1}.xml.rels`]=rels(rel('rId1','slideLayout','../slideLayouts/slideLayout1.xml'));
  });
  parts['ppt/presentation.xml']=xml(`<p:presentation ${namespaces}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdMaster"/></p:sldMasterIdLst><p:sldIdLst>${args.slides.map((_,i)=>`<p:sldId id="${256+i}" r:id="rId${i+1}"/>`).join('')}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`);
  parts['ppt/_rels/presentation.xml.rels']=rels(rel('rIdMaster','slideMaster','slideMasters/slideMaster1.xml')+args.slides.map((_,i)=>rel(`rId${i+1}`,'slide',`slides/slide${i+1}.xml`)).join(''));
  parts['ppt/slideLayouts/slideLayout1.xml']=xml(`<p:sldLayout ${namespaces} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${treeStart}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`);
  parts['ppt/slideLayouts/_rels/slideLayout1.xml.rels']=rels(rel('rId1','slideMaster','../slideMasters/slideMaster1.xml'));
  parts['ppt/slideMasters/slideMaster1.xml']=xml(`<p:sldMaster ${namespaces}><p:cSld><p:spTree>${treeStart}</p:spTree></p:cSld><p:clrMap accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" bg1="lt1" bg2="lt2" folHlink="folHlink" hlink="hlink" tx1="dk1" tx2="dk2"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>`);
  parts['ppt/slideMasters/_rels/slideMaster1.xml.rels']=rels(rel('rId1','slideLayout','../slideLayouts/slideLayout1.xml')+rel('rId2','theme','../theme/theme1.xml'));
  parts['ppt/theme/theme1.xml']=xml(`<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Document"><a:themeElements><a:clrScheme name="Document">${['dk1','lt1','dk2','lt2','accent1','accent2','accent3','accent4','accent5','accent6','hlink','folHlink'].map((name,i)=>`<a:${name}><a:srgbClr val="${i%2?bg:fg}"/></a:${name}>`).join('')}</a:clrScheme><a:fontScheme name="Document"><a:majorFont><a:latin typeface="Noto Sans"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Noto Sans"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Document"><a:fillStyleLst>${Array(3).fill('<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>').join('')}</a:fillStyleLst><a:lnStyleLst>${Array(3).fill('<a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>').join('')}</a:lnStyleLst><a:effectStyleLst>${Array(3).fill('<a:effectStyle><a:effectLst/></a:effectStyle>').join('')}</a:effectStyleLst><a:bgFillStyleLst>${Array(3).fill('<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>').join('')}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`);
  parts['_rels/.rels']=rels(rel('rId1','officeDocument','ppt/presentation.xml'));
  const overrides=[['presentation','presentation.main'],['slideMasters/slideMaster1','slideMaster'],['slideLayouts/slideLayout1','slideLayout'],...args.slides.map((_,i)=>[`slides/slide${i+1}`,'slide'])];
  parts['[Content_Types].xml']=xml(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides.map(([path,type])=>`<Override PartName="/ppt/${path}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.${type}+xml"/>`).join('')}<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/></Types>`);
  mediaType='application/vnd.openxmlformats-officedocument.presentationml.presentation';
 }else if(ext==='odt'){
  if(!text(args.title)||!paragraphs(args.paragraphs))throw new Error('ODT content quota');
  mediaType='application/vnd.oasis.opendocument.text';
  parts.mimetype=mediaType;
  parts['META-INF/manifest.xml']=xml(`<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:version="1.3" manifest:media-type="${mediaType}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>`);
  parts['content.xml']=xml(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.3"><office:body><office:text><text:h text:outline-level="1">${esc(args.title)}</text:h>${args.paragraphs.map(p=>`<text:p>${esc(p)}</text:p>`).join('')}</office:text></office:body></office:document-content>`);
 }else{
  const lang=args.language??'en';
  if(!text(args.title)||typeof lang!=='string'||!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(lang)||!Array.isArray(args.chapters)||!args.chapters.length||args.chapters.length>12||args.chapters.some(c=>!c||Object.keys(c).some(k=>!['title','paragraphs'].includes(k))||!text(c.title)||!paragraphs(c.paragraphs)))throw new Error('EPUB content quota');
  mediaType='application/epub+zip';parts.mimetype=mediaType;
  parts['META-INF/container.xml']=xml('<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  const xhtml=body=>xml(`<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${esc(lang)}"><head><title>${esc(args.title)}</title></head><body>${body}</body></html>`);
  args.chapters.forEach((c,i)=>{parts[`EPUB/chapter${i+1}.xhtml`]=xhtml(`<h1>${esc(c.title)}</h1>${c.paragraphs.map(p=>`<p>${esc(p)}</p>`).join('')}`);});
  parts['EPUB/nav.xhtml']=xhtml(`<nav epub:type="toc"><h1>Contents</h1><ol>${args.chapters.map((c,i)=>`<li><a href="chapter${i+1}.xhtml">${esc(c.title)}</a></li>`).join('')}</ol></nav>`);
  parts['EPUB/package.opf']=xml(`<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="book-id">urn:sha256:${createHash('sha256').update(serialized).digest('hex')}</dc:identifier><dc:title>${esc(args.title)}</dc:title><dc:language>${esc(lang)}</dc:language><meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/,'Z')}</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${args.chapters.map((_,i)=>`<item id="ch${i+1}" href="chapter${i+1}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${args.chapters.map((_,i)=>`<itemref idref="ch${i+1}"/>`).join('')}</spine></package>`);
 }
 const buffer=Buffer.from(zipSync(Object.fromEntries(Object.entries(parts).map(([path,value])=>[path,path==='mimetype'?[strToU8(value),{level:0}]:strToU8(value)])),{level:6}));
 if(buffer.length>300000){buffer.fill(0);throw new Error('Document output quota');}
 try{return{filename:args.filename,mediaType,encoding:'base64',content:buffer.toString('base64')};}finally{buffer.fill(0);}
}
