import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AppDatabase, LEGACY_USER_ID } from "../server/db.js";
import { expandStreamPage, publicStreamEvent, releaseEventBases, streamTrialForTurn, type StreamTrial } from "../server/job-event-stream.js";

test("checkpoints and deltas are transparent across every reconnect cursor, rollback and archived prefix", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"stream-checkpoint-"));
  let db = new AppDatabase(root, undefined, false);
  t.after(() => { db.close(); fs.rmSync(root,{recursive:true,force:true}); });
  db.createConversation("c","synthetic"); db.createJob("j","c");
  assert.equal(streamTrialForTurn(db.sqlite,LEGACY_USER_ID,"c"),undefined);
  db.sqlite.prepare("INSERT INTO job_event_stream_policy VALUES(?,?,'delta')").run(LEGACY_USER_ID,"c");
  assert.equal(streamTrialForTurn(db.sqlite,"foreign","c"),undefined);
  const trial = streamTrialForTurn(db.sqlite,LEGACY_USER_ID,"c")!;
  const expected: string[] = [];
  const emit = (kind:string,detail:string,item?:string) => {
    const payload={kind,label:"测试",detail};
    const seq=db.appendEvent("j","progress",payload,trial,item);
    expected.push(JSON.stringify(payload));
    assert.equal(seq,expected.length);
  };
  const text="同一段文本🙂\\\"\u0000".repeat(30);
  for(let i=0;i<85;i++) emit("assistant_stream",text+"🙂".repeat(i),i<68?"a":"b");
  emit("tool","error");
  emit("assistant_stream","rewritten","b");emit("assistant_stream",text,"b");
  assert.ok(Number(db.sqlite.prepare("SELECT count(*) n FROM job_events WHERE stream_base_id IS NOT NULL").get()!.n)>60);
  assert.equal(db.sqlite.prepare("SELECT stream_base_id FROM job_events WHERE seq=69").get()!.stream_base_id,null);
  db.sqlite.exec("BEGIN");
  db.appendEvent("j","progress",{kind:"assistant_stream",detail:text+"rollback"},trial,"b");
  db.sqlite.exec("ROLLBACK");
  emit("assistant_stream",text+"committed","b");
  // SQLite checks referencing events before deleting each dictionary row.
  // Full-table scans here can hold the production writer for seconds per base.
  const cleanupPlan = db.sqlite.prepare("EXPLAIN QUERY PLAN DELETE FROM job_event_stream_bases WHERE id=?").all(1);
  assert.ok(cleanupPlan.some(row => String(row.detail).includes("job_events_stream_base")));
  assert.ok(!cleanupPlan.some(row => /SCAN job_events\b/.test(String(row.detail))));
  const full=db.listEvents("j");assert.deepEqual(full.map(row=>row.payload),expected);
  db.close();db=new AppDatabase(root,undefined,false);
  for(let cursor=0;cursor<=full.length;cursor++) assert.deepEqual(db.listEvents("j",cursor),full.slice(cursor));
  assert.deepEqual(db.listRecentEvents("j",8),full.slice(-8));
  assert.deepEqual(db.listRecentEventsWithRetainedUpdates("j",8,2).map(e=>JSON.parse(e.payload).kind),["tool"]);
  db.sqlite.prepare("DELETE FROM job_events WHERE job_id=? AND seq<=?").run("j",10);
  releaseEventBases(db.sqlite,"j");
  assert.deepEqual(db.listEvents("j"),full.slice(10));
  let restored = 0;
  for (let n; (n = expandStreamPage(db.sqlite, "j", 7)) > 0;) restored += n;
  assert.ok(restored > 50);
  assert.deepEqual(db.sqlite.prepare("SELECT payload FROM job_events WHERE job_id=? ORDER BY seq").all("j").map(e => e.payload), expected.slice(10));
  assert.equal(db.sqlite.prepare("SELECT count(*) n FROM job_event_stream_bases").get()!.n,0);
  db.sqlite.prepare("DELETE FROM job_events WHERE job_id=?").run("j");
  releaseEventBases(db.sqlite,"j");
  assert.equal(db.sqlite.prepare("SELECT count(*) n FROM job_event_stream_bases").get()!.n,0);
  assert.equal(db.appendEvent("j","done",{}),full.length+1);
});

test("shadow verifies the SQLite decoder and stores ordinary full events", t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"stream-shadow-")),db=new AppDatabase(root,undefined,false);
  t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true});});
  db.createConversation("c","shadow");db.createJob("j","c");
  const trial:StreamTrial={mode:"shadow"};
  for(let i=0;i<35;i++) {
    const {payload,item}=publicStreamEvent({_ppStreamItem:"item",kind:"assistant_stream",detail:"🌱".repeat(120+i)});
    db.appendEvent("j","progress",payload,trial,item);
    assert.equal(db.listRecentEvents("j",1)[0].payload,JSON.stringify(payload));
  }
  const counts=db.sqlite.prepare("SELECT * FROM job_event_shadow_counts WHERE job_id='j'").get()!;
  assert.equal(counts.events,35);assert.equal(counts.deltas,33);
  assert.equal(db.sqlite.prepare("SELECT count(*) n FROM job_events WHERE stream_base_id IS NOT NULL").get()!.n,0);
});

test("abrupt writer exit retains exactly the committed prefix and resumes sequence allocation", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "stream-crash-"));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const moduleURL = new URL("../server/db.ts", import.meta.url).href;
  const child = spawnSync(process.execPath, ["--import","tsx","--input-type=module","-e", `
    import { AppDatabase } from ${JSON.stringify(moduleURL)};
    const db = new AppDatabase(process.argv[1],undefined,false);
    db.createConversation("c","crash"); db.createJob("j","c");
    const trial = {mode:"delta"};
    for (let i=0; i<16; i++) {
      if (i===11) db.sqlite.exec("BEGIN IMMEDIATE");
      db.appendEvent("j","progress",{kind:"assistant_stream",detail:"x".repeat(200+i)},trial,"item");
    }
    process.kill(process.pid,"SIGKILL");
  `,root], {timeout:30_000});
  assert.equal(child.signal,"SIGKILL",child.stderr.toString());
  const db = new AppDatabase(root,undefined,false);
  try {
    assert.equal(db.sqlite.prepare("PRAGMA quick_check").get()!.quick_check,"ok");
    const committed = db.listEvents("j");
    assert.deepEqual(committed.map(e=>[e.seq,JSON.parse(e.payload).detail.length]),Array.from({length:11},(_,i)=>[i+1,200+i]));
    assert.equal(db.appendEvent("j","done",{}),12);
  } finally { db.close(); }
});
