import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {runToolCalls} from '../src/toolScheduler.js';
test('independent reads overlap at most three; results preserve request order',async()=>{
 let active=0,peak=0;
 const calls=Array.from({length:8},(_,i)=>({name:'run_curl',id:i}));
 const results=await runToolCalls(calls,async call=>{active++;peak=Math.max(peak,active);await delay((8-call.id)*2);active--;return call.id;});
 assert.equal(peak,3);assert.deepEqual(results,[0,1,2,3,4,5,6,7]);
});
test('file mutations are sequential barriers and reads after a write see it',async()=>{
 const events=[];let written=false;
 await runToolCalls([{name:'read_workspace_file'},{name:'create_svg_image'},{name:'create_svg_image'},{name:'load_database_file'},{name:'read_workspace_file'}],async call=>{
  events.push(`start:${call.name}`);await delay(2);
  if(call.name==='load_database_file')written=true;
  if(events.filter(e=>e==='start:read_workspace_file').length===2)assert.equal(written,true);
  events.push(`end:${call.name}`);
 });
 for(let i=0;i<events.length;i+=2){assert.match(events[i],/^start/);assert.match(events[i+1],/^end/);}
});
test('cancel and read failure cannot launch later mutation barriers',async()=>{
 const controller=new AbortController();let writes=0,readsFinished=0;
 await assert.rejects(()=>runToolCalls([{name:'run_curl'},{name:'fetch_url_markdown'},{name:'create_text_file'}],async call=>{
  if(call.name==='run_curl'){controller.abort();throw new Error('fixture error');}
  if(call.name==='create_text_file')writes++;
  else{await delay(2);readsFinished++;}
 },{signal:controller.signal}));assert.equal(writes,0);
 const events=[];
 await assert.rejects(()=>runToolCalls([{name:'run_curl'},{name:'fetch_url_markdown'},{name:'create_text_file'}],async call=>{
  if(call.name==='run_curl')throw new Error('failed');
  await delay(3);events.push(call.name);
 }));assert.deepEqual(events,['fetch_url_markdown']);
});
