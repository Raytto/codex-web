import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {Readable} from 'node:stream';
import test from 'node:test';
import {consumeAgeFile} from '../server/storage-age-stream.js';
import {sha256Path} from '../server/storage-chunks.js';

test('raw age consumer rejects stalled input and callback errors, but fully verifies a progressing slow object',{timeout:12000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'storage-age-control-'));
 try{
  const key=path.join(root,'key'),plain=path.join(root,'plain'),cipher=path.join(root,'cipher');
  fs.writeFileSync(plain,crypto.randomBytes(1024**2));execFileSync('age-keygen',['-o',key],{stdio:'ignore'});
  execFileSync('age',['-r',execFileSync('age-keygen',['-y',key],{encoding:'utf8'}).trim(),'-o',cipher,plain]);
  const data=fs.readFileSync(cipher),proof={identity:key,cipherSha256:sha256Path(cipher),cipherBytes:data.length,sha256:sha256Path(plain),bytes:1024**2};
  const baseline=fs.readFileSync(`/proc/self/task/${process.pid}/children`,'utf8');
  const stalled=Readable.from((async function*(){yield data.subarray(0,131072);await new Promise(()=>{});})());
  await assert.rejects(consumeAgeFile({...proof,stream:stalled,idleMs:100}),/storage_transfer_idle_timeout/);
  await assert.rejects(consumeAgeFile({...proof,stream:fs.createReadStream(cipher),consume:()=>{throw new Error('storage_cloud_api_network');}}),/storage_cloud_api_network/);
  const start=Date.now();const slow=Readable.from((async function*(){for(let n=0;n<data.length;n+=65536){yield data.subarray(n,n+65536);await new Promise(r=>setTimeout(r,25));}})());
  await consumeAgeFile({...proof,stream:slow,idleMs:200});assert.ok(Date.now()-start>400);
  await assert.rejects(consumeAgeFile({...proof,stream:fs.createReadStream(cipher),sha256:'0'.repeat(64)}),/hash_mismatch/);
  assert.equal(fs.readFileSync(`/proc/self/task/${process.pid}/children`,'utf8'),baseline);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
