// Return only a boolean: never put configuration values into diagnostics.
export function chatPasswordReusesCredential(env){
 const password=env.BOT_CHAT_PASSWORD||env.CHAT_KEY;
 if(!password)return false;
 return Object.entries(env).some(([key,value])=>
  !['BOT_CHAT_PASSWORD','BOT_OWNER_PASSWORD','CHAT_KEY'].includes(key)&&
  /(?:TOKEN|SECRET|API_KEY|DATABASE_URL(?:_?\d+)?|PASSWORD)$/.test(key)&&
  Boolean(value)&&value===password);
}
