import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {clientDocument} from '../server/client-revision.js';
import {claimClientUpdate,clientChanged} from '../src/client-update.js';
import {canApplyDeferredInstanceReload} from '../src/reload-protection.js';
import {draftAfterEdit,rememberDraft,forgetDraft,recoverDraft,markDraftWrite,matchesDraftWrite,draftConflict,discardDraftConflict,keepDraftConflict} from '../src/conversation/tab-draft.js';

const data=new Map<string,string>();
const storage={getItem:(k:string)=>data.get(k)??null,setItem:(k:string,v:string)=>data.set(k,v),removeItem:(k:string)=>data.delete(k)};
test('restarts keep the loaded client identity and each new client can navigate once',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'release-identity-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'index.html');
  assert.equal(clientDocument(file,s=>s),undefined);
  const revision=(hash:string)=>{
    fs.writeFileSync(file,'<html><head><script type="module" src="./assets/index-'+hash+'.js"></script></head></html>');
    const doc=clientDocument(file,s=>s)!;
    assert.ok(doc.html.includes('content="'+doc.revision+'"'));
    return doc.revision;
  };
  const a=revision('ab1234'),b=revision('cd1234');
  for(const value of [undefined,'','old process id',revision('ab1234')])assert.equal(clientChanged(a,value),false);
  assert.equal(claimClientUpdate(storage,a,b),true);
  assert.equal(claimClientUpdate(storage,a,b),false);
  assert.equal(claimClientUpdate(storage,b,b),false);
  assert.equal(claimClientUpdate(storage,b,revision('ef1234')),true);
});
test('even a cleared unsaved draft, pending editor and unsent files block a verified update',()=>{
  const clean={conversationId:'a',voiceActive:false,submitting:false,editingPending:false,input:'',quoteExcerpt:'',
    looseFileCount:0,uploadCount:0,draftLoaded:true,currentDraftSignature:'',syncedDraftSignature:''};
  for(const block of [{voiceActive:true},{submitting:true},{editingPending:true},{looseFileCount:1},{uploadCount:1},{syncedDraftSignature:'text'}])
    assert.equal(canApplyDeferredInstanceReload({...clean,...block}),false);
  assert.equal(canApplyDeferredInstanceReload(clean),true);
});
test('tab recovery never crosses accounts, conversations, edits or a newer server draft',t=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
  Object.defineProperty(globalThis,'sessionStorage',{value:storage,configurable:true});
  t.after(()=>previous?Object.defineProperty(globalThis,'sessionStorage',previous):Reflect.deleteProperty(globalThis,'sessionStorage'));
  const scope={account:'a',conversation:'c'};
  const body={content:'最后几个字',quoteExcerpt:'引用'};
  const snapshot={...body,revision:'1',latestJob:'job1'};
  rememberDraft(scope,snapshot);
  for(const other of [{account:'b'},{conversation:'other'},{editing:'q'}])assert.equal(recoverDraft({...scope,...other},'1','job1'),undefined);
  assert.deepEqual(recoverDraft(scope,'1','job1'),body);
  assert.equal(recoverDraft(scope,'2','job1'),undefined);
  rememberDraft(scope,snapshot);
  assert.equal(recoverDraft(scope,'1','job2'),undefined);
  rememberDraft(scope,snapshot);
  forgetDraft(scope);
  assert.equal(recoverDraft(scope,'1','job1'),undefined);
});

test('a lost PUT response preserves later input and a deliberate clear even after the latest job changes',t=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
  Object.defineProperty(globalThis,'sessionStorage',{value:storage,configurable:true});
  t.after(()=>previous?Object.defineProperty(globalThis,'sessionStorage',previous):Reflect.deleteProperty(globalThis,'sessionStorage'));
  const scope={account:'a',conversation:'lost'};
  const first={content:'第一句',quoteExcerpt:'引用'};
  const last={...first,content:'第一句，最后的中文'};
  const base={revision:'v1',latestJob:'a'};
  rememberDraft(scope,{...first,...base});
  markDraftWrite(scope,first);
  const server={content:first.content,quote_excerpt:first.quoteExcerpt};
  for(const body of [last,{content:'',quoteExcerpt:''}]){
    rememberDraft(scope,{...body,...base});
    markDraftWrite(scope,body); // Retry failed without reaching the server.
    assert.deepEqual(recoverDraft(scope,'v2','b',{server,submitted:[]}),body);
  }
  forgetDraft(scope);
  assert.equal(matchesDraftWrite(scope,server),false);
  rememberDraft(scope,{...last,...base});
  assert.deepEqual(recoverDraft(scope,'v1','b',{server,submitted:[{content:'其他任务'}]}),last);
  forgetDraft(scope);
});

test('conflicting and already submitted local text stay out of the send path, isolated from other scopes',t=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
  Object.defineProperty(globalThis,'sessionStorage',{value:storage,configurable:true});
  t.after(()=>previous?Object.defineProperty(globalThis,'sessionStorage',previous):Reflect.deleteProperty(globalThis,'sessionStorage'));
  const scope={account:'a',conversation:'conflict'};
  const last={content:'本地最后的中文',quoteExcerpt:'引用'};
  const snapshot={...last,revision:null,latestJob:'a'};
  rememberDraft(scope,snapshot);
  assert.equal(recoverDraft(scope,'new','a',{server:{content:'其他设备'},submitted:[]}),undefined);
  forgetDraft(scope);
  assert.deepEqual(draftConflict(scope),last);
  for(const other of [{account:'b'},{conversation:'other'},{editing:'q'}])assert.equal(draftConflict({...scope,...other}),undefined);
  discardDraftConflict(scope);
  assert.equal(draftConflict(scope),undefined);
  rememberDraft(scope,snapshot);
  assert.equal(recoverDraft(scope,null,'a',{server:null,submitted:[{content:last.content,quote_excerpt:last.quoteExcerpt}]}),undefined);
  keepDraftConflict({...scope,editing:'q'},last);
  assert.deepEqual(draftConflict({...scope,editing:'q'}),last);
  discardDraftConflict(scope);
  assert.equal(draftConflict(scope),undefined);
  const edit={...scope,editing:'q'};
  rememberDraft(edit,{...snapshot,revision:'v1'});
  assert.equal(recoverDraft(edit,'v2',null),undefined);
  assert.deepEqual(draftConflict(edit),last);
  discardDraftConflict(edit);
  rememberDraft(scope,snapshot);
  assert.equal(recoverDraft(scope,'new','b',{server:{content:last.content,quote_excerpt:last.quoteExcerpt},submitted:[]}),undefined);
  assert.equal(draftConflict(scope),undefined);
});

import {draftReceipt,matchesDraftReceipt,sameDraftFiles} from '../src/draft-submit.js';
test('send receipts reject changed drafts and unseen, removed, duplicate or invalid attachments',()=>{
  const draft={updated_at:'1',files:[{id:'x'},{id:'y'}]};
  const sent=draftReceipt(draft);
  assert.equal(sameDraftFiles(['y','x'],draft),true);
  assert.equal(matchesDraftReceipt(JSON.stringify(sent),draft),true);
  assert.equal(matchesDraftReceipt(undefined,draft),true); // older client
  for(const next of [undefined,null,{...draft,updated_at:'2'},{...draft,files:[{id:'x'}]},
    {...draft,files:[{id:'x'},{id:'z'}]}])assert.equal(matchesDraftReceipt(JSON.stringify(sent),next),false);
  for(const value of [null,'',false,'[]','null','{}',[JSON.stringify(sent)],JSON.stringify({...sent,fileIds:['x','x']}),
    JSON.stringify({...sent,receiptOnly:true})])assert.equal(matchesDraftReceipt(value,draft),false);
  assert.equal(matchesDraftReceipt(JSON.stringify(draftReceipt(null)),null),true);
});

test('leaving a pending edit reopens the ordinary draft before the next read, including a saved quote or a local clear',t=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
  Object.defineProperty(globalThis,'sessionStorage',{value:storage,configurable:true});
  t.after(()=>previous?Object.defineProperty(globalThis,'sessionStorage',previous):Reflect.deleteProperty(globalThis,'sessionStorage'));
  const scope={account:'a',conversation:'return'};
  const original={content:'普通原稿',quoteExcerpt:'原稿引用'};
  const empty={content:'',quoteExcerpt:''};
  const evidence={server:{content:original.content,quote_excerpt:original.quoteExcerpt,updated_at:'v2'},submitted:[{content:'已确认的编辑'}]};
  assert.deepEqual(draftAfterEdit(scope,'job',evidence,empty,false),original);
  assert.deepEqual(draftAfterEdit(scope,'job',evidence,empty,true),empty);
  assert.deepEqual(draftAfterEdit(scope,'job',{server:null,submitted:[]},empty,false),empty);
  rememberDraft({...scope,editing:'prompt'},{content:'未提交的编辑',quoteExcerpt:'',revision:'v2',latestJob:null});
  assert.deepEqual(draftAfterEdit(scope,'job',evidence,undefined,false),original);
  const local={content:'普通未同步末字甲乙丙',quoteExcerpt:'普通新引用'};
  rememberDraft(scope,{...local,revision:'v2',latestJob:'job'});
  assert.deepEqual(draftAfterEdit(scope,'job',evidence,undefined,false),local);
  rememberDraft(scope,{content:'已确认的编辑',quoteExcerpt:'',revision:'v2',latestJob:'job'});
  assert.deepEqual(draftAfterEdit(scope,'job',evidence,undefined,false),original);
  assert.equal(draftConflict(scope)?.content,'已确认的编辑');
});
