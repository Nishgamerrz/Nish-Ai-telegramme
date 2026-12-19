import {test} from 'node:test';
import assert from 'node:assert/strict';
import {localConversationReply} from '../src/conversationIntent.js';
test('only complete small-talk messages get a local tool-free reply',()=>{
 for(const text of ['hi','Hiiii brooooo!!','Broorororo hello','Hello ooo','hey there','hi how are you?','thanks brooo'])assert.equal(typeof localConversationReply(text),'string',text);
 for(const text of ['Hi tell Delhi temp','Hello create a PDF','hi search again','Explain greetings in Python','yes','ok','continue','thanks, now delete my files'])assert.equal(localConversationReply(text),null,text);
});
