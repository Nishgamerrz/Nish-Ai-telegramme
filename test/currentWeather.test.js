import {test} from 'node:test';
import assert from 'node:assert/strict';
import {weatherPlace,getCurrentWeather} from '../src/currentWeather.js';
const time=Date.parse('2026-12-14T12:15:00Z');
const geo={results:[{name:'Delhi',admin1:'Delhi',country:'India',latitude:28.65,longitude:77.23}]};
const conditions={current_units:{temperature_2m:'°C',apparent_temperature:'°C'},current:{time:'2026-12-14T12:00',temperature_2m:21.5,apparent_temperature:20}};
test('narrow weather routing handles Delhi typo and recent place followups, never files or compound tasks',()=>{
 assert.equal(weatherPlace('Tell dehli temp'),'Delhi');assert.equal(weatherPlace('Broo tell tempp','Delhi'),'Delhi');assert.equal(weatherPlace('Almora weather'),'Almora');assert.equal(weatherPlace('What is the current temperature in Delhi?'),'Delhi');
 for(const text of ['Create a PDF about trees 5 pages','Create a PDF about weather','Delhi weather and save it','Convert temperature to celsius','tomorrow Delhi weather','Broo tell tempp'])assert.equal(weatherPlace(text),null,text);
});
test('weather retrieves bounded fixed-host geocoding and fresh current conditions with evidence',async()=>{
 const calls=[];const reading=await getCurrentWeather('Delhi',{now:()=>time,get:async(url,options)=>{calls.push(url);assert.equal(options.allowQuery,true);assert.equal(options.maxBytes,32768);assert.equal(options.timeoutMs,4000);assert.equal(options.rejectDownloads,true);assert.ok(options.hosts.has(new URL(url).hostname));return JSON.stringify(calls.length===1?geo:conditions);}});
 assert.equal(calls.length,2);assert.equal(reading.temperature,21.5);assert.equal(reading.place,'Delhi, Delhi, India');assert.equal(reading.observedAt,'2026-12-14T12:00:00.000Z');assert.match(reading.source,/^https:\/\/api.open-meteo.com\/v1\/forecast\?/);
});
test('missing, invalid or stale weather is never reported as current; cancellation prevents fetch',async()=>{
 for(const data of [{}, {...conditions,current:{...conditions.current,temperature_2m:null}}, {...conditions,current:{...conditions.current,time:'2026-12-12T12:00'}}, {...conditions,current:{...conditions.current,time:'2026-12-15T12:00'}}, {...conditions,current_units:{temperature_2m:'°F'}}]){
  let calls=0;await assert.rejects(()=>getCurrentWeather('Delhi',{now:()=>time,get:async()=>JSON.stringify(++calls===1?geo:data)}));
 }
 const controller=new AbortController();controller.abort();let calls=0;await assert.rejects(()=>getCurrentWeather('Delhi',{signal:controller.signal,get:async()=>{calls++;return '{}';}}));assert.equal(calls,0);
});
test('weather presentation omits provider and URL by default but keeps conditions and uncertainty',async()=>{
 const {formatCurrentWeather}=await import('../src/currentWeather.js');
 const value={place:'Delhi, India',temperature:18,feelsLike:15.9,observedAt:'2026-12-14T12:00:00Z',source:'https://api.open-meteo.com/fixture'};
 assert.doesNotMatch(formatCurrentWeather(value),/Source:|https?:|Open-Meteo/);assert.match(formatCurrentWeather(value),/18 °C/);assert.match(formatCurrentWeather(value),/Conditions time:/);assert.match(formatCurrentWeather(value),/model conditions/);
 assert.match(formatCurrentWeather(value,{includeSource:true}),/https:\/\/api.open-meteo.com/);
 assert.equal(weatherPlace('Brororo tell temp of dehli'),'Delhi');
});
test('joined currentweather wording routes directly without enabling forecast or file requests',()=>{
 assert.equal(weatherPlace('Can you tell the currentweather of dehli'),'Delhi');
 assert.equal(weatherPlace('Create a PDF about currentweather of Delhi'),null);
 assert.equal(weatherPlace('currentweather of Delhi tomorrow'),null);
});
