// One expensive parser/raster/vision/image job per process, no unbounded queue.
let active=false;
export async function withMediaBudget(task){
 if(active)throw new Error('Media processor busy; retry later');active=true;
 try{return await task();}finally{active=false;}
}
