// Use the same local instance database as the target server. Policies apply
// only to new turns; expansion waits for the selected conversation to go idle.
import {DatabaseSync} from "node:sqlite";
import {expandStreamPage} from "./job-event-stream.js";

const [file,user,conversation,action] = process.argv.slice(2);
if (!file || !user || !conversation || !["status","off","shadow","delta","expand"].includes(action)) {
  throw new Error("usage: manage-event-stream DATABASE USER CONVERSATION status|off|shadow|delta|expand");
}
const db = new DatabaseSync(file,{readOnly:action==="status"});
try {
  db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=2000");
  const scope = db.prepare("SELECT 1 FROM conversations WHERE id=? AND user_id=?").get(conversation,user);
  if (!scope) throw new Error("conversation not found");
  // Take the write lock before checking the owner, terminal states and policy.
  // A concurrently admitted turn cannot start against the old policy between
  // those checks and a page expansion.
  if (action !== "status") db.exec("BEGIN IMMEDIATE");
  const stats = () => db.prepare(`SELECT COALESCE(sum(s.events),0) events,COALESCE(sum(s.deltas),0) deltas,
    COALESCE(sum(s.mismatches),0) mismatches FROM job_event_shadow_counts s JOIN jobs j ON j.id=s.job_id
    JOIN conversations c ON c.id=j.conversation_id WHERE c.id=? AND c.user_id=?`).get(conversation,user)!;
  const policy = () => db.prepare("SELECT mode FROM job_event_stream_policy WHERE user_id=? AND conversation_id=?").get(user,conversation)?.mode ?? "off";
  let expanded = 0;
  if (action !== "status") {
    if (!db.prepare("SELECT 1 FROM conversations WHERE id=? AND user_id=?").get(conversation,user)) throw new Error("conversation not found");
    if (action === "off") db.prepare("DELETE FROM job_event_stream_policy WHERE user_id=? AND conversation_id=?").run(user,conversation);
    else if (action === "expand") {
      if (policy() !== "off") throw new Error("disable this conversation first");
      if (db.prepare("SELECT 1 FROM jobs WHERE conversation_id=? AND status IN ('queued','running') LIMIT 1").get(conversation)) throw new Error("conversation has active jobs");
      const job = db.prepare(`SELECT j.id FROM jobs j WHERE j.conversation_id=? AND EXISTS
        (SELECT 1 FROM job_event_stream_bases b WHERE b.job_id=j.id) LIMIT 1`).get(conversation);
      if (job) expanded=expandStreamPage(db,String(job.id));
    } else {
      if (action === "delta") {
        const counts=stats();
        if (Number(counts.deltas) < 1 || Number(counts.mismatches) !== 0) throw new Error("matching shadow evidence required");
      }
      db.prepare(`INSERT INTO job_event_stream_policy(user_id,conversation_id,mode) VALUES(?,?,?)
        ON CONFLICT(user_id,conversation_id) DO UPDATE SET mode=excluded.mode`).run(user,conversation,action);
    }
    db.exec("COMMIT");
  }
  const remainingBases = db.prepare(`SELECT count(*) n FROM job_event_stream_bases b
    JOIN jobs j ON j.id=b.job_id WHERE j.conversation_id=?`).get(conversation)!.n;
  console.log(JSON.stringify({mode:policy(),...stats(),expanded,remainingBases}));
} finally { if (db.isTransaction) db.exec("ROLLBACK"); db.close(); }
