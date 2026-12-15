import {createHash} from 'node:crypto';
import {MAX_TELEGRAM_FILE_BYTES,sanitizeWorkspacePath} from './fileTools.js';
export const savedWorkspaceName=(id,name)=>`${id}_${sanitizeWorkspacePath(name).slice(0,95)}`;
const TOTAL=4*1024*1024,USER=4*1024*1024;
export function createSavedFiles({db,auth,now,flush}){
 db.exec(`CREATE TABLE IF NOT EXISTS saved_files(scope TEXT NOT NULL,id TEXT NOT NULL,filename TEXT NOT NULL,raw TEXT NOT NULL,extracted TEXT NOT NULL,bytes INTEGER NOT NULL,created INTEGER NOT NULL,PRIMARY KEY(scope,id));`);
 const scopeOf=message=>{const scope=`${message.chat.id}:${message.from.id}`;if(message.chat.type!=='private'||!auth.authenticated(scope))throw new Error('Unlock required');return scope;};
 return{
  async save(message,{filename,buffer,files=[]}){
   const scope=scopeOf(message);if(!Buffer.isBuffer(buffer)||buffer.length>MAX_TELEGRAM_FILE_BYTES)throw new Error('Upload limit');
   const id=createHash('sha256').update(buffer).digest('hex').slice(0,24);
   const existing=db.prepare('SELECT bytes,extracted FROM saved_files WHERE scope=? AND id=?').get(scope,id);
   const extracted=JSON.stringify(files.map(f=>({filename:sanitizeWorkspacePath(f.filename),content:String(f.content)})));
   if(existing&&(!files.length||existing.extracted===extracted)){await flush();return id;}
   if(Buffer.byteLength(extracted)>90000||files.length>8)throw new Error('Extraction quota');
   const raw=buffer.toString('base64'),bytes=Buffer.byteLength(raw)+Buffer.byteLength(extracted);
   const own=db.prepare('SELECT count(*) n,coalesce(sum(bytes),0) bytes FROM saved_files WHERE scope=?').get(scope);
   const all=db.prepare('SELECT count(*) n,coalesce(sum(bytes),0) bytes FROM saved_files').get();
   if((!existing&&(own.n>=20||all.n>=64))||own.bytes-(existing?.bytes||0)+bytes>USER||all.bytes-(existing?.bytes||0)+bytes>TOTAL)throw new Error('Saved file quota reached');
   db.prepare('INSERT OR REPLACE INTO saved_files VALUES(?,?,?,?,?,?,?)').run(scope,id,sanitizeWorkspacePath(filename),raw,extracted,bytes,now());await flush();return id;
  },
  list(message){return db.prepare('SELECT id,filename,created FROM saved_files WHERE scope=? ORDER BY created DESC,id LIMIT 20').all(scopeOf(message));},
  load(message){return db.prepare('SELECT id,extracted FROM saved_files WHERE scope=? ORDER BY created,id LIMIT 20').all(scopeOf(message)).flatMap(r=>JSON.parse(r.extracted).map(f=>({...f,filename:savedWorkspaceName(r.id,f.filename)})));},
  get(message,id){if(!/^[a-f0-9]{24}$/.test(id))throw new Error('Invalid file ID');const row=db.prepare('SELECT filename,raw FROM saved_files WHERE scope=? AND id=?').get(scopeOf(message),id);if(!row)throw new Error('File not found');return{filename:row.filename,buffer:Buffer.from(row.raw,'base64')};},
  remove(message,id){if(!/^[a-f0-9]{24}$/.test(id))throw new Error('Invalid file ID');return db.prepare('DELETE FROM saved_files WHERE scope=? AND id=?').run(scopeOf(message),id).changes;},
  forget(scope){db.prepare('DELETE FROM saved_files WHERE scope=?').run(scope);},
 };
}
