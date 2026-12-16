import {visionConfigurations} from './visionConfig.js';
// No provider balance inference. This records only observed HTTP status and supported headers.
export function createProviderRegistry({env,now=Date.now}={}){
 const configs=[...visionConfigurations(env).map(({id,model})=>({id,model})),...(env.TEMPAICHAT_API_TOKEN?[{id:'nish',model:'upstream-managed'}]:[]),...(env.OPENAI_API_KEY&&env.AGENT_MODEL?[{id:'agent',model:env.AGENT_MODEL}]:[]),...(env.OPENAI_API_KEY&&env.VISION_MODEL?[{id:'vision',model:env.VISION_MODEL}]:[]),...(env.OPENAI_API_KEY&&env.IMAGE_MODEL?[{id:'images',model:env.IMAGE_MODEL}]:[])];
 const data=new Map(configs.map(p=>[p.id,{...p,observedAt:null,httpStatus:null,quota:'unknown',billingCredits:'unknown',retryAt:null,remainingRequests:null,remainingTokens:null}]));
 return {
  observe(id,response){const row=data.get(id);if(!row)return;row.observedAt=now();row.httpStatus=response.status;
   const retry=response.headers.get('retry-after');let delay=null;
   if(retry!==null){const n=Number(retry);delay=Number.isFinite(n)?Math.max(0,n*1000):Math.max(0,Date.parse(retry)-now());if(!Number.isFinite(delay))delay=null;}
   row.retryAt=response.status===429?now()+Math.min(7200000,delay??60000):null;
   // OpenAI documents these headers; don't assign them meaning for opaque Nish proxies.
   for(const [field,header] of [['remainingRequests','x-ratelimit-remaining-requests'],['remainingTokens','x-ratelimit-remaining-tokens']]){const v=response.headers.get(header);row[field]=['agent','vision','images'].includes(id)&&v!==null&&/^\d{1,12}$/.test(v)?Number(v):null;}
  },
  list(){return [...data.values()].map(p=>({...p}));},
 };
}
export function observedFetch(fetchImpl,registry,id,onCooldown){return async(...args)=>{const response=await fetchImpl(...args);registry?.observe(id,response);if(response.status===429||response.status===503)onCooldown?.();return response;};}
export async function boundedJson(response,maxBytes=1000000){
 if(!response.ok){await response.body?.cancel();throw new Error('Provider request rejected');}
 const reader=response.body.getReader();let count=0;const chunks=[];
 try{while(true){const {done,value}=await reader.read();if(done)break;count+=value.byteLength;if(count>maxBytes)throw new Error('Provider result too large');chunks.push(Buffer.from(value));}return JSON.parse(Buffer.concat(chunks).toString());}
 finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}

export function formatProviderStatus(rows=[]){
 if(!rows.length)return 'No configured provider observations are available.';
 return rows.map(row=>`${row.id} (${row.model})\nLast observed HTTP: ${row.httpStatus??'not observed'}\nQuota: ${row.quota??'unknown'}; billing credits: ${row.billingCredits??'unknown'}${row.retryAt?`\nCooldown until: ${new Date(row.retryAt).toISOString()}`:''}`).join('\n\n')+'\n\nHTTP 200 alone does not confirm a completed reply. A stream can still go silent after its headers arrive. Unknown quota/credits do not mean exhausted.';
}
