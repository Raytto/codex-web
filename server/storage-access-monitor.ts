import { isSqliteBusy, reportBackgroundError, retrySqliteBusy, shortSqliteAttempt } from './sqlite-contention.js';
import fs from 'node:fs';
import path from 'node:path';
import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import readline from 'node:readline';
import {setTimeout as delay, setImmediate as yieldLoop} from 'node:timers/promises';
import {StorageCatalog,type StorageItem} from './storage-catalog.js';
import {storageRoot,type StorageRoots} from './storage-inventory.js';
import {safeStorageMember} from './storage-file-lifecycle.js';
import {STORAGE_DAY} from './storage-lifecycle-policy.js';
import {storageMetadataRows} from './storage-scan.js';

/** Observation loss is a separate, explicit safety deadline, never fake use.
 * A recovered monitor closes each gap once. Scans/retries cannot extend it. */
export function openStorageUsageGap(catalog:StorageCatalog,ids:string[],startedAt=catalog.now()):void{
 catalog.transaction(()=>{
 const prior=catalog.db.prepare("SELECT value_json FROM storage_scan_state WHERE name='access-gap'").get();
 const existing=prior?JSON.parse(String(prior.value_json)):{items:[],startedAt};
 const gap={...existing,items:[...new Set([...existing.items,...ids])]};
 // A newly observed loss/restart extends the real gap. Plain close retries
 // retain their fixed deadline, but a new loss must not reuse an old one.
 delete gap.closedAt;
 catalog.db.prepare("INSERT INTO storage_scan_state VALUES('access-gap',?,?) ON CONFLICT(name) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at").run(JSON.stringify(gap),catalog.now());
 catalog.issue('access-monitor','queue',null,'storage_usage_observation_gap');
 },'storage_usage_gap_open');
}
export function closeStorageUsageGap(catalog:StorageCatalog):void{
 if(!catalog.db.prepare("SELECT 1 FROM storage_scan_state WHERE name='access-gap'").get())return;
 // Bounded commits retain the gap gate until every affected object is safe.
 // A fixed closing time survives partial progress/restarts without reheating.
 for (;;) {
  const done=catalog.transaction(()=>{
   const raw=catalog.db.prepare("SELECT value_json FROM storage_scan_state WHERE name='access-gap'").get();if(!raw)return true;
   const gap=JSON.parse(String(raw.value_json));gap.closedAt??=catalog.now();
   const select=catalog.db.prepare('SELECT * FROM storage_items WHERE id=?');
   const update=catalog.db.prepare('UPDATE storage_items SET usage_not_before=MAX(usage_not_before,?) WHERE id=?');
   for(const id of (gap.items as string[]).slice(0,128)){
    const item=select.get(id) as StorageItem|undefined;if(!item)continue;
    const until=gap.closedAt+(catalog.local24h?1:item.retention_days)*STORAGE_DAY;
    update.run(until,id);
    catalog.audit(item.user_id,item.id,item.current_version,'usage_observation_gap',0,{from:gap.startedAt,to:gap.closedAt,safeAfter:until,originalLastUsedAt:item.last_used_at});
   }
   gap.items=gap.items.slice(128);
   if(gap.items.length){
    catalog.db.prepare("UPDATE storage_scan_state SET value_json=?,updated_at=? WHERE name='access-gap'").run(JSON.stringify(gap),catalog.now());return false;
   }
   catalog.db.prepare("DELETE FROM storage_scan_state WHERE name='access-gap'").run();
   catalog.db.prepare("UPDATE storage_issues SET resolved_at=? WHERE scope='access-monitor' AND source_key='queue'").run(catalog.now());return true;
  },'storage_usage_gap_page');
  if(done)return;
 }
}

type Usage={itemId:string;userId:string;at:number;evidence:'tool-read'|'write';processIdentity:string;jobId:string|null};
export function recordStorageUsage(catalog:StorageCatalog,value:Usage):void{
  if(!Number.isSafeInteger(value.at) || value.at>catalog.now()+5000 || !/^[a-f0-9-]{36}:\d+:\d+$/.test(value.processIdentity))throw new Error('storage_usage_identity');
  const lease=()=>catalog.db.prepare('SELECT id,released_at,expires_at FROM storage_leases WHERE user_id=? AND item_id=? AND process_identity=? ORDER BY acquired_at DESC LIMIT 1').get(value.userId,value.itemId,value.processIdentity);
  const needsLease=(existing:ReturnType<typeof lease>)=>!existing || (existing.released_at===null
    ? Number(existing.expires_at)<value.at+5*60_000 : value.at>Number(existing.released_at));
  // Refresh rereads durable markers every minute. A marker already applied to
  // its lease is a read-only no-op: even UPDATE ... MAX(same_value) reserves the
  // SQLite writer and can fsync under disk pressure thousands of times.
  if(value.at<=catalog.item(value.userId,value.itemId).last_used_at && !needsLease(lease()))return;
  catalog.transaction(()=>{
    // Revalidate after acquiring the writer; another connection may have
    // advanced usage or released the exact process lease since the fast path.
    const item=catalog.item(value.userId,value.itemId),existing=lease();
    if(value.at>item.last_used_at)catalog.touch(item.user_id,item.id,value.evidence,Math.min(value.at,catalog.now()));
    if(!needsLease(existing))return;
    if(existing && existing.released_at===null)catalog.db.prepare('UPDATE storage_leases SET expires_at=? WHERE id=? AND released_at IS NULL AND expires_at<?')
      .run(value.at+5*60_000,existing.id!,value.at+5*60_000);
    else catalog.acquireLease(item.user_id,item.id,{processIdentity:value.processIdentity,purpose:value.evidence,jobId:value.jobId??undefined,ttlMs:5*60_000});
  },'storage_usage_marker');
}
export function reconcileStorageUsageMarker(catalog:StorageCatalog,root:string,item:StorageItem):void{
  const file=path.join(root,`${item.id}.json`);let value:Usage;
  try{const st=fs.lstatSync(file);if(!st.isFile() || st.isSymbolicLink() || st.size>4096)throw new Error('storage_usage_marker_invalid');value=JSON.parse(fs.readFileSync(file,'utf8'));}
  catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return;throw e;}
  if(value.itemId!==item.id || value.userId!==item.user_id)throw new Error('storage_usage_marker_owner');
  recordStorageUsage(catalog,value);
}
export class StorageAccessMonitor{
  private child?:ChildProcessWithoutNullStreams;private timer?:ReturnType<typeof setInterval>;
  private stopping=false;private failed=false;private started=false;
  private pending:Promise<void>=Promise.resolve();private pendingBytes=0;private refreshing=false;
  constructor(readonly catalog:StorageCatalog,readonly roots:StorageRoots,readonly markerRoot:string,readonly helper:string,readonly onFailure?:()=>void){}
  start():void{
    if(this.started)throw new Error('storage_access_monitor_running');this.started=true;
    fs.mkdirSync(this.markerRoot,{recursive:true,mode:0o700});
    const startedAt=this.catalog.now();
    this.enqueue('start',()=>{
      const prior=this.catalog.db.prepare("SELECT value_json FROM storage_scan_state WHERE name='access-monitor'").get();
      if(prior)openStorageUsageGap(this.catalog,JSON.parse(String(prior.value_json)).items??[],startedAt);
      // Spawn only after the idempotent database setup succeeds. A later
      // refresh retry must never create another helper or reopen this gap.
      if(!this.stopping)this.attach();
    });
  }
  private attach():void{
    const child=spawn('python3',['-u',this.helper,this.markerRoot],{env:{...process.env,PPAGENT_STORAGE_MAINTENANCE:'1'},stdio:['pipe','pipe','pipe']});this.child=child;
    const lines=readline.createInterface({input:child.stdout});
    lines.on('line',line=>{try{
      const event=JSON.parse(line),receivedAt=this.catalog.now();
      this.enqueue(['used','ready','overflow'].includes(event.event)?event.event:'watch_error',()=>{
        if(event.event==='used')recordStorageUsage(this.catalog,event);
        else if(event.event==='ready'){
          if(this.stopping || child.exitCode!==null || child.signalCode!==null)return;
          closeStorageUsageGap(this.catalog);
          this.catalog.transaction(()=>{
            this.status({ready:true,watched:event.watched,items:event.items});
            this.catalog.resolveIssue('access-monitor','process');
          },'storage_monitor_ready');
        }else if(event.event==='overflow'){
          const previous=this.catalog.db.prepare("SELECT value_json FROM storage_scan_state WHERE name='access-monitor'").get();
          openStorageUsageGap(this.catalog,previous?JSON.parse(String(previous.value_json)).items??[]:[],receivedAt);this.status({ready:false});
        }else this.catalog.issue('access-monitor',event.itemId??'queue',null,'storage_access_watch_failed');
      },Buffer.byteLength(line));
    }catch(error){this.fail(error);}});
    child.stderr.resume(); // Child diagnostics must never dump process environment.
    child.on('exit',()=>{
      this.enqueue('exit',()=>this.catalog.transaction(()=>{this.status({ready:false});this.catalog.issue('access-monitor','process',null,'storage_access_monitor_stopped');},'storage_monitor_exit'));
      if(this.timer)clearInterval(this.timer);if(!this.stopping)this.onFailure?.();
    });
    child.on('error',error=>this.fail(error));child.stdin.on('error',error=>{if(!this.stopping)this.fail(error);});
    this.queueRefresh();this.timer=setInterval(()=>this.queueRefresh(),60_000);
  }
  /** Keep every usage event in order, including different readers of one item.
   * Markers are already fsynced by the helper. While SQLite is busy the helper
   * keeps observing/allowing reads; no synthetic observation gap is created.
   * Heartbeats cannot overtake usage or a real overflow reconciliation. */
  private enqueue(operation:string,run:()=>void|Promise<void>,bytes=1,steps=false):void{
    if(this.failed)return;
    if(this.pendingBytes+bytes>8*1024*1024){this.fail(new Error('storage_monitor_pending_budget'));return;}
    this.pendingBytes+=bytes;
    this.pending=this.pending.then(async()=>{
      if(this.failed)return;
      if(steps)await run();
      else await this.writeStep(operation,run as ()=>void);
    }).catch(error=>this.fail(error)).finally(()=>{this.pendingBytes-=bytes;});
  }
  private queueRefresh():void{
    if(this.stopping || this.failed || this.refreshing)return;
    this.refreshing=true;
    this.enqueue('refresh',async()=>{await this.refreshIncrementally();this.refreshing=false;},1,true);
  }
  /** A busy writer is backpressure, not loss of fanotify coverage. Keep the
   * ordered, bounded queue and the live helper; restarting cannot release
   * somebody else's writer. Budget expiry stays visible and ready/heartbeat
   * cannot overtake unapplied usage. Non-BUSY errors and capacity still fail
   * closed. Each retry is one resumable DB step, never a whole filesystem scan. */
  private async writeStep<T>(operation:string,run:()=>T):Promise<T>{
    const started=Date.now();let windows=0;
    for(;;){
      try{
        const result=await retrySqliteBusy(()=>shortSqliteAttempt(this.catalog.db,run),{label:`storage_monitor_${operation}`,maxMs:45_000,attempts:96});
        if(windows)console.warn(JSON.stringify({event:'storage_monitor_writer_recovered',operation,waitMs:Date.now()-started,windows,pendingBytes:this.pendingBytes}));
        return result;
      }catch(error){
        if(!isSqliteBusy(error)||this.stopping||this.failed)throw error;
        windows++;
        console.error(JSON.stringify({event:'storage_monitor_writer_blocked',operation,waitMs:Date.now()-started,windows,pendingBytes:this.pendingBytes,code:'SQLITE_BUSY'}));
        await delay(1000);
      }
    }
  }
  private fail(error:unknown):void{
    if(this.failed)return;this.failed=true;
    reportBackgroundError('storage_access_monitor',error);
    if(this.timer)clearInterval(this.timer);
    // Markers are durable before fanotify allows the read. Fail closed and
    // reopen the observation gap on restart, never discard a failed write.
    this.onFailure?.();
  }
  private status(value:Record<string,unknown>):void{
    const old=this.catalog.db.prepare("SELECT value_json FROM storage_scan_state WHERE name='access-monitor'").get();
    if(old)value={...JSON.parse(String(old.value_json)),...value};
    this.catalog.db.prepare(`INSERT INTO storage_scan_state(name,value_json,updated_at) VALUES('access-monitor',?,?)
      ON CONFLICT(name) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`).run(JSON.stringify(value),this.catalog.now());
  }
  refresh():void{
    const files:Array<{id:string;userId:string;path:string}>=[];
    for(const item of storageMetadataRows(this.catalog.db,"SELECT rowid AS _storage_rowid,* FROM storage_items WHERE kind NOT IN ('events') AND scope!='backup-material'") as unknown as IterableIterator<StorageItem>){
      files.push(...this.refreshItem(item));
    }
    this.sendWatch(files);
  }
  private refreshItem(item:StorageItem):Array<{id:string;userId:string;path:string}>{
    const files:Array<{id:string;userId:string;path:string}>=[];
      try{const locator=JSON.parse(item.locator_json);if(locator.root==='native-snapshots')return files;
        const file=safeStorageMember(storageRoot(this.catalog,this.roots,item.user_id,locator.root),locator.path);
        if(fs.existsSync(file) && fs.lstatSync(file).isFile())files.push({id:item.id,userId:item.user_id,path:file});
        // WAL writes are usage of the same native unit, never separate files
        // eligible for deletion. SHM is coordination state and stays with SQLite.
        if(locator.root.startsWith('agy:') && locator.path.endsWith('.db') && fs.existsSync(file+'-wal') && fs.lstatSync(file+'-wal').isFile())
          files.push({id:item.id,userId:item.user_id,path:file+'-wal'});
        reconcileStorageUsageMarker(this.catalog,this.markerRoot,item);
      }catch(e){if(isSqliteBusy(e))throw e;this.catalog.issue('access-monitor',item.id,item.user_id,e instanceof Error?e.message:'storage_watch_failed');}
    return files;
  }
  private sendWatch(files:Array<{id:string;userId:string;path:string}>):void{
    const jobs=Object.fromEntries(this.catalog.db.prepare('SELECT j.id,c.user_id FROM jobs j JOIN conversations c ON c.id=j.conversation_id').all().map(r=>[r.id,r.user_id]));
    this.child?.stdin.write(JSON.stringify({files,jobs})+'\n');
  }
  private async refreshIncrementally():Promise<void>{
    const files:Array<{id:string;userId:string;path:string}>=[];
    const end=Number(await this.writeStep('refresh_cursor',()=>this.catalog.db.prepare('SELECT COALESCE(MAX(rowid),0) n FROM storage_items').get()!.n));
    let after=0;
    while(after<end){
      const page=await this.writeStep('refresh_page',()=>this.catalog.db.prepare("SELECT rowid AS cursor,* FROM storage_items WHERE rowid>? AND rowid<=? AND kind!='events' AND scope!='backup-material' ORDER BY rowid LIMIT 128").all(after,end)) as unknown as Array<StorageItem&{cursor:number}>;
      if(!page.length)break;
      for(const item of page)files.push(...await this.writeStep('refresh_item',()=>this.refreshItem(item)));
      after=page.at(-1)!.cursor;
      // Drain helper notifications between pages, including separate readers
      // of the same item. Do not close a read iterator across SQLite writes.
      await yieldLoop();
    }
    await this.writeStep('refresh_watch',()=>this.sendWatch(files));
  }
  async stop():Promise<void>{this.stopping=true;if(this.timer)clearInterval(this.timer);const child=this.child;
    if(child && child.exitCode===null && child.signalCode===null)await new Promise<void>(resolve=>{child.once('close',()=>resolve());child.stdin.end();});
    // Exit adds its final status behind already received usage. Do not close
    // SQLite while a retry still owns it. Fatal/budget failure skips queued
    // writes and preserves fsynced markers for the genuine restart gap.
    await this.pending;
  }
}
