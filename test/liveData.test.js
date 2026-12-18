import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lookupLiveData,parseLiveDataRequest,formatLiveData} from '../src/liveData.js';
const now=()=>Date.parse('2026-12-14T12:15:00Z');
const geo={results:[{name:'Delhi',country:'India',admin1:'Delhi',latitude:28.65,longitude:77.23,timezone:'Asia/Kolkata'}]};
const aq={current:{time:'2026-12-14T12:00',us_aqi:125,pm2_5:45,pm10:65},current_units:{pm2_5:'μg/m³',pm10:'μg/m³'}};
const rate={amount:1,base:'USD',date:'2026-12-14',rates:{INR:84.5}};
function reader(values){let i=0;return async(url,options)=>{assert.equal(new URL(url).protocol,'https:');assert.deepEqual([...options.hosts],[new URL(url).hostname]);assert.equal(options.maxBytes,32768);assert.equal(options.timeoutMs,4000);assert.equal(options.allowQuery,true);assert.equal(options.rejectDownloads,true);assert.ok(i<values.length);return JSON.stringify(values[i++]);};}
test('narrow direct routing supports place, time, air quality and ISO FX without capturing arbitrary tasks',()=>{
 for(const [query,name] of [['Where is Delhi?','get_place_location'],['Time in Delhi','get_local_time'],['AQI in Delhi','get_air_quality'],['Convert 100 USD to INR','get_exchange_rate']])assert.equal(parseLiveDataRequest(query).name,name);
 for(const q of ['Create a PDF of time in Delhi','Where is my phone','Time in Delhi and save it','AQI in Delhi tomorrow','Where is me','USD to INR and send it','Where is http://private'])assert.equal(parseLiveDataRequest(q),null,q);
});
test('location and local time return bounded resolved place evidence, never device tracking',async()=>{
 const place=await lookupLiveData({name:'get_place_location',args:{place:'Dehli'}},{get:reader([geo]),now});assert.match(place.summary,/28.65, 77.23/);assert.match(place.summary,/not your device/);
 const time=await lookupLiveData({name:'get_local_time',args:{place:'Delhi'}},{get:reader([geo]),now});assert.match(time.summary,/17:45:00/);assert.match(time.summary,/Asia\/Kolkata/);
 const utc=await lookupLiveData({name:'get_local_time',args:{timezone:'UTC'}},{get:()=>{throw new Error('No network required');},now});assert.match(utc.summary,/12:15:00/);assert.match(formatLiveData(utc),/server clock/);
});
test('FX reports dated reference rates and air quality reports timestamped model estimates',async()=>{
 const fx=await lookupLiveData({name:'get_exchange_rate',args:{from:'USD',to:'INR',amount:100}},{get:reader([rate]),now});assert.match(fx.summary,/8450 INR/);assert.match(fx.summary,/Published 2026-12-14/);assert.match(fx.summary,/not a live tradable quote/);
 const air=await lookupLiveData({name:'get_air_quality',args:{place:'Delhi'}},{get:reader([geo,aq]),now});assert.match(air.summary,/US AQI 125/);assert.match(air.summary,/2026-12-14T12:00:00.000Z/);assert.match(air.summary,/not a local monitoring/);
});
test('invalid args, stale/non-finite data, private endpoint injection and cancellation fail closed',async()=>{
 for(const call of [
  {name:'get_place_location',args:{place:'Delhi',url:'https://private'}},
  {name:'get_local_time',args:{timezone:'Bad/Timezone'}},
  {name:'get_local_time',args:{timezone:'UTC',place:'Delhi'}},
  {name:'get_exchange_rate',args:{from:'USD',to:'USD'}},
  {name:'get_exchange_rate',args:{from:'USD',to:'INR',amount:0}},
  {name:'get_place_location',args:{place:'[REDACTED_SECRET]'}},
 ])await assert.rejects(()=>lookupLiveData(call,{get:()=>{throw new Error('must not fetch');},now}));
 for(const data of [{...rate,date:'2026-11-01'},{...rate,rates:{INR:null}},{...rate,base:'EUR'},{...rate,date:'2027-01-01'}])await assert.rejects(()=>lookupLiveData({name:'get_exchange_rate',args:{from:'USD',to:'INR'}},{get:reader([data]),now}));
 await assert.rejects(()=>lookupLiveData({name:'get_air_quality',args:{place:'Delhi'}},{get:reader([geo,{...aq,current:{...aq.current,time:'2026-12-10T12:00'}}]),now}));
 await assert.rejects(()=>lookupLiveData({name:'get_place_location',args:{place:'Delhi'}},{get:reader([{results:[{...geo.results[0],latitude:999}]}]),now}));
 const controller=new AbortController();controller.abort();let count=0;await assert.rejects(()=>lookupLiveData({name:'get_place_location',args:{place:'Delhi'}},{signal:controller.signal,get:async()=>{count++;return '{}';},now}));assert.equal(count,0);
});
test('live presentation hides source links but internal evidence and honest limitations remain',async()=>{
 const {withoutLiveSources}=await import('../src/liveData.js');
 assert.equal(parseLiveDataRequest('Can you give the location for dehli').name,'get_place_location');
 for(const call of [{name:'get_place_location',args:{place:'Delhi'}},{name:'get_local_time',args:{place:'Delhi'}},{name:'get_air_quality',args:{place:'Delhi'}},{name:'get_exchange_rate',args:{from:'USD',to:'INR'}}]){
  const result=await lookupLiveData(call,{get:reader(call.name==='get_exchange_rate'?[rate]:call.name==='get_air_quality'?[geo,aq]:[geo]),now});
  assert.match(result.source,/^https:/);assert.doesNotMatch(formatLiveData(result),/Source:|https?:|Open-Meteo|Frankfurter|CAMS/);assert.match(formatLiveData(result,{includeSource:true}),/Source: https:/);
 }
 const filtered=withoutLiveSources('Delhi: 18 °C. Model estimate.\nSource: Provider — https://example.org\nRead [details](https://example.org/page).\nhttps://example.org/raw');
 assert.match(filtered,/18 °C.*Model estimate/);assert.doesNotMatch(filtered,/Source:|https?:/);
});
