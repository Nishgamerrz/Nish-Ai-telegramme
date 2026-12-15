import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createChatHistory} from '../src/chatHistory.js';
test('chat archive rejects over-quota writes without trimming existing users or full text',()=>{
 const db=new DatabaseSync(':memory:');try{
  const history=createChatHistory({db,now:()=>1});
  for(let i=0;i<5;i++)history.save('one',`${i}`+'x'.repeat(49999),'y'.repeat(50000),'completed');
  assert.throws(()=>history.save('one','too big','z'.repeat(50000),'pending'),/quota/);
  assert.equal(db.prepare('SELECT count(*) n FROM chat_history WHERE scope=?').get('one').n,5);
  assert.equal(db.prepare('SELECT length(answer) n FROM chat_history LIMIT 1').get().n,50000);
  history.save('two','question','other user','completed');history.forget('one');
  assert.equal(history.search('one','',2).length,0);assert.equal(history.search('two','',2)[0].answer,'other user');
  assert.throws(()=>history.save('two','x'.repeat(100001),'','pending'),/turn limit/);
 }finally{db.close();}
});
