import type {StorageCatalog} from './storage-catalog.js';
import {STORAGE_DAY} from './storage-lifecycle-policy.js';

export const LOCAL_POLICY='cloud-readback-24h-v1';
/** Explicit operator activation, not a schema migration or a default for another instance. */
export function activateStorage24h(catalog:StorageCatalog,instanceId:string,authorization:string):void {
  if(!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(instanceId)||!authorization.trim()||authorization.length>512)throw new Error('storage_policy_activation_identity');
  catalog.transaction(()=>{
    const old=catalog.db.prepare("SELECT value_json FROM storage_scan_state WHERE name='local-protection-policy'").get();
    if(old){const value=JSON.parse(String(old.value_json));if(value.version!==LOCAL_POLICY||value.instanceId!==instanceId)throw new Error('storage_policy_activation_conflict');return;}
    const value={version:LOCAL_POLICY,instanceId,authorization,activatedAt:catalog.now(),observationMs:STORAGE_DAY,localHoldMs:STORAGE_DAY,rewarmMs:STORAGE_DAY,firstColdDays:[15,30,60],baselineAuditId:Number(catalog.db.prepare('SELECT COALESCE(MAX(id),0) id FROM storage_audit').get()!.id)};
    catalog.db.prepare("INSERT INTO storage_scan_state VALUES('local-protection-policy',?,?)").run(JSON.stringify(value),catalog.now());
    catalog.audit('__shared__',null,null,'local_protection_policy_activated',0,value);
  });
}

export function activateImmediate(catalog:StorageCatalog,instanceId:string,authorization:string):void {
  if(!authorization.trim() || authorization.length>512)throw new Error('storage_policy_activation_identity');
  catalog.transaction(()=>{
    const row=catalog.db.prepare("SELECT value_json FROM storage_scan_state WHERE name='local-protection-policy'").get();
    const policy=row && JSON.parse(String(row.value_json));
    if(!policy || policy.version!==LOCAL_POLICY || policy.instanceId!==instanceId || !instanceId)throw new Error('storage_policy_activation_conflict');
    if(policy.release==='committed-v1')return;
    if(policy.release)throw new Error('storage_policy_activation_conflict');
    const value={...policy,release:'committed-v1',releaseAuthorization:authorization,releaseActivatedAt:catalog.now(),localHoldMs:0,rewarmMs:0};
    catalog.db.prepare("UPDATE storage_scan_state SET value_json=?,updated_at=? WHERE name='local-protection-policy'").run(JSON.stringify(value),catalog.now());
    catalog.db.prepare("UPDATE storage_final_queue SET next_attempt_at=0 WHERE state='pending'").run();
    catalog.db.prepare("UPDATE storage_final_queue SET state='superseded' WHERE kind LIKE 'rewarm-%' AND state='pending'").run();
    catalog.audit('__shared__',null,null,'immediate_release_activated',0,value);
  });
}

/** Old independent observers may continue to record the previous safeAfter.
 * Translate ONLY a proven gap deadline; unknown/manual protections stay put.
 * Keep both the original audit and a policy-specific migration audit. */
export function migrateObservationWindows(catalog:StorageCatalog,limit=128):{scanned:number;changed:number;pending:boolean} {
  if(!catalog.local24h)return {scanned:0,changed:0,pending:false};
  if(!Number.isSafeInteger(limit)||limit<1||limit>1024)throw new Error('storage_policy_migration_budget');
  const activation=JSON.parse(String(catalog.db.prepare("SELECT value_json FROM storage_scan_state WHERE name='local-protection-policy'").get()!.value_json));
  const saved=catalog.db.prepare("SELECT value_json FROM storage_scan_state WHERE name='local-protection-migration'").get();
  const progress=saved?JSON.parse(String(saved.value_json)):{auditId:activation.baselineAuditId,itemCursor:0,backfillComplete:false};
  let scanned=0,changed=0;
  const apply=(row:{id:unknown;user_id:unknown;item_id:unknown;details_json:unknown})=>{
    const details=JSON.parse(String(row.details_json)),item=catalog.db.prepare('SELECT * FROM storage_items WHERE id=? AND user_id=?').get(String(row.item_id),String(row.user_id));
    const closed=Number(details.to),oldSafe=Number(details.safeAfter);
    if(!item||!Number.isSafeInteger(closed)||closed<=0||closed>catalog.now()||!Number.isSafeInteger(oldSafe)||oldSafe<closed+STORAGE_DAY)return;
    const prior=catalog.db.prepare('SELECT * FROM storage_observation_windows WHERE item_id=?').get(item.id!);
    const until=Math.max(closed,Number(prior?.closed_at??0))+STORAGE_DAY;
    const legacy=Math.max(oldSafe,Number(prior?.legacy_deadline??0));
    const proven=[legacy,oldSafe,Number(prior?.applied_deadline??-1)].includes(Number(item.usage_not_before));
    if(proven && Number(item.usage_not_before)!==until){
      catalog.db.prepare('UPDATE storage_items SET usage_not_before=? WHERE id=? AND usage_not_before=?').run(until,item.id!,item.usage_not_before!);
      catalog.audit(String(item.user_id),String(item.id),null,'observation_policy_migrated',0,{policy:LOCAL_POLICY,sourceAudit:row.id,fromDeadline:item.usage_not_before,toDeadline:until,closedAt:until-STORAGE_DAY,lastUsedUnchanged:item.last_used_at});changed++;
    }
    catalog.db.prepare(`INSERT INTO storage_observation_windows VALUES(?,?,?,?,?) ON CONFLICT(item_id) DO UPDATE SET
      closed_at=excluded.closed_at,legacy_deadline=excluded.legacy_deadline,applied_deadline=excluded.applied_deadline,audit_id=excluded.audit_id`)
      .run(item.id!,until-STORAGE_DAY,legacy,proven?until:-1,Number(row.id));
  };
  if(!progress.backfillComplete){
    const items=catalog.db.prepare('SELECT rowid cursor,id,user_id FROM storage_items WHERE rowid>? ORDER BY rowid LIMIT ?').all(progress.itemCursor,limit);
    // Collapse only existing gap evidence per item through an indexed read.
    // Hundreds of thousands of old audit rows do not become individual writes.
    for(let offset=0;offset<items.length;offset+=128)catalog.transaction(()=>{
      for(const item of items.slice(offset,offset+128)){
        let closed=0,oldSafe=0,id=0;
        for(const audit of catalog.db.prepare("SELECT id,details_json FROM storage_audit WHERE action='usage_observation_gap' AND item_id=? AND id<=? ORDER BY id").all(item.id!,activation.baselineAuditId)){
          try{const d=JSON.parse(String(audit.details_json)),to=Number(d.to),safe=Number(d.safeAfter);
            if(!Number.isSafeInteger(to)||to<=0||to>catalog.now()||!Number.isSafeInteger(safe)||safe<to+STORAGE_DAY)continue;
            closed=Math.max(closed,to);oldSafe=Math.max(oldSafe,safe);id=Number(audit.id);
          }catch{catalog.issue('policy-migration',String(item.id),String(item.user_id),'storage_gap_audit_invalid');}
        }
        if(id)apply({id,user_id:item.user_id,item_id:item.id,details_json:JSON.stringify({to:closed,safeAfter:oldSafe})});
        progress.itemCursor=Number(item.cursor);scanned++;
      }
      catalog.db.prepare("INSERT INTO storage_scan_state VALUES('local-protection-migration',?,?) ON CONFLICT(name) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at")
        .run(JSON.stringify(progress),catalog.now());
    },'storage_observation_policy_page');
    progress.backfillComplete=items.length<limit;
  }
  let auditFull=false;
  if(progress.backfillComplete && scanned<limit){
    const rows=catalog.db.prepare("SELECT id,user_id,item_id,details_json FROM storage_audit WHERE action='usage_observation_gap' AND id>? ORDER BY id LIMIT ?").all(progress.auditId,limit-scanned);
    auditFull=rows.length===limit-scanned;
    for(let offset=0;offset<rows.length;offset+=128)catalog.transaction(()=>{
      for(const row of rows.slice(offset,offset+128)){
        try{apply({id:row.id,user_id:row.user_id,item_id:row.item_id,details_json:row.details_json});}catch(e){if(!(e instanceof SyntaxError))throw e;catalog.issue('policy-migration',String(row.item_id),String(row.user_id),'storage_gap_audit_invalid');}
        progress.auditId=Number(row.id);scanned++;
      }
    },'storage_observation_policy_new_gaps');
  }
  if(saved?.value_json!==JSON.stringify(progress))catalog.db.prepare("INSERT INTO storage_scan_state VALUES('local-protection-migration',?,?) ON CONFLICT(name) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at")
    .run(JSON.stringify(progress),catalog.now());
  return {scanned,changed,pending:!progress.backfillComplete||auditFull};
}
