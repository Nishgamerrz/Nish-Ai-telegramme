import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chatPasswordReusesCredential} from '../src/credentialSafety.js';
test('chat-password reuse detection covers service credentials without returning their values',()=>{
 for(const key of ['TEMPAICHAT_API_TOKEN','TELEGRAM_BOT_TOKEN','OPENAI_API_KEY','DATABASE_URL_12','GOOGLE_OAUTH_REFRESH_TOKEN','NISH_CLIENT_API_TOKEN']){
  assert.equal(chatPasswordReusesCredential({BOT_CHAT_PASSWORD:'fixture-private', [key]:'fixture-private'}),true,key);
 }
 assert.equal(chatPasswordReusesCredential({CHAT_KEY:'fixture-private',TEMPAICHAT_API_TOKEN:'fixture-private'}),true);
 assert.equal(chatPasswordReusesCredential({BOT_CHAT_PASSWORD:'distinct',TEMPAICHAT_API_TOKEN:'different'}),false);
 assert.equal(chatPasswordReusesCredential({BOT_CHAT_PASSWORD:'distinct',CHAT_KEY:'distinct',BOT_OWNER_PASSWORD:'distinct'}),false);
 assert.equal(chatPasswordReusesCredential({}),false);
});
