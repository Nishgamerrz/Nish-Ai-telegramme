import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSessionRecall,recallPageNumber,formatRecallPage} from '../src/chatRecall.js';
test('explicit recall phrases route to bounded pagination, never arbitrary historical actions',()=>{
 assert.equal(recallPageNumber('What did I said in this chat tell everything'),1);
 assert.equal(recallPageNumber('What did I say in this chat?'),1);
 assert.equal(recallPageNumber('Show chat history page 2'),2);
 for(const q of ['Create a PDF of chat history','delete all my messages','tell Delhi weather','show chat history page 0'])assert.equal(recallPageNumber(q),null);
});
test('temporary recall retains standalone prompts, isolates chat/user scope, expires and clears',()=>{
 let clock=0;const archive=createSessionRecall({now:()=>clock});
 for(let i=0;i<15;i++)archive.add('1:1',`Question ${i}`);
 assert.equal(archive.page('1:1',1).rows.length,10);assert.equal(archive.page('1:1',1).total,15);assert.equal(archive.page('1:1',2).rows[0].prompt,'Question 10');assert.equal(archive.page('2:1',1).total,0);assert.equal(archive.page('1:2',1).total,0);
 const output=formatRecallPage(archive.page('1:1',1),1);assert.match(output,/not a claim of every Telegram message/);assert.match(output,/page 2/);assert.match(output,/Temporary/);
 archive.forgetUser('1');assert.equal(archive.page('1:1',1).total,0);archive.add('1:1','new');clock=900001;assert.equal(archive.page('1:1',1).total,0);
});
