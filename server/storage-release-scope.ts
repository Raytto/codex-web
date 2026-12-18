import type {DatabaseSync} from 'node:sqlite';
import type {StorageItem} from './storage-catalog.js';

export const storageRestoreActive=(db:DatabaseSync)=>Boolean(db.prepare(
  "SELECT 1 FROM storage_restores WHERE state IN ('queued','restoring') AND updated_at>? LIMIT 1").get(Date.now()-150_000));

export const storageJobsActive=(db:DatabaseSync)=>Boolean(db.prepare("SELECT 1 FROM jobs WHERE status IN ('running','queued','delivering') LIMIT 1").get());

export function conversationIdle(db:DatabaseSync,user:string,id:unknown):boolean {
  return typeof id==='string' && Boolean(db.prepare(`SELECT 1 FROM conversations c WHERE c.id=? AND c.user_id=?
    AND c.deleted_at IS NULL AND c.deletion_state='active'
    AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.conversation_id=c.id AND j.status IN ('queued','running','delivering'))`).get(id,user));
}

// Never infer safety from a different job ID or account. Bind every known
// path and business link, including links shared by native family members.
export function releaseItemIdle(db:DatabaseSync,item:StorageItem):boolean {
  const {root}=JSON.parse(item.locator_json);
  const owners=new Set<unknown>();
  if(root.startsWith('conversation:'))owners.add(root.slice('conversation:'.length));
  if(root.startsWith('deliverable:'))owners.add(db.prepare('SELECT conversation_id FROM files WHERE id=?').get(root.slice('deliverable:'.length))?.conversation_id);
  // An item normally has very few links. The covering user/kind index
  // would scan an account for every candidate during a scoped sweep.
  const links=db.prepare(`SELECT kind,subject_id FROM storage_item_links INDEXED BY storage_links_item WHERE item_id=? AND user_id=?
    AND kind IN ('conversation','native-conversation','file','checkpoint','event-job','voice')`).all(item.id,item.user_id);
  for(const {kind,subject_id:id} of links){
    if(kind==='conversation'||kind==='native-conversation')owners.add(id);
    else if(kind==='file')owners.add(db.prepare('SELECT conversation_id FROM files WHERE id=?').get(id)?.conversation_id);
    else if(kind==='voice')owners.add(db.prepare('SELECT conversation_id FROM voice_transcriptions WHERE id=? AND user_id=?').get(id,item.user_id)?.conversation_id);
    else owners.add(db.prepare('SELECT conversation_id FROM jobs WHERE id=?').get(id)?.conversation_id);
  }
  return owners.size>0 && [...owners].every(cid=>conversationIdle(db,item.user_id,cid));
}

/** A resumable upload can remain open for days. Only accounts transferring
 * now or finalizing have foreground admission; ownership is checked again
 * per object even when the foreground signal is no longer active. */
export const storageUploadActive=(db:DatabaseSync)=>Boolean(db.prepare(
  'SELECT 1 FROM storage_upload_leases WHERE expires_at>? LIMIT 1').get(Date.now())||db.prepare(`SELECT 1 FROM resumable_uploads
  WHERE state IN ('uploading','finalizing') AND expires_at>? AND (state='finalizing' OR updated_at>?) LIMIT 1`)
  .get(new Date().toISOString(),new Date(Date.now()-150_000).toISOString()));

/** A result may be hashing and committing its received files after the
 * upload stream releases its lease. Waiting for a disconnected Worker has
 * no such I/O and still protects the entire linked conversation. */
export const storageDeliveryActive=(db:DatabaseSync)=>Boolean(db.prepare(
  "SELECT 1 FROM remote_result_deliveries WHERE payload IS NOT NULL AND state IN ('sending','verifying') LIMIT 1").get());

/** A pending remote transfer keeps its original conversation protected.
 * Active network writes have upload leases. A disconnected delivery does
 * not hold unrelated files or require a live executor between retries.
 * New local execution always wins. Remote computation by itself need not
 * monopolize the server disk. Unknown, offline or detached scopes fail closed.
 * releaseItemIdle is additionally required for every admitted object. */
export const storageLocalExecutionActive=(db:DatabaseSync)=>Boolean(db.prepare(`SELECT 1 FROM jobs j
  LEFT JOIN conversations c ON c.id=j.conversation_id
  LEFT JOIN projects p ON p.id=c.project_id AND p.user_id=c.user_id
  LEFT JOIN remote_workers w ON w.id=substr(p.executor_id,8) AND p.executor_id='remote:'||w.id
  WHERE j.status IN ('running','queued') AND (w.id IS NULL OR w.status!='online'
    OR c.deleted_at IS NOT NULL OR c.deletion_state!='active' OR p.archived_at IS NOT NULL) LIMIT 1`).get());
