import {randomBytes} from 'node:crypto';
const date=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
function bounded(s,max=300){if(typeof s!=='string'||!s.trim()||s.length>max)throw new Error('Invalid text');return s;}
function money(v){if(!Number.isSafeInteger(v)||v<0||v>1e12)throw new Error('Use integer minor currency units');return v;}
function timestamp(v){if(typeof v!=='string'||!/(Z|[+-]\d{2}:\d{2})$/.test(v)||!Number.isFinite(Date.parse(v)))throw new Error('Date/time requires ISO offset');return Date.parse(v);}
const createKinds=new Set(['sale','followup','payment','task','deadline','shift','attendance','leave','stock']);
export function createWorkflows({db,auth,env,now,addReminder,queueImage,hasImages,pause}){
 const tenant=env.BUSINESS_ID || 'default';
 if(!/^[A-Za-z0-9_-]{1,60}$/.test(tenant))throw new Error('Invalid BUSINESS_ID');
 const zone=env.BUSINESS_TIMEZONE || 'UTC';new Intl.DateTimeFormat('en',{timeZone:zone}).format();
 db.exec(`CREATE TABLE IF NOT EXISTS workflow_items(id TEXT PRIMARY KEY,tenant TEXT NOT NULL,kind TEXT NOT NULL,scope TEXT NOT NULL,ref TEXT NOT NULL,body TEXT NOT NULL,state TEXT NOT NULL,due INTEGER NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,UNIQUE(tenant,kind,ref));
 CREATE INDEX IF NOT EXISTS workflow_tenant ON workflow_items(tenant,scope);
 CREATE TABLE IF NOT EXISTS confirmations(token TEXT PRIMARY KEY,tenant TEXT NOT NULL,scope TEXT NOT NULL,action TEXT NOT NULL,body TEXT NOT NULL,expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS business_schedules(tenant TEXT NOT NULL,scope TEXT NOT NULL,kind TEXT NOT NULL,PRIMARY KEY(tenant,scope,kind));`);
 function member(scope){if(!auth.owner(scope)&&!auth.member(scope)?.approved)throw new Error('Owner approval required');}
 function permission(scope,action){member(scope);if(['sale','payment','payment_mark','stock','stock_set','leave_decide','image','sleep','approve','revoke'].includes(action)&&!auth.owner(scope))throw new Error('Owner required');}
 function validate(action,b,scope){
  permission(scope,action);
  if(!b||typeof b!=='object'||Array.isArray(b)||JSON.stringify(b).length>1500)throw new Error('Use bounded JSON');
  if(['approve','revoke'].includes(action)){if(Object.keys(b).some(k=>k!=='userId')||!/^\d{1,20}$/.test(b.userId)||!auth.member(`${b.userId}:${b.userId}`)||auth.owner(`${b.userId}:${b.userId}`))throw new Error('Use a pending/runtime employee ID from /members');return {};}
  if(action==='sleep'){if(Object.keys(b).length)throw new Error('No sleep arguments');return {};}
  if(action==='image'){if(!hasImages||Object.keys(b).some(k=>k!=='prompt'))throw new Error('Image generation not configured');bounded(b.prompt,1000);return {};}
  if(createKinds.has(action)){
   const allowed={sale:['ref','amountMinor','currency','date'],payment:['ref','amountMinor','currency','due','title'],stock:['ref','quantity','threshold','title'],attendance:['ref','date','status'],leave:['ref','from','to','reason'],task:['ref','title','due','assignee'],followup:['ref','title','due','assignee'],deadline:['ref','title','due','assignee'],shift:['ref','title','due','end','assignee']}[action];
   if(Object.keys(b).some(k=>!allowed.includes(k)))throw new Error('Unknown field');
   bounded(b.ref,100);
   let target=scope,due=0;
   if(['sale','payment'].includes(action)){money(b.amountMinor);if(!/^[A-Z]{3}$/.test(b.currency))throw new Error('ISO currency required');}
   if(action==='sale'&&!date(b.date))throw new Error('Use YYYY-MM-DD');
   if(['task','followup','deadline','shift','payment'].includes(action)){if(b.title!==undefined)bounded(b.title);due=timestamp(b.due);if(due<now()-86400000||due>now()+90*86400000)throw new Error('Due date range');}
   if(['task','followup','deadline','shift'].includes(action))bounded(b.title);
   if(b.assignee!==undefined){if(!auth.owner(scope)||!/^\d{1,20}$/.test(b.assignee))throw new Error('Only owner may assign');target=`${b.assignee}:${b.assignee}`;if(!auth.member(target)?.approved)throw new Error('Assignee must be an approved bot member');}
   if(action==='shift'&&timestamp(b.end)<=due)throw new Error('Shift end must follow start');
   if(action==='attendance'&&(!date(b.date)||!['in','out'].includes(b.status)))throw new Error('Attendance date/status required');
   if(action==='leave'&&(!date(b.from)||!date(b.to)||b.from>b.to||!bounded(b.reason)))throw new Error('Invalid leave request');
   if(action==='stock'){money(b.quantity);money(b.threshold);bounded(b.title);}
   return {target,due};
  }
  if(!['complete','payment_mark','leave_decide','stock_set'].includes(action))throw new Error('Unknown workflow');
  const allowed={complete:['id'],payment_mark:['id','status'],leave_decide:['id','status'],stock_set:['id','quantity']}[action];
  if(Object.keys(b).some(k=>!allowed.includes(k)))throw new Error('Unknown field');
  bounded(b.id,40);const item=db.prepare('SELECT * FROM workflow_items WHERE tenant=? AND id=? AND expires>?').get(tenant,b.id,now());
  if(!item||(!auth.owner(scope)&&item.scope!==scope))throw new Error('Record unavailable');
  if(action==='complete'&&!['task','followup','deadline','shift'].includes(item.kind))throw new Error('Not a task');
  if(action==='payment_mark'&&(item.kind!=='payment'||!['paid','due'].includes(b.status)))throw new Error('Invalid payment change');
  if(action==='leave_decide'&&(item.kind!=='leave'||!['approved','declined'].includes(b.status)))throw new Error('Invalid leave decision');
  if(action==='stock_set'){if(item.kind!=='stock')throw new Error('Not stock');money(b.quantity);}
  return {item};
 }
 function rows(scope){member(scope);return auth.owner(scope)?db.prepare('SELECT * FROM workflow_items WHERE tenant=? AND expires>? ORDER BY created DESC LIMIT 500').all(tenant,now()):db.prepare('SELECT * FROM workflow_items WHERE tenant=? AND scope=? AND expires>? ORDER BY created DESC LIMIT 100').all(tenant,scope,now());}
 function report(scope){
  if(!auth.owner(scope))throw new Error('Owner required');const items=rows(scope),totals={};
  for(const r of items.filter(r=>r.kind==='sale')){const b=JSON.parse(r.body);totals[b.currency]=(totals[b.currency]||0)+b.amountMinor;}
  const count=(kind,state)=>items.filter(r=>r.kind===kind&&(!state||r.state===state)).length;
  const overdue=items.filter(r=>r.due&&r.due<now()&&!['done','paid','approved','declined'].includes(r.state)).length;
  const low=items.filter(r=>r.kind==='stock'&&JSON.parse(r.body).quantity<=JSON.parse(r.body).threshold).map(r=>r.ref);
  return `Business ${tenant}; zone ${zone}; observed ${new Date(now()).toISOString()}\nSales totals in minor units (retained records only): ${JSON.stringify(totals)}\nPayments due: ${count('payment','due')}; overdue open items: ${overdue}; tasks: ${count('task','open')}; follow-ups: ${count('followup','open')}; shifts: ${count('shift','open')}; attendance events: ${count('attendance')}; leave pending: ${count('leave','requested')}\nLow stock: ${low.slice(0,15).join(', ')||'none'}. Records are entered/confirmed by members, not bank-verified.`;
 }
 return {
  tenant,zone,report,
  cleanup(){db.prepare('DELETE FROM confirmations WHERE expires<=?').run(now());db.prepare('DELETE FROM workflow_items WHERE expires<=?').run(now());},
  schedules(){return db.prepare('SELECT scope FROM business_schedules WHERE tenant=?').all(tenant).filter(r=>auth.owner(r.scope));},
  context(scope){if(!auth.member(scope)?.approved)return '';return rows(scope).slice(0,15).map(r=>`${r.id} ${r.kind} ${r.state}: ${r.body}`).join('\n').slice(0,2500);},
  forget(scope){db.prepare('DELETE FROM confirmations WHERE tenant=? AND scope=?').run(tenant,scope);db.prepare('DELETE FROM workflow_items WHERE tenant=? AND scope=?').run(tenant,scope);db.prepare('DELETE FROM business_schedules WHERE tenant=? AND scope=?').run(tenant,scope);},
  async handle(scope,command,args,send){
   if(command==='reports'){if(!auth.owner(scope)||!['on','off'].includes(args))throw new Error('Owner: /reports on|off');if(args==='on')db.prepare("INSERT OR IGNORE INTO business_schedules VALUES(?,?,'daily')").run(tenant,scope);else db.prepare('DELETE FROM business_schedules WHERE tenant=? AND scope=?').run(tenant,scope);await send('Daily local-date report schedule updated.');return true;}
   if(command==='ownerreport'||command==='sales'){await send(report(scope));return true;}
   if(command==='workflow'){
    const space=args.indexOf(' '),action=space<0?args:args.slice(0,space),value=space<0?'{}':args.slice(space+1);
    if(action==='list'){const data=rows(scope);await send(data.slice(0,20).map(r=>`${r.id} ${r.kind} ${r.state} ${r.body}`).join('\n').slice(0,3500)||'No workflow items.');return true;}
    const body=JSON.parse(value);validate(action,body,scope);
    db.prepare('DELETE FROM confirmations WHERE expires<=?').run(now());
    if(db.prepare('SELECT count(*) n FROM confirmations').get().n>=100)throw new Error('Confirmation quota');
    const token=randomBytes(12).toString('hex');db.prepare('INSERT INTO confirmations VALUES(?,?,?,?,?,?)').run(token,tenant,scope,action,JSON.stringify(body),now()+600000);
    await send(`Proposed ${action}: ${JSON.stringify(body)}\nConfirm within 10 minutes using /confirm ${token}. No external customer contact occurs.`);return true;
   }
   if(command!=='confirm')return false;
   db.exec('BEGIN IMMEDIATE');
   try{
    const p=db.prepare('SELECT * FROM confirmations WHERE token=? AND scope=? AND tenant=? AND expires>?').get(args,scope,tenant,now());
    if(!p)throw new Error('Expired/used confirmation');const b=JSON.parse(p.body),v=validate(p.action,b,scope);
    if(['approve','revoke'].includes(p.action))auth[p.action](`${b.userId}:${b.userId}`);
    else if(p.action==='sleep'){if(!pause())throw new Error('Sleep could not be saved');}
    else if(p.action==='image')queueImage(scope,p.body);
    else if(createKinds.has(p.action)){
     if(db.prepare('SELECT count(*) n FROM workflow_items').get().n>=2000||rows(scope).length>=500)throw new Error('Workflow quota');
     const id=randomBytes(8).toString('hex'),state=p.action==='payment'?'due':p.action==='leave'?'requested':p.action==='attendance'?'recorded':'open';
     db.prepare('INSERT INTO workflow_items VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,tenant,p.action,v.target,b.ref,p.body,state,v.due,now(),now()+90*86400000);
     if(p.action==='stock'&&b.quantity<=b.threshold)addReminder(scope,`Low stock ${b.ref}: ${b.quantity} (threshold ${b.threshold})`,now());
     if(v.due)addReminder(v.target,`Workflow ${id} ${p.action}: ${b.title||b.ref}`,v.due);
    }else{
     let state=v.item.state,body=JSON.parse(v.item.body);
     if(p.action==='complete')state='done';if(p.action==='payment_mark'||p.action==='leave_decide')state=b.status;if(p.action==='stock_set'){body.quantity=b.quantity;if(body.quantity<=body.threshold)addReminder(scope,`Low stock ${v.item.ref}: ${body.quantity}`,now());}
     db.prepare('UPDATE workflow_items SET state=?,body=? WHERE id=? AND tenant=?').run(state,JSON.stringify(body),v.item.id,tenant);
     if(['done','paid','declined'].includes(state))db.prepare("DELETE FROM records WHERE scope=? AND kind='reminder' AND body LIKE ?").run(v.item.scope,`Workflow ${v.item.id} %`);
    }
    db.prepare('DELETE FROM confirmations WHERE token=?').run(args);db.exec('COMMIT');
   }catch(error){db.exec('ROLLBACK');throw error;}
   await send('Confirmed and saved. Reusing the confirmation cannot repeat the change.');return true;
  },
 };
}
