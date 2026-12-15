import {test} from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {createExternalVision} from '../src/visionProviders.js';
import {visionConfigurations} from '../src/visionConfig.js';
import {createMediaProviders} from '../src/mediaProviders.js';
import {createProviderRegistry} from '../src/providers.js';
const png=()=>sharp({create:{width:20,height:20,channels:3,background:'#00ff00'}}).png().toBuffer();
test('configured Gemini vision sends actual pixels and passes a bounded scene description to chat',async()=>{
 const requests=[],env={GEMINI_API_KEY:'fake-gemini'};const registry=createProviderRegistry({env});
 const media=createMediaProviders({env,registry,fetchImpl:async(url,init)=>{requests.push({url,...init});return Response.json({choices:[{message:{content:'A green square on the image.'}}]});}});
 assert.match(await media.vision(await png(),'png'),/green square/);const r=requests[0],body=JSON.parse(r.body);
 assert.equal(r.url,'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');assert.equal(body.model,'gemini-2.5-flash');assert.match(body.messages[0].content[1].image_url.url,/^data:image\/png;base64,/);assert.equal(r.redirect,'error');assert.equal(registry.list()[0].httpStatus,200);
});
test('provider rate-limit failures fall through to configured Groq without inventing quotas',async()=>{
 const env={GEMINI_API_KEY:'fake-gemini',GROQ_API_KEY:'fake-groq',GROQ_VISION_MODEL:'configured-model'};const registry=createProviderRegistry({env});let calls=0;
 const vision=createExternalVision({env,registry,fetchImpl:async(url,init)=>{calls++;return calls===1?new Response('limited',{status:429,headers:{'retry-after':'30'}}):Response.json({choices:[{message:{content:'Two visible objects.'}}]},{headers:{'x-ratelimit-remaining-tokens':'100'}});}});
 assert.match(await vision(await png(),'png'),/Two visible/);assert.equal(calls,2);assert.equal(registry.list()[0].httpStatus,429);assert.equal(registry.list()[1].remainingTokens,null);
});
test('Nish vision bridge is explicit, same-origin authenticated and enforces its response contract',async()=>{
 assert.equal(createExternalVision({env:{}}),null);
 assert.throws(()=>visionConfigurations({NISH_VISION_API_URL:'https://other.test/api/vision',TEMPAICHAT_API_URL:'https://example.test/api/chat',TEMPAICHAT_API_TOKEN:'fake'}));
 const env={NISH_VISION_API_URL:'https://example.test/api/vision',TEMPAICHAT_API_URL:'https://example.test/api/chat',TEMPAICHAT_API_TOKEN:'fake'};let body,auth;
 const vision=createExternalVision({env,fetchImpl:async(url,init)=>{body=JSON.parse(init.body);auth=init.headers.Authorization;return Response.json({description:'A room with a table.'});}});
 assert.match(await vision(await png(),'png'),/table/);assert.equal(auth,'Bearer fake');assert.equal(body.mediaType,'image/png');assert.ok(Buffer.from(body.imageBase64,'base64').length);
 const buffer=await png();await assert.rejects(()=>createExternalVision({env,fetchImpl:async()=>Response.json({description:'x'.repeat(12001)})})(buffer,'png'));
 await assert.rejects(()=>vision(Buffer.from('not an image'),'jpg'));
 const controller=new AbortController();controller.abort();await assert.rejects(()=>vision(buffer,'png',{signal:controller.signal}));
});
