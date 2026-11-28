import type { DatabaseSync } from 'node:sqlite';
import { WorkflowStore } from './workflow-store.js';

export function migrateWorkflowContinuations(sql:DatabaseSync):void {
  sql.exec(`CREATE TABLE IF NOT EXISTS workflow_continuations(
    workflow_id TEXT PRIMARY KEY REFERENCES workflows(id) ON DELETE CASCADE,
    wake_id TEXT NOT NULL, event_url TEXT NOT NULL, event_token TEXT NOT NULL,
    owner_label TEXT NOT NULL, conversation_url TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, detail TEXT NOT NULL DEFAULT ''
  )`);
}
type Continuation = {workflow_id:string;wake_id:string;event_url:string;event_token:string;owner_label:string;conversation_url:string;state:string;attempts:number;next_attempt_at:number;updated_at:string;detail:string};
export class WorkflowContinuations {
  constructor(readonly sql:DatabaseSync) {}
  /** Root operator supplies an existing original-owner wait receipt; never creates a task. */
  bind(id:string, receipt:{wakePlanId:string;eventUrl:string;eventToken:string;sourceWorkflowId:string;sourceConversationId:string}, owner:string, conversationUrl:string):void {
    const w=new WorkflowStore(this.sql).get(id);
    if(!w?.source_key || !['queued','active','blocked'].includes(w.state))throw new Error('外部任务不存在或已结束');
    if(!/^[a-f0-9-]{32,36}$/.test(receipt.sourceWorkflowId) || !/^[a-f0-9-]{36}$/.test(receipt.sourceConversationId)
      || !(w.source_key===`source:${receipt.sourceWorkflowId}` || w.source_key.startsWith(`source:${receipt.sourceWorkflowId}/`)))throw new Error('接续必须属于原来源工作流；请使用新版原会话等待回执');
    const url=new URL(receipt.eventUrl), conversation=new URL(conversationUrl);
    if(url.protocol!=='https:' || url.username || url.password || url.search || url.hash
      || !/^[a-f0-9-]{36}$/.test(receipt.wakePlanId)
      || !url.pathname.endsWith(`/api/automation/wake-plans/${receipt.wakePlanId}/events`)
      || conversation.pathname.replace(/\/$/,'')!==url.pathname.slice(0,-`/api/automation/wake-plans/${receipt.wakePlanId}/events`.length)
      || conversation.origin!==url.origin || conversation.username || conversation.password || conversation.searchParams.get('conversation')!==receipt.sourceConversationId
      || !owner.trim() || owner.length>160 || !/^[A-Za-z0-9_-]{32,128}$/.test(receipt.eventToken))throw new Error('原会话接续凭据或地址无效');
    const old=this.sql.prepare('SELECT * FROM workflow_continuations WHERE workflow_id=?').get(id) as Continuation|undefined;
    if(old?.wake_id===receipt.wakePlanId) {
      if(old.event_url!==receipt.eventUrl || old.event_token!==receipt.eventToken || old.conversation_url!==conversationUrl)throw new Error('同一等待身份不可改写');
      return;
    }
    this.sql.prepare(`INSERT INTO workflow_continuations(workflow_id,wake_id,event_url,event_token,owner_label,conversation_url,updated_at)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(workflow_id) DO UPDATE SET wake_id=excluded.wake_id,event_url=excluded.event_url,event_token=excluded.event_token,
      owner_label=excluded.owner_label,conversation_url=excluded.conversation_url,state='pending',attempts=0,next_attempt_at=0,updated_at=excluded.updated_at,detail=''`)
      .run(id,receipt.wakePlanId,receipt.eventUrl,receipt.eventToken,owner,conversationUrl,new Date().toISOString());
  }
  info(id:string) {
    // Explicit projection: credentials must never reach HTTP status, UI or logs.
    return this.sql.prepare('SELECT owner_label,conversation_url,state,attempts,updated_at,detail FROM workflow_continuations WHERE workflow_id=?').get(id) as Pick<Continuation,'owner_label'|'conversation_url'|'state'|'attempts'|'updated_at'|'detail'>|undefined;
  }
  retry(id:string,userId:string):void {
    const w=new WorkflowStore(this.sql).get(id);
    if(!w || w.user_id!==userId || w.state!=='active')throw new Error('原所有者尚未获准或已结束');
    if(!this.sql.prepare("UPDATE workflow_continuations SET state='pending',next_attempt_at=0 WHERE workflow_id=? AND state='retry'").run(id).changes)throw new Error('没有可重试的通知；请在原会话检查等待计划');
  }
  async dispatch(send:typeof fetch=fetch):Promise<void> {
    const rows=this.sql.prepare(`SELECT c.* FROM workflow_continuations c JOIN workflows w ON w.id=c.workflow_id
      WHERE w.state='active' AND c.state IN ('pending','retry') AND c.next_attempt_at<=?
      AND (SELECT paused FROM workflow_settings WHERE id=1)=0
      AND NOT EXISTS(SELECT 1 FROM workflow_runs r WHERE r.workflow_id=w.id AND r.settled=0) LIMIT 10`).all(Date.now()) as Continuation[];
    await Promise.all(rows.map(async c=>{
      // Lease is for notification delivery only. It never releases business ownership.
      const claim=this.sql.prepare(`UPDATE workflow_continuations SET next_attempt_at=?,attempts=attempts+1
        WHERE workflow_id=? AND wake_id=? AND next_attempt_at=? AND state IN ('pending','retry')
        AND EXISTS(SELECT 1 FROM workflows w WHERE w.id=workflow_id AND w.state='active')
        AND (SELECT paused FROM workflow_settings WHERE id=1)=0
        AND NOT EXISTS(SELECT 1 FROM workflow_runs r WHERE r.workflow_id=workflow_continuations.workflow_id AND r.settled=0)`).run(Date.now()+30000,c.workflow_id,c.wake_id,c.next_attempt_at);
      if(!claim.changes)return;
      let state='retry',detail='原所有者通知暂未送达；系统将自动重试';
      try {
        const response=await send(c.event_url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),headers:{authorization:`Bearer ${c.event_token}`,'content-type':'application/json'},body:JSON.stringify({eventId:`workflow-admitted:${c.workflow_id}:${c.wake_id}`,kind:'success',summary:'外部维护已获准；在原任务核对准入后继续'})});
        if(response.ok) {
          const result=await response.json() as {status?:string;wakePlan?:{state?:string}};
          if(result.status==='triggered' || ((result.status==='duplicate'||result.status==='stale')&&result.wakePlan?.state==='triggered')) {state='delivered';detail='接续已送达原会话；由原任务继续执行与验收';}
          else {state='recovery';detail='原等待已失效或取消；请到原会话核验并绑定新的接续';}
        } else if(response.status===401 || response.status===404) {state='recovery';detail='原等待凭据已失效；请到原会话核验接续';}
      } catch { /* Keep secrets and transport URLs out of errors and logs. */ }
      this.sql.prepare(`UPDATE workflow_continuations SET state=?,detail=?,updated_at=?,next_attempt_at=? WHERE workflow_id=? AND wake_id=? AND state IN ('pending','retry')`)
        .run(state,detail,new Date().toISOString(),Date.now()+Math.min(300000,30000*2**Math.min(c.attempts,4)),c.workflow_id,c.wake_id);
    }));
  }
}
