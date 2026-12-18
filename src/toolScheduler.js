import {LIVE_DATA_TOOLS} from './liveData.js';
// Only explicit independent read operations may overlap. Mutations and artifact
// production are barriers so workspace dependencies and PDF page order stay intact.
const READ_ONLY=new Set([...LIVE_DATA_TOOLS,'search_web','run_curl','fetch_url_markdown','deep_scrape','read_workspace_file','inspect_workspace_tree','recall_chat_memory','search_database_files']);
export async function runToolCalls(calls,execute,{signal}={}){
 const results=[];
 for(let i=0;i<calls.length;){
  signal?.throwIfAborted();
  if(!READ_ONLY.has(calls[i].name)){
   results.push(await execute(calls[i++]));
   continue;
  }
  const group=[];
  while(i<calls.length&&group.length<3&&READ_ONLY.has(calls[i].name))group.push(calls[i++]);
  const settled=await Promise.allSettled(group.map(async call=>{signal?.throwIfAborted();return execute(call);}));
  // Drain launched work before throwing, never start a mutation after failed reads.
  const failed=settled.find(result=>result.status==='rejected');
  if(failed)throw failed.reason;
  results.push(...settled.map(result=>result.value));
 }
 signal?.throwIfAborted();
 return results;
}
