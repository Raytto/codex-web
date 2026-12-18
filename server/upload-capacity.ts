import crypto from 'node:crypto';
import fs from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import type { AppConfig } from './config.js';

type Root = 'tenant' | 'data';
type Kind = 'multipart' | 'tus' | 'copy' | 'worker';
type RootConfig = Pick<AppConfig, 'dataRoot' | 'tenantRoot' | 'minimumFreeDiskBytes' | 'storageLifecycleEnabled'>;
export type UploadLease = { beforeWrite: (bytes:number)=>void; finish:()=>void };
const large = 8 * 1024 ** 2;
const lifetime = 120_000;

export function migrateUploadCapacity(db:DatabaseSync):void {
  db.exec(`CREATE TABLE storage_upload_leases (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, destination TEXT NOT NULL,
    remaining INTEGER NOT NULL CHECK(remaining>=0), large INTEGER NOT NULL, expires_at INTEGER NOT NULL
  );
  CREATE INDEX storage_upload_leases_expiry ON storage_upload_leases(expires_at);
  CREATE INDEX storage_upload_pending ON resumable_uploads(state,size,offset) WHERE state IN ('uploading','finalizing');`);
}

export class UploadCapacityError extends Error {
  constructor(readonly code:'DISK_WATERMARK'|'DISK_CAPACITY_UNAVAILABLE'|'DISK_FULL') {
    super(code==='DISK_CAPACITY_UNAVAILABLE'?'暂时无法检查服务器磁盘容量，请稍后重试。':
      code==='DISK_FULL'?'服务器磁盘空间不足，无法继续写入附件。':'可用磁盘空间扣除并发上传预留后不足以保留安全余量，请稍后重试。');
  }
  get status():number {return this.code==='DISK_CAPACITY_UNAVAILABLE'?503:507;}
}

export function uploadCapacityProblem(error:unknown):UploadCapacityError|undefined {
  if(error instanceof UploadCapacityError)return error;
  if(['ENOSPC','EDQUOT'].includes((error as NodeJS.ErrnoException)?.code??''))return new UploadCapacityError('DISK_FULL');
}

/** All receivers on an instance share one ledger. Tus owns a durable
 * reservation from creation until registration/cancellation. Other receivers
 * leave a conservative expiring ceiling for another process. Locally, live
 * descriptor progress removes bytes already reflected in statfs immediately. */
export class UploadCapacity {
  private readonly live=new Map<string,{remaining:()=>number;tus?:string;written:()=>number}>();
  constructor(readonly db:DatabaseSync,readonly config:RootConfig){}

  /** Called inside the SQLite writer transaction for every new admission.
   * An existing upload finishing in place passes zero new bytes. */
  check(extra=0,protectLarge=false):void {
    if(!Number.isSafeInteger(extra)||extra<0)throw new UploadCapacityError('DISK_CAPACITY_UNAVAILABLE');
    const bytes={data:0,tenant:extra};
    let guarded=protectLarge || extra>large;
    const now=Date.now();
    const pending=this.db.prepare(`SELECT COALESCE(SUM(MAX(size-offset,0)),0) bytes,MAX(size) biggest
      FROM resumable_uploads WHERE state IN ('uploading','finalizing')`).get()!;
    bytes.tenant+=Number(pending.bytes);
    guarded ||= Number(pending.biggest)>large;
    for(const row of this.db.prepare('SELECT * FROM storage_upload_leases WHERE expires_at>?').all(now)){
      const active=this.live.get(String(row.id));
      const root=row.destination==='data'?'data':'tenant';
      bytes[root]+=active?.remaining()??Number(row.remaining);
      guarded ||= Boolean(row.large);
      if(active?.tus){
        const upload=this.db.prepare("SELECT offset,size FROM resumable_uploads WHERE id=? AND state='uploading'").get(active.tus);
        if(upload)bytes.tenant-=Math.max(0,Math.min(active.written(),Number(upload.size))-Number(upload.offset));
      }
    }
    const {tenantRoot,dataRoot,minimumFreeDiskBytes,storageLifecycleEnabled}=this.config;
    try{
      const volumes=new Map<number,{root:string;unwritten:number}>();
      for(const [root,unwritten] of [[tenantRoot,bytes.tenant],[dataRoot,bytes.data]] as const){
        const dev=fs.statSync(root).dev;
        const volume=volumes.get(dev)??{root,unwritten:0};
        volume.unwritten+=unwritten;volumes.set(dev,volume);
      }
      for(const {root,unwritten} of volumes.values()){
        const stat=fs.statfsSync(root);
        const available=Number(stat.bavail)*Number(stat.bsize),total=Number(stat.blocks)*Number(stat.bsize);
        if(!Number.isSafeInteger(available)||!Number.isSafeInteger(total)||total<=0||available<0||available>total
          ||!Number.isSafeInteger(unwritten)||unwritten<0)throw new UploadCapacityError('DISK_CAPACITY_UNAVAILABLE');
        const floor=Math.max(minimumFreeDiskBytes,storageLifecycleEnabled&&guarded?Math.ceil(total/10):0);
        if(available-unwritten<floor)throw new UploadCapacityError('DISK_WATERMARK');
      }
    }catch(e){
      if(e instanceof UploadCapacityError)throw e;
      throw new UploadCapacityError('DISK_CAPACITY_UNAVAILABLE');
    }
  }

  begin(kind:Kind,size:number,written:()=>number,tus?:string):UploadLease {
    if(!Number.isSafeInteger(size)||size<0)throw new UploadCapacityError('DISK_CAPACITY_UNAVAILABLE');
    const db=this.db,id=crypto.randomUUID(),root=kind==='worker'?'data':'tenant';
    let ceiling=tus?0:size,started=0,done=false,renewed=Date.now(),received=0;
    const remaining=()=>tus?0:Math.max(0,ceiling-written());
    const store=(verify:boolean)=>{
      db.exec('BEGIN IMMEDIATE');
      try{
        const now=Date.now();
        db.prepare('DELETE FROM storage_upload_leases WHERE expires_at<=?').run(now);
        db.prepare(`INSERT INTO storage_upload_leases VALUES(?,?,?,?,?,?) ON CONFLICT(id)
          DO UPDATE SET remaining=excluded.remaining,large=excluded.large,expires_at=excluded.expires_at`)
          .run(id,kind,root,remaining(),Math.max(size,ceiling)>large?1:0,now+lifetime);
        if(verify)this.check();
        db.exec('COMMIT');renewed=now;
      }catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e;}
    };
    this.live.set(id,{remaining,tus,written});
    try{store(true);}catch(e){this.live.delete(id);throw e;}
    const heartbeat=setInterval(()=>{try{store(false);}catch{/* Retry on next write or heartbeat. */}},30_000);
    heartbeat.unref();
    return {
      beforeWrite:(count:number)=>{
        if(done || !Number.isSafeInteger(count)||count<0)throw new UploadCapacityError('DISK_CAPACITY_UNAVAILABLE');
        received+=count;
        const now=Date.now();
        if(!tus && received>ceiling){
          // Chunked multipart bodies have no Content-Length. Claim each
          // additional window before any of it is passed to the filesystem.
          ceiling=received+1024**2;
          try{store(true);}catch(e){
            if(!(e instanceof UploadCapacityError)||e.code!=='DISK_WATERMARK')throw e;
            ceiling=received;store(true);
          }
          started=received;
        }else if(now-renewed>=60_000){store(true);started=received;}
        else if(received-started>=4*1024**2){this.check();started=received;}
      },
      finish:()=>{
        if(done)return;
        done=true;clearInterval(heartbeat);this.live.delete(id);
        // Completion may race an unrelated writer. A failed cleanup must
        // not convert an already committed upload into an HTTP failure.
        try{db.prepare('DELETE FROM storage_upload_leases WHERE id=?').run(id);}
        catch{console.warn(JSON.stringify({event:'upload_lease_cleanup_deferred',kind}));}
      },
    };
  }
}
