import {createHash,timingSafeEqual} from 'node:crypto';
const hash=s=>createHash('sha256').update(String(s)).digest('hex');
export function createBusinessAuth({db,env,now}){
 const secrets=Object.entries(env).filter(([key])=>!['BOT_CHAT_PASSWORD','BOT_OWNER_PASSWORD'].includes(key)&&/(TOKEN|SECRET|API_KEY|DATABASE_URL(?:_?\d+)?|PASSWORD)$/.test(key)).map(([,value])=>value).filter(Boolean);
 const ownerEnabled=Boolean(env.BOT_OWNER_PASSWORD&&env.BOT_OWNER_PASSWORD!==env.BOT_CHAT_PASSWORD&&!secrets.includes(env.BOT_OWNER_PASSWORD));
 if(!env.BOT_CHAT_PASSWORD||env.BOT_CHAT_PASSWORD.length>4096)throw new Error('Nonempty chat password required');
 db.exec(`CREATE TABLE IF NOT EXISTS members(scope TEXT PRIMARY KEY,role TEXT NOT NULL,approved INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS password_prompts(scope TEXT PRIMARY KEY,expires INTEGER NOT NULL,owner INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS auth_sessions(scope TEXT PRIMARY KEY,expires INTEGER NOT NULL,version TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS login_attempts(scope TEXT PRIMARY KEY,count INTEGER NOT NULL,until INTEGER NOT NULL);`);
 const version=hash(env.BOT_CHAT_PASSWORD+'\0'+env.BOT_OWNER_PASSWORD);
 function member(scope){return db.prepare('SELECT * FROM members WHERE scope=?').get(scope);}
 return {
  member,
  resume(){db.prepare('UPDATE auth_sessions SET expires=? WHERE version=? AND expires>?').run(8640000000000000,version,now());},
  ownerAvailable:ownerEnabled,
  pending(scope){return db.prepare('SELECT owner FROM password_prompts WHERE scope=? AND expires>?').get(scope,now());},
  prompt(scope,owner=false){if(db.prepare('SELECT count(*) n FROM password_prompts').get().n>=1000)db.prepare('DELETE FROM password_prompts WHERE expires<=?').run(now());if(db.prepare('SELECT count(*) n FROM password_prompts').get().n>=1000)throw new Error('Login busy');db.prepare('INSERT OR REPLACE INTO password_prompts VALUES(?,?,?)').run(scope,now()+300000,owner?1:0);},
  clearPrompt(scope){db.prepare('DELETE FROM password_prompts WHERE scope=?').run(scope);},
  cleanup(){db.prepare('DELETE FROM auth_sessions WHERE expires<=? OR version!=?').run(now(),version);db.prepare('DELETE FROM login_attempts WHERE until<=?').run(now());},
  authenticated(scope){return Boolean(db.prepare('SELECT 1 FROM auth_sessions WHERE scope=? AND expires>? AND version=?').get(scope,now(),version));},
  owner(scope){return ownerEnabled&&member(scope)?.role==='owner';},
  async login(scope,value,owner=false){
   if(owner&&!ownerEnabled)throw new Error('Owner access disabled until an independent owner password is configured');
   db.exec('BEGIN IMMEDIATE');
   try{
    db.prepare('DELETE FROM login_attempts WHERE until<=?').run(now());
    db.prepare('DELETE FROM auth_sessions WHERE expires<=? OR version!=?').run(now(),version);
    const attempt=db.prepare('SELECT * FROM login_attempts WHERE scope=?').get(scope);
    if(attempt?.count>=5&&attempt.until>now())throw new Error('Login temporarily locked');
    if(db.prepare('SELECT count(*) n FROM login_attempts').get().n>=2000&&!attempt)throw new Error('Login busy');
    const expected=hash(owner?env.BOT_OWNER_PASSWORD:env.BOT_CHAT_PASSWORD),actual=hash(value);
    if(!timingSafeEqual(Buffer.from(expected),Buffer.from(actual))){
      db.prepare('INSERT INTO login_attempts VALUES(?,1,?) ON CONFLICT(scope) DO UPDATE SET count=count+1').run(scope,now()+900000);
      db.exec('COMMIT');return false;
    }
    const existingOwner=db.prepare("SELECT scope FROM members WHERE role='owner'").get();
    if(owner&&existingOwner&&existingOwner.scope!==scope)throw new Error('Owner already bound; operator recovery required');
    if(!member(scope)&&db.prepare('SELECT count(*) n FROM members').get().n>=1000)throw new Error('Member limit');
    db.prepare("INSERT OR IGNORE INTO members VALUES(?,'employee',0)").run(scope);
    if(owner)db.prepare("UPDATE members SET role='owner',approved=1 WHERE scope=?").run(scope);
    db.prepare('INSERT OR REPLACE INTO auth_sessions VALUES(?,?,?)').run(scope,8640000000000000,version);
    db.prepare('DELETE FROM login_attempts WHERE scope=?').run(scope);
    db.exec('COMMIT');return true;
   }catch(error){db.exec('ROLLBACK');throw error;}
  },
  logout(scope){db.prepare('DELETE FROM auth_sessions WHERE scope=?').run(scope);},
  list(){return db.prepare('SELECT scope,role,approved FROM members LIMIT 50').all();},
  approve(scope){db.prepare("UPDATE members SET approved=1 WHERE scope=? AND role!='owner'").run(scope);},
  revoke(scope){db.prepare("UPDATE members SET approved=0 WHERE scope=? AND role!='owner'").run(scope);db.prepare("DELETE FROM auth_sessions WHERE scope=? AND scope NOT IN (SELECT scope FROM members WHERE role='owner')").run(scope);},
 };
}
