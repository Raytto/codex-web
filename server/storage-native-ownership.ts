import type {DatabaseSync} from 'node:sqlite';
import {conversationThreadReferences,parentFrom,type LineageInventory} from './conversation-lineage.js';
import path from 'node:path';
import type {StorageCatalog} from './storage-catalog.js';

/** Register real rollout paths before they become eligible for a unit. Without
 * this inventory, old unregistered files cannot acquire an access watch and
 * remain invisible to coverage reports. Unknown access begins at enrollment;
 * scanning never backdates or renews an existing item's usage timestamp. */
export function enrollNativeRollouts(catalog:StorageCatalog,userId:string,inventory:LineageInventory,ownership:ReturnType<typeof nativeOwnership>):number{
 let enrolled=0;
 for(const rollout of inventory.rollouts){
  const owners=ownership.references.get(rollout.id)??new Set<string>();
  const recoveryDependency=owners.size!==1 || [...owners].some(cid=>Boolean(catalog.db.prepare(`SELECT 1 FROM job_recovery_checkpoints cp
    JOIN jobs j ON j.id=cp.job_id WHERE j.conversation_id=? LIMIT 1`).get(cid)));
  const item=catalog.enroll({userId,scope:'native-rollout',sourceKey:rollout.relativePath,kind:'native-history',
    locator:{root:'native',path:rollout.relativePath},name:path.basename(rollout.relativePath),recoveryDependency});
  for(const cid of owners)if(!catalog.db.prepare("SELECT 1 FROM storage_item_links WHERE user_id=? AND item_id=? AND kind='native-conversation' AND subject_id=?")
    .get(userId,item.id,cid))catalog.link(userId,item.id,'native-conversation',cid);
  enrolled++;
 }
 return enrolled;
}

/** A parent/child component belongs to one conversation only when all known
 * business references agree. This repairs missing parent/child mappings without
 * creating conversations or changing the original native thread identifiers. */
export function nativeOwnership(db:DatabaseSync,userId:string,executor:string,inventory:LineageInventory){
 const references=conversationThreadReferences(db,userId,executor),edges=new Map<string,Set<string>>(),parents=new Map<string,Set<string>>();
 const node=(id:string)=>{if(!edges.has(id))edges.set(id,new Set());};
 const edge=(child:string,parent:string|null)=>{node(child);if(!parent)return;node(parent);edges.get(child)!.add(parent);edges.get(parent)!.add(child);
  if(!parents.has(child))parents.set(child,new Set());parents.get(child)!.add(parent);};
 for(const row of inventory.rows)edge(String(row.id),parentFrom(row.source));
 for(const file of inventory.rollouts)edge(file.id,file.parentId);
 for(const row of inventory.edges)edge(String(row.child_thread_id),String(row.parent_thread_id));
 const visited=new Set<string>(),orphanRoots:string[]=[],conflicts:string[]=[];
 for(const id of [...edges.keys()].sort()){
  if(visited.has(id))continue;
  const component:string[]=[],queue=[id],owners=new Set<string>();
  while(queue.length){const next=queue.pop()!;if(visited.has(next))continue;visited.add(next);component.push(next);
   for(const owner of references.get(next)??[])owners.add(owner);queue.push(...edges.get(next)??[]);}
  if(owners.size===1){const owner=[...owners][0];for(const member of component)references.set(member,new Set([owner]));}
  else if(owners.size===0){const roots=component.filter(member=>!(parents.get(member)?.size));orphanRoots.push(...(roots.length?roots:[component.sort()[0]]));}
  else conflicts.push(...component);
 }
 return {references,orphanRoots,conflicts};
}
