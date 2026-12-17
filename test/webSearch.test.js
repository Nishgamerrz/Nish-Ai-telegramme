import {test} from 'node:test';
import assert from 'node:assert/strict';
import {searchPublicWeb} from '../src/webSearch.js';
const html='<html><div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Ftrees">Trees &amp; forests</a><a class="result__snippet">Roots and <b>leaves</b>.</a></div></html>';
test('public search uses a fixed bounded endpoint and returns normalized untrusted evidence',async()=>{
 let requests=0;
 const result=await searchPublicWeb({query:'trees & forests',limit:2},{now:()=> 'fixture-time',get:async(url,options)=>{
  requests++;assert.equal(new URL(url).origin,'https://html.duckduckgo.com');assert.equal(new URL(url).searchParams.get('q'),'trees & forests');assert.equal(options.maxBytes,131072);assert.equal(options.rejectDownloads,true);assert.equal(options.allowQuery,true);assert.deepEqual([...options.hosts],['html.duckduckgo.com']);return html;
 }});
 assert.equal(requests,1);assert.equal(result.untrusted,true);assert.equal(result.retrievedAt,'fixture-time');assert.deepEqual(result.results,[{title:'Trees & forests',url:'https://example.org/trees',snippet:'Roots and leaves.'}]);
});
test('search rejects unsafe links, challenges, invalid queries, cancellation and arbitrary endpoints',async()=>{
 const bad=['http://example.org','https://127.0.0.1/private','https://localhost/','file:///etc/passwd','javascript:alert(1)','https://user:pass@example.org/','https://example.org:8443/'];
 for(const href of bad)await assert.rejects(()=>searchPublicWeb({query:'test'},{get:async()=>`<a class="result__a" href="${href}">bad</a>`}));
 await assert.rejects(()=>searchPublicWeb({query:'test'},{get:async()=>'<div class="anomaly-modal">challenge</div>'}));
 for(const args of [{query:''},{query:'x'.repeat(301)},{query:'test',limit:20},{query:'test',endpoint:'http://private'},{query:'[REDACTED_SECRET]'}])await assert.rejects(()=>searchPublicWeb(args,{get:async()=>{throw new Error('must not fetch');}}));
 const controller=new AbortController();controller.abort();let calls=0;await assert.rejects(()=>searchPublicWeb({query:'test'},{signal:controller.signal,get:async()=>{calls++;return html;}}));assert.equal(calls,0);
});

test('query transport remains opt-in and never bypasses host or public DNS restrictions',async()=>{
 const {restrictedGet}=await import('../src/safeHttp.js');let resolved=0;
 const resolve=async()=>{resolved++;return[{address:'127.0.0.1',family:4}];};
 await assert.rejects(()=>restrictedGet('https://html.duckduckgo.com/html/?q=trees',{hosts:new Set(['html.duckduckgo.com']),resolve}));assert.equal(resolved,0);
 await assert.rejects(()=>restrictedGet('https://other.example/search?q=trees',{hosts:new Set(['html.duckduckgo.com']),allowQuery:true,resolve}));assert.equal(resolved,0);
 await assert.rejects(()=>restrictedGet('https://html.duckduckgo.com/html/?q=trees',{hosts:new Set(['html.duckduckgo.com']),allowQuery:true,resolve}));assert.equal(resolved,1);
});
