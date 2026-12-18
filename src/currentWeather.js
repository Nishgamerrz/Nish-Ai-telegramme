import {restrictedGet} from './safeHttp.js';
// Deliberately narrow routing: never treat a document, forecast, conversion or
// compound request as a standalone weather query.
export function weatherPlace(text,previous=''){
 const input=String(text).trim().replace(/\bcurrentweather\b/gi,'current weather');
 if(input.length>160||! /\b(?:temp+p?|temperature|weather)\b/i.test(input))return null;
 let place=input.replace(/[?!.]+$/g,'').replace(/^(?:(?:bro+[ro]*|please|can you|can u|tell me|tell|what is|what's|the|current|now|today)\s+)+/i,'')
  .replace(/\b(?:temp+p?|temperature|weather)\b/gi,' ').replace(/^(?:\s*(?:in|of|for|at|the|current)\s+)+/i,'').replace(/\s+(?:now|today|please|current)$/i,'').trim();
 if(!place)return previous||null;
 if(!/^[\p{L}][\p{L} .'-]{1,79}(?:,\s*[\p{L} .'-]{2,40})?$/u.test(place)||/\b(?:sources?|links?|citations?|create|pdf|and|or|forecast|tomorrow|yesterday|convert|celsius|fahrenheit|why|how|explain|write|search|delete|save|send|remember)\b/i.test(place))return null;
 return place.replace(/\bdehli\b/ig,'Delhi');
}
export async function getCurrentWeather(place,{signal,get=restrictedGet,now=Date.now}={}){
 if(typeof place!=='string'||place.length>125||!place.trim())throw new Error('Invalid location');
 const options=host=>({hosts:new Set([host]),allowQuery:true,signal,rejectDownloads:true,timeoutMs:4000,maxBytes:32768});
 signal?.throwIfAborted();
 const geo=JSON.parse(await get('https://geocoding-api.open-meteo.com/v1/search?'+new URLSearchParams({name:place,count:'1',language:'en',format:'json'}),options('geocoding-api.open-meteo.com')));
 const loc=geo.results?.[0];
 if(!loc||typeof loc.name!=='string'||loc.name.length>100||typeof loc.country!=='string'||loc.country.length>100||!Number.isFinite(loc.latitude)||Math.abs(loc.latitude)>90||!Number.isFinite(loc.longitude)||Math.abs(loc.longitude)>180)throw new Error('Location not found');
 signal?.throwIfAborted();
 const url='https://api.open-meteo.com/v1/forecast?'+new URLSearchParams({latitude:String(loc.latitude),longitude:String(loc.longitude),current:'temperature_2m,apparent_temperature',temperature_unit:'celsius',timezone:'UTC',forecast_days:'1'});
 const data=JSON.parse(await get(url,options('api.open-meteo.com')));
 const current=data.current;
 const timestamp=typeof current?.time==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(current.time)?Date.parse(current.time+'Z'):NaN;
 if(!Number.isFinite(timestamp)||now()-timestamp>2*3600000||timestamp-now()>15*60000||data.current_units?.temperature_2m!=='°C'||data.current_units?.apparent_temperature!=='°C'||!Number.isFinite(current.temperature_2m)||Math.abs(current.temperature_2m)>100||!Number.isFinite(current.apparent_temperature)||Math.abs(current.apparent_temperature)>130)throw new Error('Missing or stale current conditions');
 signal?.throwIfAborted();
 const label=[loc.name,typeof loc.admin1==='string'?loc.admin1.slice(0,100):'',loc.country].filter(Boolean).join(', ').replace(/[\r\n\x00-\x1f]/g,' ');
 return {place:label,temperature:current.temperature_2m,feelsLike:current.apparent_temperature,observedAt:new Date(timestamp).toISOString(),source:url};
}
export function formatCurrentWeather(value,{includeSource=false}={}){
 return `${value.place}: ${value.temperature} °C (feels like ${value.feelsLike} °C).\nConditions time: ${value.observedAt} (UTC).\nCurrent model conditions, not a local station measurement.${includeSource?`\nSource: Open-Meteo\n${value.source}`:''}`;
}
