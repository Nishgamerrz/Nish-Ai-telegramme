import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createResourceBudget} from '../src/resourceBudget.js';
function fixture(){
 let clock=0,usage=0,memory=40;
 const values={'/sys/fs/cgroup/memory.max':'100','/sys/fs/cgroup/cpu.max':'10000 100000'};
 const budget=createResourceBudget({env:{},constrainedMemory:()=>0,readValue:path=>path.endsWith('memory.current')?String(memory):path.endsWith('cpu.stat')?`usage_usec ${usage}`:values[path]||'',now:()=>clock});
 return {budget,set(m,c,u){memory=m;clock=c;usage=u;}};
}
test('automatic cgroup memory threshold rejects pressure and recovers without discarding state',()=>{
 const f=fixture();assert.equal(f.budget.check().allowed,true);
 f.set(71,1000,0);assert.deepEqual(f.budget.check(),{allowed:false,reason:'memory'});
 f.set(40,2000,0);assert.equal(f.budget.check().allowed,true);
});
test('CPU admission respects fractional container quota and samples bounded windows',()=>{
 const f=fixture();f.budget.check();f.set(40,1000,98000);
 assert.deepEqual(f.budget.check(),{allowed:false,reason:'cpu'});
 f.set(40,1500,98000);assert.equal(f.budget.check().allowed,false);
 f.set(40,4000,98000);assert.equal(f.budget.check().allowed,true);
});
test('fallback works without cgroup files and invalid configured thresholds are rejected',()=>{
 const b=createResourceBudget({env:{},readValue:()=>'',constrainedMemory:()=>100,memoryUsage:()=>90,cpuUsage:()=>({user:0,system:0})});
 assert.equal(b.check().reason,'memory');
 assert.throws(()=>createResourceBudget({env:{RESOURCE_MEMORY_PERCENT:'100'}}),/between/);
});

test('256 MiB hosts reserve 30 percent by default; larger hosts and explicit overrides retain their policy',()=>{
 const make=(limit,used,env={})=>createResourceBudget({env,constrainedMemory:()=>limit,memoryUsage:()=>used,readValue:()=>'',cpuUsage:()=>({user:0,system:0})});
 const MiB=1024*1024;
 assert.equal(make(256*MiB,180*MiB).check().allowed,false);
 assert.equal(make(256*MiB,170*MiB).check().allowed,true);
 assert.equal(make(512*MiB,400*MiB).check().allowed,true);
 assert.equal(make(256*MiB,180*MiB,{RESOURCE_MEMORY_PERCENT:'85'}).check().allowed,true);
});
