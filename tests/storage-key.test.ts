import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import test from 'node:test';
import {assertStorageIdentity,isStorageIdentity} from '../server/storage-key.js';

test('an instance uses one private local identity; a different public recipient or exposed key fails before upload',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pp-storage-key-'));
  try{
    const key=path.join(root,'identity'),other=path.join(root,'other'),pub=path.join(root,'recipient');
    for(const file of [key,other])execFileSync('age-keygen',['-o',file],{stdio:'ignore'});
    fs.writeFileSync(pub,execFileSync('age-keygen',['-y',key]));
    assertStorageIdentity(key,pub);
    const link=path.join(root,'alias');fs.linkSync(key,link);assert.equal(isStorageIdentity(link,key),true);
    const copy=path.join(root,'export.agekey');fs.copyFileSync(key,copy);assert.equal(isStorageIdentity(copy,key),true);assert.equal(isStorageIdentity(other,key),false);
    fs.writeFileSync(pub,execFileSync('age-keygen',['-y',other]));
    assert.throws(()=>assertStorageIdentity(key,pub),/storage_key_recipient_mismatch/);
    fs.writeFileSync(pub,execFileSync('age-keygen',['-y',key]));fs.chmodSync(key,0o644);
    assert.throws(()=>assertStorageIdentity(key,pub),/storage_key_permissions/);
    fs.chmodSync(key,0o600);fs.appendFileSync(key,fs.readFileSync(other));
    assert.throws(()=>assertStorageIdentity(key,pub),/storage_single_identity_required/);
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('identity process errors stay classified and bounded without leaking child output',async()=>{
 const {deriveStorageRecipient}=await import('../server/storage-key.js');
 let attempts=0;assert.equal(deriveStorageRecipient('unused',()=>{if(++attempts===1)throw Object.assign(new Error('secret child output'),{code:'EAGAIN'});return 'public-fixture\n';}),'public-fixture');assert.equal(attempts,2);
 for(const [properties,message,count] of [
  [{code:'ETIMEDOUT'},'storage_identity_check_timeout',2],
  [{signal:'SIGTERM'},'storage_identity_check_interrupted',2],
  [{code:'ENOENT'},'storage_identity_check_unavailable',1],
  [{status:1},'storage_identity_check_failed',1],
 ] as const){
  attempts=0;assert.throws(()=>deriveStorageRecipient('unused',()=>{attempts++;throw Object.assign(new Error('private output'),properties);}),e=>e instanceof Error&&e.message===message&&!('cause' in e));assert.equal(attempts,count);
 }
});

test('actual keygen execution failure is not reported as a damaged identity',async()=>{
 const {deriveStorageRecipient}=await import('../server/storage-key.js');let attempts=0;
 assert.throws(()=>deriveStorageRecipient('unused',()=>{attempts++;return execFileSync('/bin/sh',['-c','kill -TERM $$'],{encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:1000});}),/storage_identity_check_interrupted/);assert.equal(attempts,2);
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pp-key-invalid-'));
 try{const key=path.join(root,'identity'),pub=path.join(root,'recipient');fs.writeFileSync(key,'AGE-SECRET-KEY-1INVALIDCHECKSUM\n',{mode:0o600});fs.writeFileSync(pub,'fixture');assert.throws(()=>assertStorageIdentity(key,pub),/storage_identity_check_failed/);}finally{fs.rmSync(root,{recursive:true,force:true});}
});
