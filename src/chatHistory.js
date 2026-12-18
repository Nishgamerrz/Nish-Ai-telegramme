// Full redacted AI exchanges within explicit storage quotas; never a cross-user index.
export function createChatHistory({db,now}){
 db.exec(`CREATE TABLE IF NOT EXISTS chat_history(id INTEGER PRIMARY KEY,scope TEXT NOT NULL,prompt TEXT NOT NULL,answer TEXT NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS chat_history_scope ON chat_history(scope,id);`);
 return {
  save(scope,prompt,answer,state){
   if(typeof prompt!=='string'||typeof answer!=='string'||prompt.length+answer.length>100000)throw new Error('Chat archive turn limit');
   const last=db.prepare('SELECT id,prompt FROM chat_history WHERE scope=? ORDER BY id DESC LIMIT 1').get(scope);
   const id=state!=='pending'&&last?.prompt===prompt?last.id:Number(db.prepare('SELECT coalesce(max(id),0)+1 id FROM chat_history').get().id);
   const own=db.prepare('SELECT count(*) n,coalesce(sum(length(CAST(prompt AS BLOB))+length(CAST(answer AS BLOB))),0) bytes FROM chat_history WHERE scope=? AND id!=?').get(scope,id);
   const all=db.prepare('SELECT count(*) n,coalesce(sum(length(CAST(prompt AS BLOB))+length(CAST(answer AS BLOB))),0) bytes FROM chat_history WHERE id!=?').get(id);
   const bytes=Buffer.byteLength(prompt)+Buffer.byteLength(answer);
   if(own.n>=250||all.n>=1000||own.bytes+bytes>512*1024||all.bytes+bytes>2*1024*1024)throw new Error('Chat archive quota; delete saved history to free space');
   db.prepare('INSERT OR REPLACE INTO chat_history VALUES(?,?,?,?,?,?)').run(id,scope,prompt,answer,state,now());
  },
  page(scope,page=1){
   if(!Number.isInteger(page)||page<1||page>999)throw new Error('Invalid archive page');
   const total=db.prepare('SELECT count(*) n FROM chat_history WHERE scope=?').get(scope).n;
   const rows=db.prepare('SELECT prompt,state FROM chat_history WHERE scope=? ORDER BY id ASC LIMIT 10 OFFSET ?').all(scope,(page-1)*10);
   return {rows,total,hasMore:total>page*10};
  },
  recent(scope){return db.prepare("SELECT prompt,answer FROM chat_history WHERE scope=? AND state='completed' ORDER BY id DESC LIMIT 3").all(scope).reverse().map(r=>`User: ${r.prompt}\nAssistant: ${r.answer}`).join('\n').slice(-3000);},
  search(scope,query,limit){return db.prepare('SELECT prompt,answer,state FROM chat_history WHERE scope=? AND (instr(lower(prompt),lower(?))>0 OR instr(lower(answer),lower(?))>0) ORDER BY id DESC LIMIT ?').all(scope,query,query,limit).map(r=>({prompt:r.prompt.slice(0,1000),answer:r.answer.slice(0,1500),state:r.state}));},
  forget(scope){db.prepare('DELETE FROM chat_history WHERE scope=?').run(scope);},
 };
}
