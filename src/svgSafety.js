import {Parser} from 'htmlparser2';
// Allow bounded self-contained drawings, including local gradients and <use> refs.
export function validateSvg(source){
 if(typeof source!=='string'||source.length>900000||/<!(?!--|\[CDATA\[)|<\?(?!xml\s)/i.test(source))throw new Error('Unsupported SVG declaration');
 const ids=new Set(),references=new Set();
 const css=value=>{
  const text=value.replace(/\/\*[\s\S]*?\*\//g,'');
  if(/\\|@|javascript:|expression\s*\(/i.test(text))throw new Error('Unsupported SVG style');
  for(const match of text.matchAll(/url\(\s*(['"]?)#([A-Za-z_][\w.:-]*)\1\s*\)/gi))references.add(match[2]);
  const rest=text.replace(/url\(\s*(['"]?)#[A-Za-z_][\w.:-]*\1\s*\)/gi,'');
  if(/url\s*\(/i.test(rest))throw new Error('External SVG resource');
 };
 let root=false,count=0,depth=0,inStyle=false;
 const parser=new Parser({
  onopentag(name,attrs){
   if(++count>10000||++depth>100)throw new Error('SVG complexity limit');
   const tag=name.split(':').at(-1).toLowerCase();
   if(!root){if(tag!=='svg')throw new Error('Not SVG');root=true;}
   if(['script','foreignobject','image','iframe','object','embed','audio','video','animate','animatetransform','animatemotion','set'].includes(tag))throw new Error('Unsupported SVG element');
   inStyle=tag==='style';
   for(const [key,value] of Object.entries(attrs)){
    const attr=key.split(':').at(-1).toLowerCase();
    if(/^on/i.test(attr)||attr==='base')throw new Error('Unsupported SVG attribute');
    if(attr==='id'){if(ids.has(value))throw new Error('Duplicate SVG ID');ids.add(value);}
    if(attr==='href'){if(!/^#[A-Za-z_][\w.:-]*$/.test(value))throw new Error('External SVG reference');references.add(value.slice(1));}
    if(attr!=='xmlns')css(value);
   }
  },
  ontext(text){if(inStyle)css(text);},
  onclosetag(name){depth--;if(name.split(':').at(-1).toLowerCase()==='style')inStyle=false;},
 },{xmlMode:true,decodeEntities:true});
 parser.end(source);if(!root)throw new Error('Not SVG');
 for(const id of references)if(!ids.has(id))throw new Error('Undefined SVG reference');
}
