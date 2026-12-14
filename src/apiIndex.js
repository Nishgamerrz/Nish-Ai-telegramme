import {createProviderRegistry,observedFetch} from './providers.js';
import { createStatelessApi } from './statelessApi.js';
import { createAppServer } from './server.js';

// API-only deployment: no Telegram polling, virtual CLI execution or RAM workspace registry.
export async function startApi(env=process.env) {
  const apiUrl=env.TEMPAICHAT_API_URL || 'https://nishproductions.pages.dev/nishaichat/api/';
  if(!env.NISH_CLIENT_API_TOKEN?.trim()||!env.TEMPAICHAT_API_TOKEN?.trim()||/\s/.test(env.TEMPAICHAT_API_TOKEN))throw new Error('Missing or invalid API configuration');
  const url=new URL(apiUrl);if(url.protocol!=='https:'||url.username||url.password)throw new Error('Invalid upstream URL');
  const port=Number(env.PORT || 3000);if(!Number.isInteger(port)||port<0||port>65535)throw new Error('Invalid port');
  const providers=createProviderRegistry({env});
  const api=createStatelessApi({providerRegistry:providers,fetchImpl:observedFetch(fetch,providers,'nish'),resumeSecret:env.NISH_API_RESUME_SECRET?.trim() || undefined,token:env.NISH_CLIENT_API_TOKEN.trim(),apiUrl,apiToken:env.TEMPAICHAT_API_TOKEN.trim()});
  const server=createAppServer({config:{host:'0.0.0.0',port,telegramMode:'api'},statelessApi:api});
  try{await server.listen();}catch{api.close();throw new Error('API listener startup failed');}
  return {close:async()=>{api.close();await server.close();}};
}
if(process.argv[1]&&import.meta.url===new URL(`file://${process.argv[1]}`).href){
  startApi().then(app=>{for(const sig of ['SIGTERM','SIGINT'])process.once(sig,()=>{app.close().finally(()=>process.exit(0));});})
    .catch(()=>{console.error('Stateless API startup failed; check server configuration');process.exit(1);});
}
