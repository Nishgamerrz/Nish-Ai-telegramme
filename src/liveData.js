import {restrictedGet} from './safeHttp.js';
import {getCurrentWeather,formatCurrentWeather} from './currentWeather.js';
export const LIVE_DATA_TOOLS=['get_place_location','get_local_time','get_exchange_rate','get_air_quality','get_current_weather'];
const text=value=>typeof value==='string'&&value.trim().length>=2&&value.length<=100&&!/[\x00-\x1f\[\]<>/\\:@]|REDACTED/i.test(value);
const safeLabel=value=>String(value||'').replace(/[\x00-\x1f]/g,' ').slice(0,100);
const options=(host,signal)=>({hosts:new Set([host]),allowQuery:true,signal,rejectDownloads:true,timeoutMs:4000,maxBytes:32768});
async function json(url,{get,signal}){
 signal?.throwIfAborted();
 const body=await get(url,options(new URL(url).hostname,signal));
 if(typeof body!=='string'||Buffer.byteLength(body)>32768)throw new Error('Response limit');
 signal?.throwIfAborted();return JSON.parse(body);
}
async function locate(place,context){
 if(!text(place))throw new Error('Invalid public place');
 const source='https://geocoding-api.open-meteo.com/v1/search?'+new URLSearchParams({name:place.replace(/\bdehli\b/ig,'Delhi'),count:'1',language:'en',format:'json'});
 const data=await json(source,context),p=data.results?.[0];
 if(!p||!text(p.name)||!text(p.country)||!Number.isFinite(p.latitude)||Math.abs(p.latitude)>90||!Number.isFinite(p.longitude)||Math.abs(p.longitude)>180)throw new Error('Place not found');
 if(typeof p.timezone!=='string'||p.timezone.length>80)throw new Error('Missing timezone');
 new Intl.DateTimeFormat('en',{timeZone:p.timezone});
 return {place:[p.name,p.admin1,p.country].filter(Boolean).map(safeLabel).join(', '),latitude:p.latitude,longitude:p.longitude,timezone:p.timezone,source};
}
function freshTime(value,now){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(value))throw new Error('Missing current timestamp');
 const date=Date.parse(value+'Z');
 if(!Number.isFinite(date)||now-date>2*3600000||date-now>15*60000)throw new Error('Stale current data');
 return new Date(date).toISOString();
}
// Fixed source set. User/model arguments cannot select endpoints or request credentials.
export async function lookupLiveData(call,{signal,get=restrictedGet,now=Date.now}={}){
 if(!call||!LIVE_DATA_TOOLS.includes(call.name)||!call.args||typeof call.args!=='object'||Array.isArray(call.args))throw new Error('Invalid live lookup');
 const args=call.args,keys=call.name==='get_exchange_rate'?['from','to','amount']:call.name==='get_local_time'?['place','timezone']:['place'];
 if(Object.keys(args).some(k=>!keys.includes(k)))throw new Error('Unknown live argument');
 const context={get,signal},retrievedAt=new Date(now()).toISOString();
 signal?.throwIfAborted();
 if(call.name==='get_current_weather'){
  if(!text(args.place))throw new Error('Invalid public place');
  const reading=await getCurrentWeather(args.place,{signal,get,now});
  return {kind:call.name,retrievedAt,source:reading.source,summary:formatCurrentWeather(reading)};
 }
 if(call.name==='get_exchange_rate'){
  if(!/^[A-Z]{3}$/.test(args.from)||!/^[A-Z]{3}$/.test(args.to)||args.from===args.to)throw new Error('Distinct ISO currencies required');
  const amount=args.amount??1;
  if(typeof amount!=='number'||!Number.isFinite(amount)||amount<=0||amount>1e9)throw new Error('Invalid amount');
  const source='https://api.frankfurter.dev/v1/latest?'+new URLSearchParams({base:args.from,symbols:args.to});
  const data=await json(source,context),rate=data.rates?.[args.to];
  const published=typeof data.date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(data.date)?Date.parse(data.date+'T00:00:00Z'):NaN;
  if(data.base!==args.from||data.amount!==1||!Number.isFinite(rate)||rate<=0||rate>1e9||!Number.isFinite(published)||new Date(published).toISOString().slice(0,10)!==data.date||now()-published>7*86400000||published>now())throw new Error('Invalid or stale reference rate');
  return {kind:call.name,retrievedAt,source,summary:`${amount} ${args.from} ≈ ${Number((amount*rate).toPrecision(10))} ${args.to}.\nReference rate: 1 ${args.from} = ${rate} ${args.to}. Published ${data.date}.\nDaily reference rates; not a live tradable quote or a bank/remittance offer.`};
 }
 if(call.name==='get_local_time'&&args.timezone!==undefined){
  if(args.place!==undefined||typeof args.timezone!=='string'||args.timezone.length>80)throw new Error('Choose place or timezone');
  const current=new Date(now());
  const local=new Intl.DateTimeFormat('en-GB',{timeZone:args.timezone,dateStyle:'full',timeStyle:'long'}).format(current);
  return {kind:call.name,retrievedAt,summary:`${local}\nTimezone: ${args.timezone}. Based on the server clock and timezone rules. UTC: ${current.toISOString()}.`};
 }
 const location=await locate(args.place,context);
 if(call.name==='get_place_location')return {kind:call.name,retrievedAt,source:location.source,summary:`${location.place}\nCoordinates: ${location.latitude}, ${location.longitude}. Timezone: ${location.timezone}.\nTop-ranked public place match; not your device/GPS location or live tracking.`};
 if(call.name==='get_local_time'){
  const current=new Date(now()),local=new Intl.DateTimeFormat('en-GB',{timeZone:location.timezone,dateStyle:'full',timeStyle:'long'}).format(current);
  return {kind:call.name,retrievedAt,source:location.source,summary:`${location.place}: ${local}\nTimezone: ${location.timezone}. Based on the server clock and timezone rules. UTC: ${current.toISOString()}.`};
 }
 const source='https://air-quality-api.open-meteo.com/v1/air-quality?'+new URLSearchParams({latitude:String(location.latitude),longitude:String(location.longitude),current:'us_aqi,pm2_5,pm10',timezone:'UTC',forecast_days:'1'});
 const data=await json(source,context),c=data.current,u=data.current_units;
 const observedAt=freshTime(c?.time,now());
 if(!Number.isFinite(c?.us_aqi)||c.us_aqi<0||c.us_aqi>1000||!['pm2_5','pm10'].every(k=>Number.isFinite(c[k])&&c[k]>=0&&c[k]<=10000&&u?.[k]==='μg/m³'))throw new Error('Invalid air quality data');
 return {kind:call.name,retrievedAt,source,summary:`${location.place}: US AQI ${c.us_aqi}; PM2.5 ${c.pm2_5} μg/m³; PM10 ${c.pm10} μg/m³.\nConditions time: ${observedAt} (UTC). Model estimates, not a local monitoring-station measurement or medical advice.`};
}
export function formatLiveData(result,{includeSource=false}={}){return `${result.summary}\nRetrieved: ${result.retrievedAt}${includeSource&&result.source?'\nSource: '+result.source:''}`;}
export function parseLiveDataRequest(input){
 const raw=String(input).trim();if(raw.length>180)return null;
 const t=raw.replace(/[?!.]+$/g,'').replace(/^(?:(?:bro+[ro]*|please|can you|can u|tell me|tell|show me|give me|give|the)\s+)+/i,'');
 const fx=t.match(/^(?:(?:convert|exchange)\s+)?(\d+(?:\.\d{1,4})?\s+)?([A-Za-z]{3})\s+(?:to|in)\s+([A-Za-z]{3})(?:\s+(?:rate|exchange rate|today|now))?$/i);
 if(fx)return {name:'get_exchange_rate',args:{from:fx[2].toUpperCase(),to:fx[3].toUpperCase(),amount:Number(fx[1]?.trim()||1)}};
 for(const [name,pattern] of [
  ['get_place_location',/^(?:(?:what is (?:the )?)?(?:location|coordinates|timezone) (?:of|for)|where is)\s+(.+)$/i],
  ['get_local_time',/^(?:(?:what is (?:the )?)?(?:current |local )?time (?:in|at|for))\s+(.+)$/i],
  ['get_air_quality',/^(?:(?:what is (?:the )?)?(?:current )?(?:air quality|aqi) (?:in|at|for|of))\s+(.+)$/i],
 ]){
  const m=t.match(pattern);if(m&&text(m[1])&&!/\b(?:sources?|links?|citations?|and|or|my|me|device|phone|pdf|file|create|save|send|tomorrow|yesterday|forecast)\b/i.test(m[1]))return {name,args:{place:m[1]}};
 }
 return null;
}

// Presentation only, for recognized live-data fallback replies. Evidence remains
// intact in tool results; unrelated answers/documents are never filtered here.
export function withoutLiveSources(value){
 return String(value||'').replace(/^\s*(?:source|sources|references|citations)\s*:[^\n]*(?:\n|$)/gim,'')
  .replace(/\[([^\]\n]+)\]\(https?:\/\/[^\s)]+\)/gi,'$1')
  .replace(/https?:\/\/[^\s<>]+/gi,'').replace(/[ \t]+$/gm,'').replace(/\n{3,}/g,'\n\n').trim();
}
