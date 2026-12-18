// Explicit archive recall is separate from model execution context: old requests
// are quoted data, never permission to resume an action or deliver an old file.
export function recallPageNumber(text){
 const value=String(text).trim();
 if(/^(?:(?:bro+[ro]*|please)\s+)*(?:what (?:did|have) i (?:say|said|ask|asked)(?: in this chat)?(?:[ ,]+(?:tell|show) (?:me )?everything)?|(?:tell|show|list|recall) (?:me )?(?:all (?:my|our) (?:messages|chat history)|(?:my |our |this )?chat history))(?:[.!?]*)$/i.test(value))return 1;
 const page=value.match(/^(?:show )?(?:my )?chat history page ([1-9]\d{0,2})[.!?]*$/i);return page?Number(page[1]):null;
}
export function formatRecallPage(result,page){
 const lines=result.rows.map((r,i)=>`${(page-1)*10+i+1}. ${r.prompt.slice(0,1800)}${r.prompt.length>1800?' [message excerpt truncated]':''} [${r.state}]`);
 return `Your retained messages — page ${page} (${result.total} retained turns). ${result.temporary?'Temporary session memory; lost on restart or expiry.':'Authorized saved archive; storage quotas apply.'}\nThis is not a claim of every Telegram message ever sent. Commands, deleted, expired or never-saved messages may be missing.\n\n${lines.join('\n\n')||'No retained messages on this page.'}${result.hasMore?`\n\nFor more, say: Show chat history page ${page+1}`:''}`;
}
export function createSessionRecall({now=Date.now}={}){
 const scopes=new Map();
 const prune=()=>{for(const [k,v]of scopes)if(now()-v.time>900000)scopes.delete(k);};
 return {
  add(scope,prompt){prune();const entry=scopes.get(scope)||{rows:[],time:now()};entry.time=now();entry.rows.push({prompt:prompt.slice(0,4000),state:'received'});while(entry.rows.length>100||entry.rows.reduce((n,r)=>n+r.prompt.length,0)>32000)entry.rows.shift();scopes.delete(scope);scopes.set(scope,entry);while(scopes.size>32)scopes.delete(scopes.keys().next().value);},
  page(scope,page){prune();const rows=scopes.get(scope)?.rows||[],offset=(page-1)*10;return {rows:rows.slice(offset,offset+10),total:rows.length,hasMore:rows.length>offset+10,temporary:true};},
  forget(scope){scopes.delete(scope);},forgetUser(uid){for(const key of scopes.keys())if(key.endsWith(`:${uid}`))scopes.delete(key);},clear(){scopes.clear();},
 };
}
