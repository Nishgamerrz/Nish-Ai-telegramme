import {readFileSync} from 'node:fs';
import {totalmem,availableParallelism} from 'node:os';
const number=value=>{const n=Number(value);return Number.isFinite(n)&&n>0?n:null;};
const read=path=>{try{return readFileSync(path,'utf8').trim();}catch{return '';}};
// Admission control, not autoscaling. No intervals, shell commands or user/file scans.
export function createResourceBudget({env=process.env,readValue=read,memoryUsage=()=>process.memoryUsage().rss,constrainedMemory=()=>process.constrainedMemory?.(),cpuUsage=()=>process.cpuUsage(),now=Date.now}={}){
 const percent=(key,fallback)=>{const n=number(env[key]);if(n===null)return fallback;if(n<50||n>99)throw new Error(`${key} must be between 50 and 99`);return n;};
 // Validate explicit settings at construction as well as on admission.
 percent('RESOURCE_MEMORY_PERCENT',85);
 const cpuThreshold=percent('RESOURCE_CPU_PERCENT',95)/100;
 let baseline=null,cpuBlockedUntil=0;
 return {check(){
  const limit=number(readValue('/sys/fs/cgroup/memory.max'));
  const limits=[limit,number(constrainedMemory()),totalmem()].filter(Boolean);
  const memoryLimit=Math.min(...limits);
  // Keep ~77 MiB for transient buffers/workers on a 256 MiB host, not just ~38 MiB.
  const memoryThreshold=percent('RESOURCE_MEMORY_PERCENT',memoryLimit<=256*1024*1024?70:85)/100;
  const memoryUsed=limit?(number(readValue('/sys/fs/cgroup/memory.current'))||memoryUsage()):memoryUsage();
  const [quota,period]=readValue('/sys/fs/cgroup/cpu.max').split(/\s+/).map(number);
  const cores=quota&&period?quota/period:availableParallelism();
  const usage=readValue('/sys/fs/cgroup/cpu.stat').match(/^usage_usec\s+(\d+)$/m);
  const fallback=usage?null:cpuUsage(),used=usage?Number(usage[1]):fallback.user+fallback.system;
  const time=now();
  if(!baseline||time<baseline.time){baseline={time,used};}
  else if(time-baseline.time>=1000){
   const fraction=Math.max(0,used-baseline.used)/((time-baseline.time)*1000*cores);
   cpuBlockedUntil=fraction>=cpuThreshold?time+3000:0;baseline={time,used};
  }
  const reason=memoryUsed>=memoryLimit*memoryThreshold?'memory':time<cpuBlockedUntil?'cpu':null;
  return {allowed:!reason,reason};
 }};
}
export const resourceBudget=createResourceBudget();
