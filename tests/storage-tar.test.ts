import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import test from 'node:test';
import {Readable} from 'node:stream';
import {verifyTarStream} from '../server/storage-tar.js';
import {sha256Path} from '../server/storage-chunks.js';

test('streams a real age/tar archive, validates every member and materializes only the selected file',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pp-storage-tar-'));try{
    const source=path.join(root,'source');fs.mkdirSync(source);const key=path.join(root,'key'),recipient=path.join(root,'recipient');
    execFileSync('age-keygen',['-o',key],{stdio:'ignore'});fs.writeFileSync(recipient,execFileSync('age-keygen',['-y',key]));
    fs.writeFileSync(path.join(source,'one.bin'),crypto.randomBytes(2*1024**2));fs.writeFileSync(path.join(source,'two.txt'),'untouched second member');
    const tar=path.join(root,'input.tar'),encrypted=path.join(root,'input.age');
    execFileSync('tar',['-cf',tar,'-C',source,'.']);execFileSync('age',['-R',recipient,'-o',encrypted,tar]);
    const target=path.join(root,'selected'),index=path.join(root,'index.jsonl');
    const members=Object.fromEntries(['one.bin','two.txt'].map(name=>[name,{size:fs.statSync(path.join(source,name)).size,sha256:sha256Path(path.join(source,name)),...(name==='one.bin'?{target}:{})}]));
    const options={identity:key,ciphertextSha256:sha256Path(encrypted),ciphertextBytes:fs.statSync(encrypted).size,members,maxPlaintextBytes:3*1024**2};
    const result=await verifyTarStream({...options,stream:fs.createReadStream(encrypted),indexFile:index});
    assert.equal(result.files,2);assert.equal(result.selected,1);assert.equal(sha256Path(target),members['one.bin'].sha256);
    assert.equal(fs.readFileSync(index,'utf8').trim().split('\n').map(s=>JSON.parse(s)).length,2);
    fs.unlinkSync(target);
    await assert.rejects(verifyTarStream({...options,stream:fs.createReadStream(encrypted),ciphertextSha256:'0'.repeat(64)}),/ciphertext_mismatch/);
    // A staged file after failure is not a published original. Caller cleanup
    // is explicit so a failed verification can never be mistaken for success.
    fs.unlinkSync(target);
    await assert.rejects(verifyTarStream({...options,stream:fs.createReadStream(encrypted),members:{...members,'missing':{size:1,sha256:'0'.repeat(64)}}}),/verification_failed/);
    const noTargets=Object.fromEntries(Object.entries(members).map(([name,{size,sha256}])=>[name,{size,sha256}]));
    async function rejectedMember(message:string,expected:string,waitMs:number){
      let timer:ReturnType<typeof setTimeout>|undefined;
      try{
        // Keep a real deadline alive: an unconsumed child stdout must settle,
        // not merely disappear when Node has no remaining referenced handles.
        await assert.rejects(Promise.race([
          verifyTarStream({...options,members:noTargets,stream:fs.createReadStream(encrypted),onMember:async()=>{if(waitMs)await new Promise(resolve=>setTimeout(resolve,waitMs));throw new Error(message);}}),
          new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('conversion_cleanup_timeout')),5000);}),
        ]),{message:expected});
      }finally{clearTimeout(timer);}
    }
    for(const waitMs of [0,10]){
      for(const message of ['storage_cloud_api_network','storage_cloud_api_http_429','database is locked'])await rejectedMember(message,message,waitMs);
      await rejectedMember('private provider URL must not enter diagnostics','storage_archive_stream_verification_failed',waitMs);
    }
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('stalled archive and failed conversion settle and reap children; progressing archives may exceed idle budget',{timeout:15000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pp-storage-tar-stall-'));
 try{
  const key=path.join(root,'key'),body=crypto.randomBytes(2*1024**2),source=path.join(root,'one');
  fs.writeFileSync(source,body);execFileSync('age-keygen',['-o',key],{stdio:'ignore'});
  const recipient=execFileSync('age-keygen',['-y',key],{encoding:'utf8'}).trim();
  execFileSync('tar',['-cf',path.join(root,'input.tar'),'-C',root,'one']);
  execFileSync('age',['-r',recipient,'-o',path.join(root,'input.age'),path.join(root,'input.tar')]);
  const data=fs.readFileSync(path.join(root,'input.age'));
  const options={identity:key,ciphertextSha256:sha256Path(path.join(root,'input.age')),ciphertextBytes:data.length,
   members:{one:{size:body.length,sha256:sha256Path(source)}},maxPlaintextBytes:body.length};
  const children=()=>fs.readFileSync(`/proc/self/task/${process.pid}/children`,'utf8').trim();
  const baseline=children();
  const stalled=(bytes:number)=>Readable.from((async function*(){yield data.subarray(0,bytes);await new Promise(()=>{});})());
  const begin=Date.now();
  await assert.rejects(verifyTarStream({...options,stream:stalled(256*1024),idleMs:100}),{message:'storage_transfer_idle_timeout'});
  assert.ok(Date.now()-begin<4000);assert.equal(children(),baseline);
  let failed=false;const failedAt=Date.now();
  await assert.rejects(verifyTarStream({...options,stream:stalled(1536*1024),idleMs:5000,onMember:async(_name,_size,stream)=>{
   for await(const _data of stream){failed=true;throw new Error('storage_cloud_api_network');}
  }}),{message:'storage_cloud_api_network'});
  assert.equal(failed,true);assert.ok(Date.now()-failedAt<4000);assert.equal(children(),baseline);
  const progressing=Readable.from((async function*(){for(let at=0;at<data.length;at+=65536){yield data.subarray(at,at+65536);await new Promise(resolve=>setTimeout(resolve,25));}})());
  const slowAt=Date.now();let actual=0;
  const result=await verifyTarStream({...options,stream:progressing,idleMs:200,onMember:async(_name,_size,stream)=>{for await(const chunk of stream)actual+=chunk.length;}});
  assert.equal(result.files,1);assert.equal(actual,body.length);assert.ok(Date.now()-slowAt>400);assert.equal(children(),baseline);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
