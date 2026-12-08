import fs from 'node:fs';
import {execFileSync} from 'node:child_process';

/** One explicitly configured instance identity serves both cold objects and
 * recovery points. Validate it locally, without logging or uploading it. */
export function assertStorageIdentity(identity:string,recipient:string):void {
  const key=fs.lstatSync(identity),pub=fs.lstatSync(recipient);
  if(!key.isFile() || key.isSymbolicLink() || key.size>4096 || (key.mode&0o077)!==0
    || !pub.isFile() || pub.isSymbolicLink() || pub.size>4096)throw new Error('storage_key_permissions');
  const entries=fs.readFileSync(identity,'utf8').split(/\r?\n/).map(s=>s.trim()).filter(s=>s && !s.startsWith('#'));
  const recipients=fs.readFileSync(recipient,'utf8').split(/\r?\n/).map(s=>s.trim()).filter(s=>s && !s.startsWith('#'));
  if(entries.length!==1 || !/^AGE-SECRET-KEY-1[A-Z0-9]+$/.test(entries[0]!) || recipients.length!==1)throw new Error('storage_single_identity_required');
  const derived=deriveStorageRecipient(identity);
  if(derived!==recipients[0])throw new Error('storage_key_recipient_mismatch');
}

/** An execution failure is not evidence of a damaged key. Retry only transient
 * process failures, with the same timeout and a strict two-attempt limit. Never
 * retain the child error: it may contain stdout, paths or key material. */
export function deriveStorageRecipient(identity:string,run:()=>string=()=>execFileSync('age-keygen',['-y',identity],
  {encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:10_000,maxBuffer:4096})):string {
  for(let attempt=1;;attempt++){
    try{return run().trim();}
    catch(error){
      const e=error as {code?:string;signal?:string;status?:number};
      const code=e?.code==='ETIMEDOUT'?'storage_identity_check_timeout'
        :['EAGAIN','ENOMEM','EBUSY'].includes(e?.code??'')?'storage_identity_check_resource'
        :e?.signal?'storage_identity_check_interrupted'
        :['ENOENT','EACCES','ENOEXEC'].includes(e?.code??'')?'storage_identity_check_unavailable':'storage_identity_check_failed';
      const retryable=['storage_identity_check_timeout','storage_identity_check_resource','storage_identity_check_interrupted'].includes(code);
      console.error(JSON.stringify({event:'storage_identity_check',code,attempt,retryable}));
      if(!retryable || attempt>=2)throw new Error(code);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100);
    }
  }
}

export function isStorageIdentity(file:string,identity:string):boolean {
  if(file===identity)return true;
  const stat=fs.statSync(file),key=fs.statSync(identity);
  if(stat.dev===key.dev && stat.ino===key.ino)return true;
  // A copied key has a different inode. Do not accidentally archive a user
  // recovery-key export just because it was placed in an enrolled directory.
  if(!stat.isFile() || stat.size>4096 || key.size>4096)return false;
  const token=fs.readFileSync(identity,'utf8').match(/^AGE-SECRET-KEY-1[A-Z0-9]+$/m)?.[0];
  return Boolean(token && fs.readFileSync(file,'utf8').includes(token));
}
