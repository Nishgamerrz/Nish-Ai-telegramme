import {accessSync,constants,statSync} from 'node:fs';
import {dirname,isAbsolute} from 'node:path';
const stages={BUSINESS_INITIALIZATION:'Check the mounted BUSINESS_DB_PATH, distinct bot/owner passwords, SQLite compatibility and business configuration.',BOT_INITIALIZATION:'Check AI provider and local bot configuration.',TELEGRAM_AUTH:'Telegram getMe failed. Check TELEGRAM_BOT_TOKEN and outbound HTTPS access to Telegram.',HTTP_LISTENER:'HTTP listener failed. Check HOST/PORT and whether the port is already occupied.',TELEGRAM_WEBHOOK:'Webhook registration failed. Check public HTTPS URL, webhook secret and Telegram connectivity.',TELEGRAM_POLLING:'Polling startup failed. Check Telegram connectivity and whether another deployment uses this bot.'};
export function startupDiagnostics(env,error={}){
 const issues=[];
 for(const name of ['TELEGRAM_BOT_TOKEN','TEMPAICHAT_API_TOKEN','BOT_CHAT_PASSWORD','BOT_OWNER_PASSWORD','BUSINESS_DB_PATH'])if(!String(env[name]||'').trim())issues.push({code:`MISSING_${name}`,message:`Set ${name} in service variables. Do not put secret values in logs or support chat.`});
 const passwords=[env.BOT_CHAT_PASSWORD,env.BOT_OWNER_PASSWORD].filter(Boolean);
 const other=Object.entries(env).filter(([key])=>!['BOT_CHAT_PASSWORD','BOT_OWNER_PASSWORD'].includes(key)&&/(TOKEN|SECRET|API_KEY|DATABASE_URL|PASSWORD)$/.test(key)).map(([,value])=>value).filter(Boolean);
 if(passwords.some(p=>other.includes(p))||(passwords.length===2&&passwords[0]===passwords[1]))issues.push({code:'CREDENTIALS_NOT_DISTINCT',message:'Use independent BOT_CHAT_PASSWORD and BOT_OWNER_PASSWORD, different from all provider/service credentials.'});
 if(env.BUSINESS_DB_PATH){
  if(!isAbsolute(env.BUSINESS_DB_PATH))issues.push({code:'STORAGE_PATH_NOT_ABSOLUTE',message:'BUSINESS_DB_PATH must be an absolute filename on a real persistent mount.'});
  else try{const parent=dirname(env.BUSINESS_DB_PATH);if(!statSync(parent).isDirectory())throw new Error();accessSync(parent,constants.W_OK);}
  catch{issues.push({code:'STORAGE_DIRECTORY_UNAVAILABLE',message:'The BUSINESS_DB_PATH parent directory is missing or not writable. Provision/mount persistent storage and give the container access; a variable does not create a volume.'});}
 }
 for(const name of ['BUSINESS_SOURCE_URLS','GOOGLE_DOCS_IDS'])if(env[name]){try{if(!Array.isArray(JSON.parse(env[name])))throw new Error();}catch{issues.push({code:`INVALID_${name}`,message:`${name} must be a JSON array; use [] when no sources are needed.`});}}
 if(env.BUSINESS_TIMEZONE){try{new Intl.DateTimeFormat('en',{timeZone:env.BUSINESS_TIMEZONE}).format();}catch{issues.push({code:'INVALID_BUSINESS_TIMEZONE',message:'Set BUSINESS_TIMEZONE to a valid IANA timezone such as UTC or Asia/Kolkata.'});}}
 if(env.BUSINESS_DB_PATH&&(env.BUSINESS_SECONDARY_DB_PATH||env.DATABASE_SECONDARY_URL||Object.entries(env).some(([key,value])=>/^DATABASE_URL(?:_\d+)?$/.test(key)&&value)))issues.push({code:'UNSUPPORTED_DATABASE_SETTING',message:'This deployment uses mounted SQLite, not database URL failover. Remove unsupported secondary/legacy database URL settings after reviewing existing data; do not delete external records blindly.'});
 const stage=Object.hasOwn(stages,error.startupStage)?error.startupStage:null;
 if(stage)issues.push({code:stage,message:stages[stage],status:Number.isInteger(error.status)&&error.status>=100&&error.status<=599?error.status:'unknown'});
 if(!issues.length)issues.push({code:'CONFIGURATION_OR_RUNTIME',message:'Check variable formats, Node 22.13+ compatibility and available dependencies. No raw exception or credentials are logged.'});
 return issues;
}
