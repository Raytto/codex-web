import { heavySample } from './verification-samples.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { getEncoding } from 'js-tiktoken';
import { AppDatabase } from '../server/db.js';
import { HOST_ROOT_USER_ID as user } from '../server/host-root-user.js';
import { loadVoiceProjectContext, loadHostVoiceProjectContext, VOICE_CONTEXT_MANIFEST } from '../server/voice-project-context.js';

function fixture(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-project-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name: string, text: string) => { fs.mkdirSync(path.dirname(path.join(root, name)), {recursive:true}); fs.writeFileSync(path.join(root, name), text); };
  const config = (sources: unknown[]) => write(VOICE_CONTEXT_MANIFEST, JSON.stringify({version:1,conversations:{life:{label:'Life',sources},english:{label:'English',sources:[{path:'English.md'}]}}}));
  write('English.md','ENGLISH_ONLY');
  return {root,write,config};
}
test('explicit conversation mapping preloads latest preparation, separates tracks and re-reads edits', t => {
  const f=fixture(t);f.write('Life.md','LIFE_ONLY');f.write('prep/2026-11-12-prep.md','LATEST_PREPARATION');f.write('prep/2026-11-05-prep.md','OLD_PREPARATION');
  f.config([{path:'Life.md'},{path:'prep',latest:true,suffix:'-prep.md'}]);
  const first=loadVoiceProjectContext(f.root,'life');assert.equal(first.status,'loaded');assert.equal(first.sources.length,2);
  assert.match(JSON.stringify(first),/LATEST_PREPARATION/);assert.doesNotMatch(JSON.stringify(first),/OLD_PREPARATION|ENGLISH_ONLY/);
  f.write('prep/2026-11-19-prep.md','NEW_PREPARATION');assert.match(JSON.stringify(loadVoiceProjectContext(f.root,'life')),/NEW_PREPARATION/);
  assert.doesNotMatch(JSON.stringify(loadVoiceProjectContext(f.root,'english')),/LIFE_ONLY|PREPARATION/);
  assert.equal(loadVoiceProjectContext(f.root,'other').status,'not_configured');
});
test('configured missing, cold index, symlinks, traversal and special/oversized files fail closed',t=>{
  const f=fixture(t);f.write('safe.md','test');
  for(const name of ['../safe.md','/etc/passwd','.secret/key.md','absent.md']) {
    f.config([{path:name}]);assert.throws(()=>loadVoiceProjectContext(f.root,'life'));
  }
  f.write('.pp-storage-index.json',JSON.stringify({files:['absent.md']}));assert.throws(()=>loadVoiceProjectContext(f.root,'life'));
  fs.symlinkSync(path.join(f.root,'safe.md'),path.join(f.root,'linked.md'));f.config([{path:'linked.md'}]);assert.throws(()=>loadVoiceProjectContext(f.root,'life'),/符号链接/);
  f.write('large.md','x'.repeat(65537));f.config([{path:'large.md'}]);assert.throws(()=>loadVoiceProjectContext(f.root,'life'),/限额/);
  f.config([{path:'folder.md'}]);fs.mkdirSync(path.join(f.root,'folder.md'));assert.throws(()=>loadVoiceProjectContext(f.root,'life'),/普通/);
});
test('every server conversation gets README and its own continuity note without a manifest',t=>{
 const f=fixture(t);f.write('README.md','PROJECT_PURPOSE');f.write('AGENTS.md','PROJECT_BOUNDARY');
 f.write('.pp-agent/voice/life.md','MY_HISTORY_SUMMARY');f.write('.pp-agent/voice/english.md','OTHER_HISTORY');
 const result=loadVoiceProjectContext(f.root,'life');assert.equal(result.status,'loaded');
 assert.match(JSON.stringify(result),/PROJECT_PURPOSE|PROJECT_BOUNDARY/);assert.match(JSON.stringify(result),/MY_HISTORY_SUMMARY/);assert.doesNotMatch(JSON.stringify(result),/OTHER_HISTORY/);
 f.write('.pp-agent/voice/life.md','CORRECTED_HISTORY');assert.doesNotMatch(JSON.stringify(loadVoiceProjectContext(f.root,'life')),/MY_HISTORY_SUMMARY/);
});
test('an Agent-maintained mapping can select built-ins once without breaking reconnect or crossing conversations',t=>{
 const f=fixture(t);f.write('README.md','PROJECT_PURPOSE');f.write('AGENTS.md','PROJECT_BOUNDARY');
 f.write('.pp-agent/voice/life.md','SAVED_NEXT_OPENING');f.write('.pp-agent/voice/english.md','OTHER_HISTORY');
 f.config([{path:'.pp-agent/voice/life.md',maxTokens:1200},{path:'README.md'},{path:'AGENTS.md'},{path:'README.md'}]);
 const result=loadVoiceProjectContext(f.root,'life');
 assert.deepEqual(result.sources.map(s=>s.path),['.pp-agent/voice/life.md','README.md','AGENTS.md']);
 assert.match(result.sources[0].content,/SAVED_NEXT_OPENING/);
 f.write('.pp-agent/voice/life.md','UPDATED_NEXT_OPENING');
 assert.match(loadVoiceProjectContext(f.root,'life').sources[0].content,/UPDATED_NEXT_OPENING/);
 f.config([]);const defaults=loadVoiceProjectContext(f.root,'life');
 assert.equal(defaults.label,'Life');assert.equal(defaults.sources.length,3);
 for(const source of [{path:'.pp-agent/voice/english.md'},{path:'.pp-agent/voice',latest:true},{path:'.private/note.md'}]){
   f.config([source]);assert.throws(()=>loadVoiceProjectContext(f.root,'life'),/语音来源/);
 }
});
test('token budget retains sources, facts at both ends and explicit truncation',t=>{
  const f=fixture(t);const sources=[];
  // Keep eight independent documents and force both per-source and aggregate
  // clipping. The base run stays just above the combined 4800-token ceiling.
  const long = heavySample('voice');
  const maxTokens = long ? 2000 : 600;
  for(let i=0;i<8;i++){f.write(`${i}.md`,'START_FACT\n'+('正文内容测量 '.repeat(long ? 1000 : 200))+'\nEND_NEXT_QUESTION');sources.push({path:`${i}.md`,maxTokens});}
  f.config(sources);const result=loadVoiceProjectContext(f.root,'life');assert.equal(result.sources.length,8);
  const tokenizer = getEncoding('o200k_base');
  assert.ok(tokenizer.encode(JSON.stringify(result)).length<=4800);
  assert.ok(result.sources.some(s => tokenizer.encode(s.content).length < maxTokens * .9),
    'the aggregate limit must shrink at least one already clipped source');
  for(const s of result.sources){assert.equal(s.truncated,true);assert.match(s.content,/START_FACT/);assert.match(s.content,/END_NEXT_QUESTION/);assert.equal(s.sha256.length,64);}
});
test('host bridge resolves owned active conversation project from its database, never caller paths',t=>{
  const f=fixture(t),db=new AppDatabase(path.join(f.root,'db')),id=()=>crypto.randomUUID();t.after(()=>db.close());
  db.createUser({id:user,username:'host-fixture',display_name:'Host fixture',password_hash:'test',role:'owner',status:'active',created_at:new Date().toISOString(),updated_at:new Date().toISOString()});
  const p=db.createProject(id(),user,'project',f.root,'local-host'),c=db.createConversation(id(),'coach',{model:'gpt-6-astra',reasoningEffort:'xhigh'},user,p.id);
  const dbPath=path.join(f.root,'db','codex-web.sqlite');
  assert.equal(loadHostVoiceProjectContext(dbPath,user,c.id,p.id).status,'not_configured');
  assert.throws(()=>loadHostVoiceProjectContext(dbPath,id(),c.id,p.id));
  assert.throws(()=>loadHostVoiceProjectContext(dbPath,user,c.id,id()));
  db.sqlite.prepare('UPDATE conversations SET archived_at=? WHERE id=?').run(new Date().toISOString(),c.id);
  assert.throws(()=>loadHostVoiceProjectContext(dbPath,user,c.id,p.id));
});
