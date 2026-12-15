export function visionConfigurations(env){
 const providers=[];
 if(env.GEMINI_API_KEY)providers.push({id:'vision-gemini',url:'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',key:env.GEMINI_API_KEY,model:env.GEMINI_VISION_MODEL||'gemini-2.5-flash'});
 if(env.GROQ_API_KEY)providers.push({id:'vision-groq',url:'https://api.groq.com/openai/v1/chat/completions',key:env.GROQ_API_KEY,model:env.GROQ_VISION_MODEL||'meta-llama/llama-4-scout-17b-16e-instruct'});
 if(env.NISH_VISION_API_URL){
  const url=new URL(env.NISH_VISION_API_URL),base=new URL(env.TEMPAICHAT_API_URL||'https://nishproductions.pages.dev/nishaichat/api/');
  if(url.protocol!=='https:'||url.origin!==base.origin||url.username||url.password||url.search||url.hash||!env.TEMPAICHAT_API_TOKEN)throw new Error('Vision bridge must use the authenticated Nish API origin');
  providers.push({id:'vision-nish',url:url.href,key:env.TEMPAICHAT_API_TOKEN,bridge:true,model:'upstream-managed'});
 }
 return providers;
}
