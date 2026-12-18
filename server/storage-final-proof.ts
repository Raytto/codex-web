import fs from 'node:fs';
import {fileFingerprint} from './storage-chunks.js';
import crypto from 'node:crypto';
import type {StorageCatalog,StorageVersion,StorageChunk} from './storage-catalog.js';
import type {StorageHost} from './storage-host.js';
import {verifyVersionPresent} from './storage-maintenance.js';
import type {FileManifest} from './storage-file-lifecycle.js';

function binding(catalog:StorageCatalog,v:StorageVersion):string {
  const item=catalog.item(v.user_id,v.item_id);
  return JSON.stringify({policy:catalog.immediate?'committed-v1':'cloud-readback-24h-v1',user:item.user_id,item:item.id,version:v.id,manifest:v.manifest_sha256,
    current:item.current_version,revision:item.revision,lastUsed:item.last_used_at,observation:item.usage_not_before,restored:v.restored_at,deadline:catalog.finalDeadline(item,v)});
}
function replicas(catalog:StorageCatalog,v:StorageVersion):Array<{id:string;path:string;fingerprint:string|null}> {
  return catalog.db.prepare('SELECT id,path,state FROM storage_replicas WHERE version_id=? AND user_id=? AND released_at IS NULL ORDER BY id').all(v.id,v.user_id).map(r=>({
    id:String(r.id),path:String(r.path),fingerprint:fs.existsSync(String(r.path))?fileFingerprint(fs.lstatSync(String(r.path))):null
  }));
}
function proofBinding(catalog:StorageCatalog,v:StorageVersion):string {
  return JSON.stringify({metadata:binding(catalog,v),replicas:replicas(catalog,v)});
}
export function assertFinalProof(catalog:StorageCatalog,userId:string,versionId:string):void {
  if(!catalog.local24h)return;
  const v=catalog.version(userId,versionId),item=catalog.item(userId,v.item_id),proof=catalog.db.prepare('SELECT * FROM storage_final_proofs WHERE version_id=? AND user_id=?').get(versionId,userId);
  if(catalog.finalDeadline(item,v)>catalog.now())throw new Error('storage_final_protection_pending');
  const captured=proof?JSON.parse(String(proof.binding)):null;
  if(!proof || captured?.metadata!==binding(catalog,v) || !Array.isArray(captured.replicas) || Number(proof.verified_at)<catalog.finalDeadline(item,v)
    || proof.manifest_sha256!==v.manifest_sha256 || replicas(catalog,v).some(r=>!captured.replicas.some((p:typeof r)=>p.id===r.id&&p.path===r.path&&p.fingerprint===r.fingerprint)))throw new Error('storage_final_readback_required');
}
export async function verifyFinalVersion(host:StorageHost,userId:string,versionId:string,beforeRelease:()=>void):Promise<void> {
  const {catalog}=host,v=catalog.version(userId,versionId),item=catalog.item(userId,v.item_id);
  if(catalog.finalDeadline(item,v)>catalog.now())throw new Error('storage_final_protection_pending');
  if(!v.manifest_json||crypto.createHash('sha256').update(v.manifest_json).digest('hex')!==v.manifest_sha256)throw new Error('storage_final_manifest_hash');
  const m=JSON.parse(v.manifest_json) as FileManifest;
  if(m.format!=='pp-storage-file-v1'||m.userId!==userId||m.itemId!==item.id||m.versionId!==versionId||m.sha256!==v.sha256
    ||m.bytes!==v.logical_bytes||JSON.stringify(m.locator)!==item.locator_json)throw new Error('storage_final_manifest_identity');
  const chunks=host.db.prepare(`SELECT c.* FROM storage_version_chunks vc JOIN storage_chunks c ON c.id=vc.chunk_id WHERE vc.version_id=? ORDER BY vc.ordinal`).all(versionId) as StorageChunk[];
  if(JSON.stringify(chunks.map(c=>c.id))!==JSON.stringify(m.chunks))throw new Error('storage_final_chunk_manifest_mismatch');
  let captured=proofBinding(catalog,v);
  try{
    beforeRelease();host.guardObject(item,host.source(item));captured=proofBinding(catalog,catalog.version(userId,versionId));await verifyVersionPresent(host,userId,versionId);
    try{assertFinalProof(catalog,userId,versionId);return;}catch(e){if((e as Error).message!=='storage_final_readback_required')throw e;}
    if(!catalog.immediate)await host.chunks.verifyFile(userId,chunks,{sha256:v.sha256,bytes:v.logical_bytes});
    beforeRelease();
    if(proofBinding(catalog,catalog.version(userId,versionId))!==captured)throw new Error('storage_final_usage_or_version_changed');
    catalog.transaction(()=>{
      if(proofBinding(catalog,catalog.version(userId,versionId))!==captured)throw new Error('storage_final_usage_or_version_changed');
      catalog.db.prepare(`INSERT INTO storage_final_proofs VALUES(?,?,?,?,?) ON CONFLICT(version_id) DO UPDATE SET
        user_id=excluded.user_id,binding=excluded.binding,verified_at=excluded.verified_at,manifest_sha256=excluded.manifest_sha256`)
        .run(versionId,userId,captured,catalog.now(),v.manifest_sha256!);
      catalog.audit(userId,item.id,versionId,catalog.immediate?'final_commit_confirmed':'final_cloud_readback_verified',0,{policy:catalog.immediate?'committed-v1':'cloud-readback-24h-v1',deadline:catalog.finalDeadline(item,v),logicalBytes:v.logical_bytes,chunks:chunks.length,temporaryFilesRemoved:true});
    });
  }catch(e){
    catalog.db.prepare('DELETE FROM storage_final_proofs WHERE version_id=?').run(versionId);
    throw e;
  }
}
