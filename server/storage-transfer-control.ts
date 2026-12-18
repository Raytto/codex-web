import {AsyncLocalStorage} from 'node:async_hooks';
import type {ChildProcess} from 'node:child_process';
import type {Stream} from 'node:stream';

type Transfer={controller:AbortController;lastProgress:number;stage:string;bytes:number;started:number};
const transfers=new AsyncLocalStorage<Transfer>();
export function storageTransferSignal():AbortSignal|undefined{return transfers.getStore()?.controller.signal;}
export function storageTransferProgress(stage:string,bytes=0):void{
 const transfer=transfers.getStore();if(!transfer)return;
 if(transfer.controller.signal.aborted)return;
 transfer.lastProgress=Date.now();transfer.stage=stage;transfer.bytes+=bytes;
}
export function storageTransferCheck():void{storageTransferSignal()?.throwIfAborted();}
export function watchStorageChild(child:ChildProcess):()=>void{
 const signal=storageTransferSignal();let force:ReturnType<typeof setTimeout>|undefined;
 const abort=()=>{child.kill('SIGTERM');force=setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');},1000);};
 signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
 return()=>{signal?.removeEventListener('abort',abort);if(force)clearTimeout(force);};
}
/** Inactivity, not object age or the between-object maintenance budget.
 * Nested upload/verification progress keeps a backpressured archive alive. */
export async function withStorageTransfer<T>(operation:(signal:AbortSignal)=>Promise<T>,idleMs=300_000,admission?:()=>void):Promise<T>{
 if(!Number.isSafeInteger(idleMs)||idleMs<20)throw new Error('storage_transfer_idle_budget');
 const parent=transfers.getStore(),controller=new AbortController();
 const transfer:Transfer={controller,lastProgress:Date.now(),stage:'starting',bytes:0,started:Date.now()};
 const parentAbort=()=>controller.abort(parent!.controller.signal.reason);
 parent?.controller.signal.addEventListener('abort',parentAbort,{once:true});
 if(parent?.controller.signal.aborted)parentAbort();
 let lastReport=Date.now();
 const timer=setInterval(()=>{
  // Background copies hold only resumable intents. A foreground request
  // can interrupt the current network stream, not just the next item.
  if(admission&&!controller.signal.aborted){
    try{admission();}catch(e){controller.abort(e);}
  }
  const idle=Date.now()-transfer.lastProgress;
  if(Date.now()-lastReport>=30_000){lastReport=Date.now();process.stderr.write(JSON.stringify({event:'storage_transfer_progress',stage:transfer.stage,bytes:transfer.bytes,elapsedMs:Date.now()-transfer.started,idleMs:idle})+'\n');}
  if(idle>=idleMs&&!controller.signal.aborted){
   process.stderr.write(JSON.stringify({event:'storage_transfer_idle_timeout',stage:transfer.stage,idleMs:idle,elapsedMs:Date.now()-transfer.started,bytes:transfer.bytes})+'\n');
   controller.abort(new Error('storage_transfer_idle_timeout'));
  }
 },Math.min(1000,Math.max(10,Math.floor(idleMs/4))));
 try{return await transfers.run(transfer,()=>operation(controller.signal));}
 finally{clearInterval(timer);parent?.controller.signal.removeEventListener('abort',parentAbort);}
}
export async function abortableStorageWork<T>(work:Promise<T>,signal:AbortSignal):Promise<T>{
 let abort!:()=>void;
 const stopped=new Promise<never>((_resolve,reject)=>{abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();});
 try{return await Promise.race([work,stopped]);}finally{signal.removeEventListener('abort',abort);}
}
/** A Readable backed by an async iterator may never finish destroy(): its
 * pending next() need not honour return(). Close owned children/pipes first,
 * cancel transport through the scope, and bound joining that iterator. */
export async function stopStorageTransfer(children:ChildProcess[],streams:Array<Stream|null|undefined>,work:Promise<unknown>[]):Promise<void>{
 transfers.getStore()?.controller.abort(new Error('storage_transfer_cancelled'));
 for(const stream of streams){if(!stream)continue;stream.on('error',()=>undefined);(stream as Stream&{destroy?:()=>void}).destroy?.();}
 for(const child of children)if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');
 const force=setTimeout(()=>{for(const child of children)if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');},1000);
 let deadline:ReturnType<typeof setTimeout>|undefined;
 try{await Promise.race([Promise.allSettled(work),new Promise<void>(resolve=>{deadline=setTimeout(resolve,2500);})]);}
 finally{clearTimeout(force);if(deadline)clearTimeout(deadline);}
 for(const child of children)if(child.exitCode===null&&child.signalCode===null)throw new Error('storage_transfer_child_cleanup_incomplete');
}
