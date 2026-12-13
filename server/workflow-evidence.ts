import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { validateCompletionEvidence } from "./workflow-store.js";
/** Host-only, configured allowlist. Never accepts arbitrary paths from the model. */
export function verifyWorkflowEvidence(raw: unknown, roots: Record<string,string> = JSON.parse(process.env.WORKFLOW_RELEASE_ROOTS_FILE ? fs.readFileSync(process.env.WORKFLOW_RELEASE_ROOTS_FILE,"utf8") : process.env.WORKFLOW_RELEASE_ROOTS || "{}")): void {
  const request=raw as { kind?:string; releases?:Array<{instance:string;requestId:number;sha:string}> } | null;
  if (request?.kind==="validation_wait") {
    if (!Array.isArray(request.releases) || !request.releases.length) throw new Error("缺少发布身份");
    for (const release of request.releases) {
      const root=roots[release.instance];
      if (!root || !Number.isSafeInteger(release.requestId) || release.requestId<1) throw new Error("发布身份无效");
      const file=path.join(root,`${release.requestId}.json`);
      if (!fs.lstatSync(file).isFile()) throw new Error("发布回执不可用");
      const receipt=JSON.parse(fs.readFileSync(file,"utf8"));
      if (!/^[a-f0-9]{40}$/.test(release.sha) || receipt.request!==release.requestId || receipt.target_sha!==release.sha || !["pending_acceptance","cleaned"].includes(receipt.phase))
        throw new Error("发布尚未安全退出");
      if (receipt.phase==="pending_acceptance") {
        if (path.basename(root)!=="artifacts") throw new Error("等待受管发布退出回执");
        const db = new DatabaseSync(path.join(root,"..","state.sqlite"), {readOnly:true});
        try {
          const result = db.prepare("SELECT status,target_sha,finished_at FROM deployment_requests WHERE id=?").get(release.requestId);
          if (result?.status!=="deployed" || result.target_sha!==release.sha || !result.finished_at)
            throw new Error("部署控制器尚未确认发布退出");
        } finally { db.close(); }
      }
    }
    return;
  }
  const e=validateCompletionEvidence(raw);
  if(e.kind!=='deployment')return;
  for(const value of e.releases as unknown[]){
    const r=value as {instance?:string;requestId?:number;sha?:string};
    const root=roots[r.instance??''];
    if(!root || !Number.isSafeInteger(r.requestId) || Number(r.requestId)<1 || !/^[a-f0-9]{40}$/.test(r.sha??''))throw new Error('发布身份无效或实例未配置验收回执目录');
    const file=path.join(root,`${r.requestId}.json`);
    if(fs.lstatSync(file).isSymbolicLink())throw new Error('发布回执不能是符号链接');
    const receipt=JSON.parse(fs.readFileSync(file,'utf8')) as Record<string,unknown>;
    if(receipt.request!==r.requestId || receipt.target_sha!==r.sha || receipt.phase!=='cleaned' || !['accepted','repaired'].includes(String(receipt.outcome)))throw new Error('对应发布尚未完成验收及 cleaned 收尾');
    let accepted=receipt;
    const visited=new Set<unknown>();
    while(accepted.outcome==='repaired') {
      if(!Number.isSafeInteger(accepted.repaired_by) || visited.has(accepted.repaired_by) || visited.size>=20)throw new Error('补修回执缺少精确后继或形成循环');
      visited.add(accepted.repaired_by);
      accepted=JSON.parse(fs.readFileSync(path.join(root,`${accepted.repaired_by}.json`),'utf8')) as Record<string,unknown>;
      if(accepted.phase!=='cleaned')throw new Error('补修链尚未完成验收收尾');
    }
    if(accepted.outcome!=='accepted')throw new Error('补修终点未通过验收');
    const checks=accepted.evidence as Record<string,unknown>|undefined;
    if(!checks || checks.baseline_ok!==true || checks.functional_ok!==true || checks.session_revoked!==true || checks.cookie_rejected!==true)throw new Error('发布回执缺少真实验收及短期会话撤销证据');
  }
}
