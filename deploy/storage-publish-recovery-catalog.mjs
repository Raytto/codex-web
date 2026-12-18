#!/usr/bin/env node
// Small encrypted metadata only. No business bytes or verified chunks are read.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const here=path.dirname(fileURLToPath(import.meta.url));

if(process.argv[1] && fs.realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
 const codeRoot=process.argv[2];
 if(!codeRoot||!path.isAbsolute(codeRoot))throw Error('explicit installed code root required');
 const load=name=>import(pathToFileURL(path.join(codeRoot,'dist-server/server',name+'.js')).href);
 const [{StorageHost},{storageEnvironment},{maintenanceLock},{runStorageProcess},{publishLocked}]=await Promise.all(['storage-host','storage-environment','storage-maintenance','storage-process','storage-publisher'].map(load));
 async function main(){
  process.env.PPAGENT_STORAGE_MAINTENANCE='1';
  const host=new StorageHost(storageEnvironment(),{background:true});let release;
  try{
   try{release=maintenanceLock(host.roots.lifecycleRoot);}catch(e){if(String(e.message).includes('already_running'))return;throw e;}
   await publishLocked(host,here,line=>process.stdout.write(line));
  }finally{release?.();host.close();}
 }
 void runStorageProcess(main).catch(e=>{process.stderr.write(JSON.stringify({ok:false,error:e instanceof Error?e.message:'catalog publish failed'})+'\n');process.exitCode=1;});
}
