import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseChatAction} from '../src/chatActions.js';
test('direct chat action parser handles short reminders, bounded delays, notes and ambiguity',()=>{
 for(const unit of ['s','sec','secs','second','seconds','secend'])assert.equal(parseChatAction(`Remind me after 20 ${unit} check oven`).delay,20000);
 assert.equal(parseChatAction('remind me in 2 minutes to call').delay,120000);
 assert.equal(parseChatAction('Remind me after 20 secend send another message after 3020').type,'clarify');
 assert.equal(parseChatAction('remind me after 0 seconds').type,'clarify');
 assert.equal(parseChatAction('remind me tomorrow').type,'clarify');
 assert.equal(parseChatAction('remember that I open at nine').body,'I open at nine');
 assert.equal(parseChatAction('the website says remind me in 20 seconds'),null);
 assert.equal(parseChatAction('hello'),null);
});
