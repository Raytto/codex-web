import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {AliyunStorageReader} from '../server/storage-aliyun-reader.js';

function fixture(t:test.TestContext,fetcher:typeof fetch,refresh=async()=>undefined){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pp-storage-cloud-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const configFile=path.join(root,'config');fs.writeFileSync(configFile,JSON.stringify({activeUID:'test',userList:[{userId:'test',openapiToken:{accessToken:'synthetic-test-token',expired:Math.floor(Date.now()/1000)+3600}}]}),{mode:0o600});
 let now=Date.now();const waits:number[]=[],clock={now:()=>now,wait:async(ms:number)=>{waits.push(ms);now+=ms;}};
 const reader=new AliyunStorageReader({configFile,driveId:'test',allowedRoots:['/test'],writeRoot:'/test',writeStateRoot:path.join(root,'intents'),fetch:fetcher,refresh,rangeBytes:16,apiClock:clock,requestIntervalMs:1000});return {root,reader,clock,waits};
}
test('cloud range retry resumes after delivered bytes; signed hosts never receive account authorization',async t=>{
 const starts:number[]=[];let urls=0;
 const {reader}=fixture(t,(async(url,init)=>{
  if(String(url).includes('openapi.alipan.com')){urls++;return Response.json({url:'https://test.aliyuncs.com/object',size:10,expiration:new Date(Date.now()+600_000).toISOString()});}
  const headers=new Headers(init?.headers);assert.equal(headers.has('authorization'),false);const start=Number(headers.get('range')!.match(/bytes=(\d+)/)![1]);starts.push(start);
  return new Response(start===0?'012':'3456789',{status:206,headers:{'content-range':`bytes ${start}-9/10`}});
 }) as typeof fetch);
 const buffers=[];for await(const chunk of await reader.stream('/test/file',10,'known-id'))buffers.push(chunk);
 assert.equal(Buffer.concat(buffers).toString(),'0123456789');assert.deepEqual(starts,[0,3]);assert.equal(urls,2);
});
test('authentication refresh is bounded and failed authorization or quota never becomes a successful verification',async t=>{
 let calls=0,refreshes=0;
 const {reader}=fixture(t,(async()=>{calls++;return new Response('',{status:401});}) as typeof fetch,async()=>{refreshes++;});
 await assert.rejects(reader.assertPresent('/test/file',12,'known-id'),/http_401/);assert.equal(calls,2);assert.equal(refreshes,1);
 const quota=fixture(t,(async()=>new Response('',{status:507})) as typeof fetch);
 await assert.rejects(quota.reader.assertPresent('/test/file',12,'known-id'),/http_507/);
});
test('signed URL validation and write boundaries fail before untrusted network or filesystem changes',async t=>{
 let calls=0;
 const {reader,root}=fixture(t,(async()=>{calls++;return Response.json({url:'https://untrusted.example/object',size:10,expiration:new Date(Date.now()+600_000).toISOString()});}) as typeof fetch);
 const stream=await reader.stream('/test/file',10,'known');await assert.rejects(async()=>{for await(const _ of stream){/* consume */}},/host_invalid/);assert.equal(calls,1);
 const file=path.join(root,'original');fs.writeFileSync(file,'unique');
 await assert.rejects(reader.putImmutable(file,'/another-account/file'),/write_scope/);assert.equal(fs.readFileSync(file,'utf8'),'unique');assert.equal(calls,1);
 await assert.rejects(reader.deleteExact('/test/../another-account/file','known',6),/write_scope/);
});
test('cloud throttling honors numeric and HTTP-date Retry-After before a successful read',async t=>{
 const starts:number[]=[];
 const f=fixture(t,(async()=>{
  starts.push(f.clock.now());
  if(starts.length===1)return new Response('',{status:429,headers:{'retry-after':'3'}});
  if(starts.length===2)return new Response('',{status:429,headers:{'retry-after':new Date(f.clock.now()+6000).toUTCString()}});
  return Response.json({url:'https://test.aliyuncs.com/object',size:12});
 }) as typeof fetch);
 await f.reader.assertPresent('/test/file',12,'known');assert.equal(starts.length,3);
 assert.ok(starts[1]-starts[0]>=3000);assert.ok(starts[2]-starts[1]>=5000);
});
test('persistent rate limiting is bounded and cannot become successful verification',async t=>{
 let calls=0;const f=fixture(t,(async()=>{calls++;return new Response('',{status:429,headers:{'retry-after':'invalid'}});}) as typeof fetch);
 await assert.rejects(f.reader.assertPresent('/test/file',12,'known'),/http_429/);
 assert.equal(calls,6);assert.ok(f.waits.reduce((a,b)=>a+b,0)<=120000);
 const cooldown=JSON.parse(fs.readFileSync(path.join(f.root,'intents/api-cooldown.json'),'utf8'));
 assert.ok(cooldown.notBefore>f.clock.now());assert.equal(JSON.stringify(cooldown).includes('synthetic-test-token'),false);
});
test('a long provider cooldown survives a fresh reader without new network calls or an unbounded wait',async t=>{
 let calls=0;const f=fixture(t,(async()=>{calls++;return new Response('',{status:429,headers:{'retry-after':'600'}});}) as typeof fetch);
 await assert.rejects(f.reader.assertPresent('/test/file',12,'known'),/http_429/);assert.equal(calls,1);assert.deepEqual(f.waits,[]);
 // Different config pathname avoids the in-process queue: this must read the durable cooldown.
 const configFile=path.join(f.root,'recovered-config');fs.copyFileSync(f.reader.config.configFile,configFile);fs.chmodSync(configFile,0o600);
 const next=new AliyunStorageReader({...f.reader.config,configFile,fetch:(async()=>{calls++;return Response.json({url:'https://test.aliyuncs.com/object',size:12});}) as typeof fetch});
 await assert.rejects(next.assertPresent('/test/file',12,'known'),/http_429/);assert.equal(calls,1);assert.deepEqual(f.waits,[]);
 await f.clock.wait(600000);await next.assertPresent('/test/file',12,'known');assert.equal(calls,2);
});
test('parallel readers sharing credentials serialize and pace requests',async t=>{
 const starts:number[]=[];let active=0,maxActive=0;
 const f=fixture(t,(async()=>{
  active++;maxActive=Math.max(maxActive,active);starts.push(f.clock.now());await Promise.resolve();active--;
  return Response.json({url:'https://test.aliyuncs.com/object',size:12});
 }) as typeof fetch);
 const other=new AliyunStorageReader({...f.reader.config});
 await Promise.all([f.reader,other,f.reader].map(r=>r.assertPresent('/test/file',12,'known')));
 assert.equal(maxActive,1);assert.equal(starts.length,3);
 assert.ok(starts[1]-starts[0]>=1000);assert.ok(starts[2]-starts[1]>=1000);
});
test('throttling does not consume or reset the bounded authentication retry',async t=>{
 let calls=0,refreshes=0;
 const f=fixture(t,(async()=>{calls++;return new Response('',{status:calls===2?429:401});}) as typeof fetch,async()=>{refreshes++;});
 await assert.rejects(f.reader.assertPresent('/test/file',12,'known'),/http_401/);assert.equal(calls,3);assert.equal(refreshes,1);
});
test('a throttled immutable create retries the same fixed identity and commits only once',async t=>{
 const creates:string[]= [];let commits=0,uploads=0;
 const f=fixture(t,(async(url,init)=>{
  const endpoint=String(url).split('/').pop(),body=typeof init?.body==='string'?JSON.parse(init.body):{};
  if(endpoint==='list')return Response.json({items:body.parent_file_id==='root'?[{file_id:'folder',name:'test',type:'folder',size:0}]:[]});
  if(endpoint==='create'){
   creates.push(String(init?.body));if(creates.length===1)return new Response('',{status:429,headers:{'retry-after':'2'}});
   return Response.json({file_id:'file',upload_id:'upload',part_info_list:[{part_number:1,upload_url:'https://test.aliyuncs.com/upload'}]});
  }
  if(endpoint==='upload'){uploads++;for await(const _ of init!.body as unknown as AsyncIterable<Buffer>){/* consume the upload as fetch does */}return new Response('',{status:200});}
  if(endpoint==='complete'){commits++;return Response.json({file_id:'file',size:6});}
  throw new Error('unexpected request');
 }) as typeof fetch);
 const source=path.join(f.root,'source');fs.writeFileSync(source,'unique');await f.reader.putImmutable(source,'/test/file');
 assert.equal(creates.length,2);assert.equal(creates[0],creates[1]);assert.equal(uploads,1);assert.equal(commits,1);
 assert.equal(f.reader.fileId('/test/file'),'file');assert.equal(fs.readFileSync(source,'utf8'),'unique');
});

test('interactive restores have no application pacing and do not wait behind a background request',{timeout:3000},async t=>{
 let backgroundStarted!:()=>void,releaseBackground!:()=>void;
 const started=new Promise<void>(resolve=>{backgroundStarted=resolve;}),hold=new Promise<void>(resolve=>{releaseBackground=resolve;});
 const f=fixture(t,(async()=>{backgroundStarted();await hold;return Response.json({url:'https://test.aliyuncs.com/object',size:12});}) as typeof fetch);
 const background=f.reader.assertPresent('/test/file',12,'known');await started;
 let foregroundCalls=0;const waits:number[]=[];
 const foreground=new AliyunStorageReader({...f.reader.config,requestIntervalMs:0,
  apiClock:{now:f.clock.now,wait:async ms=>{waits.push(ms);}},
  fetch:(async()=>{foregroundCalls++;return Response.json({url:'https://test.aliyuncs.com/object',size:12});}) as typeof fetch});
 try{
  await Promise.all([foreground.assertPresent('/test/file',12,'known'),foreground.assertPresent('/test/file',12,'known')]);
  assert.equal(foregroundCalls,2);assert.deepEqual(waits,[]);
 }finally{releaseBackground();await background;}
});
test('background range reads and immutable upload data share the same paced request budget',async t=>{
 const calls:Array<{at:number;method:string}>=[];
 const f=fixture(t,(async(url,init)=>{
  calls.push({at:f.clock.now(),method:init?.method??'GET'});
  const endpoint=String(url).split('/').pop(),body=typeof init?.body==='string'?JSON.parse(init.body):{};
  if(endpoint==='getDownloadUrl')return Response.json({url:'https://test.aliyuncs.com/download',size:3});
  if(endpoint==='download')return new Response('abc',{status:206,headers:{'content-range':'bytes 0-2/3'}});
  if(endpoint==='list')return Response.json({items:body.parent_file_id==='root'?[{file_id:'folder',name:'test',type:'folder',size:0}]:[]});
  if(endpoint==='create')return Response.json({file_id:'file',upload_id:'upload',part_info_list:[{part_number:1,upload_url:'https://test.aliyuncs.com/upload'}]});
  if(endpoint==='upload'){for await(const _ of init!.body as unknown as AsyncIterable<Buffer>){}return new Response('',{status:200});}
  if(endpoint==='complete')return Response.json({file_id:'file',size:3});
  throw Error('unexpected request');
 }) as typeof fetch);
 for await(const _ of await f.reader.stream('/test/input',3,'known')){}
 const source=path.join(f.root,'source');fs.writeFileSync(source,'abc');await f.reader.putImmutable(source,'/test/output');
 assert.ok(calls.some(c=>c.method==='GET'));assert.ok(calls.some(c=>c.method==='PUT'));
 for(let i=1;i<calls.length;i++)assert.ok(calls[i].at-calls[i-1].at>=1000);
});

test('destroy cancels an in-flight range body before waiting for the async iterator', {timeout:3000},async t=>{
 let began!:()=>void,cancelled=false;const started=new Promise<void>(r=>{began=r;});
 const f=fixture(t,(async(url,init)=>{
  if(String(url).includes('openapi'))return Response.json({url:'https://test.aliyuncs.com/download',size:3});
  const body=new ReadableStream<Uint8Array>({start(controller){
   init!.signal!.addEventListener('abort',()=>{cancelled=true;controller.error(new Error('cancelled'));},{once:true});began();
  }});
  return new Response(body,{status:206,headers:{'content-range':'bytes 0-2/3'}});
 }) as typeof fetch);
 const stream=await f.reader.stream('/test/file',3,'known');
 const ended=new Promise<void>(resolve=>{stream.once('close',resolve);});stream.on('error',()=>{});stream.resume();
 await started;stream.destroy();await ended;assert.equal(cancelled,true);
});

test('immutable recovery resumes only the exact uploaded part after a lost acknowledgement or 409',async t=>{
 const {createHash}=await import('node:crypto');
 const content=Buffer.from('synthetic catalog receipt');
 const hash=(alg:string)=>createHash(alg).update(content).digest('hex');
 const metadata={name:'receipt',file_id:'file',type:'file',drive_id:'test',parent_file_id:'folder',size:0,
   status:'uploading',content_hash_name:'sha1',content_hash:hash('sha1')};
 const part={part_number:1,part_size:content.length,etag:'"'+hash('md5').toUpperCase()+'"'};
 const parts={file_id:'file',upload_id:'upload',uploaded_parts:[part],next_part_number_marker:''};
 for(const mode of ['lost','409','wrong-etag','wrong-size','wrong-upload','wrong-drive','commit-parent','wrong-hash','wrong-parent','pagination','duplicate','available','empty','no-proof']){
  let uploads=0,commits=0,creates=0;
  const f=fixture(t,async(url,init)=>{
   const endpoint=String(url).split('/').pop(),body=typeof init?.body==='string'?JSON.parse(init.body):{};
   if(endpoint==='list')return Response.json({items:body.parent_file_id==='root'?[{file_id:'folder',name:'test',type:'folder'}]:[]});
   if(endpoint==='create'||endpoint==='getUploadUrl'){
    if(endpoint==='create')creates++;
    return Response.json({file_id:'file',upload_id:'upload',part_info_list:[{part_number:1,upload_url:'https://test.aliyuncs.com/upload'}]});
   }
   if(endpoint==='upload'){
    for await(const _ of init!.body as unknown as AsyncIterable<Buffer>){/* consume */}
    uploads++;if(mode==='409'||mode==='no-proof')return new Response('',{status:409});
    if(uploads===1)throw Error('synthetic lost PUT response');
    return new Response('',{status:200});
   }
   if(endpoint==='get')return Response.json({...metadata,...(mode==='available'?{size:content.length,status:'available'}:{}),
     ...(mode==='wrong-hash'?{content_hash:'other'}:{}),...(mode==='wrong-parent'?{parent_file_id:'elsewhere'}:{})});
   if(endpoint==='listUploadedParts'){
    assert.equal(body.upload_id,'upload');assert.equal(body.file_id,'file');
    return Response.json({...parts,...(mode==='wrong-drive'?{drive_id:'elsewhere'}:{}),...(mode==='wrong-upload'?{upload_id:'elsewhere'}:{}),
     ...(mode==='pagination'?{next_part_number_marker:'2'}:{}),
     uploaded_parts:mode==='empty'||mode==='no-proof'?[]:mode==='duplicate'?[part,part]:
       [{...part,...(mode==='wrong-etag'?{etag:'bad'}:{}),...(mode==='wrong-size'?{part_size:1}:{})}]});
   }
   if(endpoint==='complete'){commits++;return Response.json({file_id:'file',size:content.length,content_hash:hash('sha1'),...(mode==='commit-parent'?{parent_file_id:'elsewhere'}:{})});}
   throw Error('unexpected '+endpoint);
  });
  const file=path.join(f.root,'receipt');fs.writeFileSync(file,content);
  const put=()=>f.reader.putImmutable(file,'/test/receipt');
  if(mode!=='409' && mode!=='no-proof')await assert.rejects(put(),/upload_network/);
  if(['lost','409','available','empty'].includes(mode)){
   await put();assert.equal(f.reader.fileId('/test/receipt'),'file');
   assert.equal(commits,mode==='available'?0:1);assert.equal(fs.readdirSync(path.join(f.root,'intents')).length,0);
  }else{
   await assert.rejects(put(),mode==='commit-parent'?/storage_cloud_upload_commit_mismatch/:/storage_upload_|storage_cloud_upload_http_409/);
   assert.equal(commits,mode==='commit-parent'?1:0);assert.equal(fs.readdirSync(path.join(f.root,'intents')).length,1);
  }
  assert.equal(creates,1);assert.equal(uploads,mode==='empty'?2:1);assert.deepEqual(fs.readFileSync(file),content);
 }
});

test('strict receipt rejects a successful part followed by a sparse complete and uploading shell, then resumes by available hash',async t=>{
 const hash='a9993e364706816aba3e25717850c26c9cd0d89d';
 let available=false,uploads=0,complete=0;
 const f=fixture(t,async(url,init)=>{
  const endpoint=String(url).split('/').pop(),body=typeof init?.body==='string'?JSON.parse(init.body):{};
  if(endpoint==='list')return Response.json({items:body.parent_file_id==='root'?[{file_id:'folder',name:'test',type:'folder'}]:[]});
  if(endpoint==='create')return Response.json({file_id:'file',upload_id:'upload',part_info_list:[{part_number:1,upload_url:'https://test.aliyuncs.com/upload'}]});
  if(endpoint==='upload'){
   for await(const _ of init!.body as unknown as AsyncIterable<Buffer>){/* consume */}
   uploads++;return new Response('',{status:200});
  }
  if(endpoint==='complete'){complete++;return Response.json({file_id:'file',size:3});}
  if(endpoint==='get')return Response.json({drive_id:'test',parent_file_id:'folder',type:'file',name:'receipt',file_id:'file',size:available?3:0,
    status:available?'available':'uploading',content_hash:hash,content_hash_name:'sha1'});
  if(endpoint==='listUploadedParts')return Response.json({file_id:'file',upload_id:'upload',uploaded_parts:[]});
  throw Error('unexpected '+endpoint);
 });
 const source=path.join(f.root,'source');fs.writeFileSync(source,'abc');
 await assert.rejects(f.reader.putImmutable(source,'/test/receipt',true),/commit_pending/);
 assert.equal(f.reader.fileId('/test/receipt'),undefined);assert.equal(fs.readdirSync(path.join(f.root,'intents')).length,1);
 available=true;await f.reader.putImmutable(source,'/test/receipt',true);
 await f.reader.assertPresent('/test/receipt',3,'file');
 assert.equal(uploads,1);assert.equal(complete,1);assert.equal(fs.readdirSync(path.join(f.root,'intents')).length,0);
});
test('a deduplicated create with no PUT URL must resolve the journaled available object',async t=>{
 for(const matching of [true,false]){
  const f=fixture(t,async(url,init)=>{
   const endpoint=String(url).split('/').pop(),body=typeof init?.body==='string'?JSON.parse(init.body):{};
   if(endpoint==='list')return Response.json({items:body.parent_file_id==='root'?[{file_id:'folder',name:'test',type:'folder'}]:[]});
   if(endpoint==='create')return Response.json({file_id:'file',upload_id:'upload',rapid_upload:true});
   if(endpoint==='get')return Response.json({drive_id:'test',parent_file_id:'folder',type:'file',name:'receipt',file_id:'file',size:3,
    status:'available',content_hash:matching?'a9993e364706816aba3e25717850c26c9cd0d89d':'wrong',content_hash_name:'sha1'});
   throw Error('unexpected '+endpoint);
  });
  const file=path.join(f.root,'source');fs.writeFileSync(file,'abc');
  const put=f.reader.putImmutable(file,'/test/receipt',true);
  if(matching){await put;assert.equal(f.reader.fileId('/test/receipt'),'file');}
  else await assert.rejects(put,/resume_identity/);
 }
});

test('one complete chunk prefix listing per owner, fresh leaf checks and no cached ambiguous prefix',async t=>{
 let prefixes=0,leaves=0;
 const folder=(name:string,id:string)=>({name,file_id:id,type:'folder'});
 const f=fixture(t,(async (url,init)=>{
   assert.ok(String(url).endsWith('/list'));
   const {parent_file_id:parent,marker}=JSON.parse(String(init!.body));
   if(parent==='root')return Response.json({items:[folder('test','base')]});
   if(parent==='base')return Response.json({items:[folder('owner1','1'),folder('owner2','2')]});
   if(parent==='1'||parent==='2')return Response.json({items:[folder('chunks',parent+'-chunks')]});
   if(parent.endsWith('-chunks')){
     prefixes++;
     return marker?Response.json({items:[folder('bb',parent+'-bb'),folder('cc','duplicate')]})
      :Response.json({items:[folder('aa',parent+'-aa'),folder('cc','conflict')],next_marker:'2'});
   }
   leaves++;
   return Response.json({items:[{name:'object',file_id:parent+'-file',type:'file',status:'available',size:3}]});
 }) as typeof fetch);
 const source=path.join(f.root,'file');fs.writeFileSync(source,'abc');
 for (const owner of [1,2]){
   for(const shard of ['aa','bb','aa']){
     const dest='/test/owner'+owner+'/chunks/'+shard+'/object';
     await f.reader.putImmutable(source,dest);
     assert.equal(f.reader.fileId(dest),owner+'-chunks-'+shard+'-file');
   }
 }
 assert.equal(prefixes,4);assert.equal(leaves,6);
 await assert.rejects(f.reader.putImmutable(source,'/test/owner1/chunks/cc/object'),/ambiguous/);
 assert.equal(prefixes,6);assert.equal(leaves,6);
});
test('a transient background lookup retries once with pacing, uncertain create is not replayed',async t=>{
 let reads=0,writes=0;
 const f=fixture(t,(async (url,init)=>{
   if(String(url).endsWith('/getDownloadUrl')){
     if(++reads===1 || reads>2)throw new TypeError('offline');
     return Response.json({url:'https://test.aliyuncs.com/object',size:12});
   }
   if(String(url).endsWith('/list')){
     const root=JSON.parse(String(init!.body)).parent_file_id==='root';
     return Response.json({items:root?[{name:'test',file_id:'base',type:'folder'}]:[]});
   }
   writes++;throw new TypeError('lost receipt');
 }) as typeof fetch);
 await f.reader.assertPresent('/test/file',12,'known');
 assert.equal(reads,2);assert.deepEqual(f.waits,[1000]);
 await assert.rejects(f.reader.assertPresent('/test/file',12,'other'),/storage_cloud_api_network/);
 assert.equal(reads,4);
 const source=path.join(f.root,'source');fs.writeFileSync(source,'data');
 await assert.rejects(f.reader.putImmutable(source,'/test/new',true),/storage_cloud_api_network/);
 assert.equal(writes,1);assert.equal(fs.existsSync(source),true);
});

test('committed generated names use atomic refuse without listing history and resume by checked ID',async t=>{
 const sha1='a9993e364706816aba3e25717850c26c9cd0d89d';
 const history='catalog-20261218T055514139Z';
 const paths=['recovery/'+history+'.json.gz.age','recovery/'+history+'-receipt.json',
   'owner/chunks/aa/'+'a'.repeat(64)+'-'+'e'.repeat(64)+'.gz.age'];
 for(const relative of paths){
  let calls=0,leaves=0,created=0,gets=0,uploads=0;
  const names=relative.split('/'),name=names.pop()!,parent=names.at(-1)!;
  const f=fixture(t,async(url,init)=>{
   calls++;
   const endpoint=String(url).split('/').pop(),body=typeof init?.body==='string'?JSON.parse(init.body):{};
   if(endpoint==='list'){
    if(body.parent_file_id===parent){leaves++;throw Error('history scanned');}
    const child=body.parent_file_id==='root'?'test':names[names.indexOf(body.parent_file_id)+1];
    return Response.json({items:[{file_id:child,name:child,type:'folder'}]});
   }
   if(endpoint==='create'){
    created++;assert.equal(body.check_name_mode,'refuse');assert.equal(body.parent_file_id,parent);assert.equal(body.name,name);
    return Response.json({file_id:'file',upload_id:'upload',part_info_list:[{part_number:1,upload_url:'https://test.aliyuncs.com/upload'}]});
   }
   if(endpoint==='upload'){for await(const _ of init!.body as unknown as AsyncIterable<Buffer>){/* consume */}uploads++;return new Response('');}
   if(endpoint==='complete')throw Error('lost completion receipt');
   if(endpoint==='get'){
    gets++;return Response.json({drive_id:'test',parent_file_id:parent,name,file_id:'file',type:'file',size:3,status:'available',content_hash_name:'sha1',content_hash:sha1});
   }
   throw Error('unexpected '+endpoint);
  });
  const local=path.join(f.root,'source'),remote='/test/'+relative;
  fs.writeFileSync(local,'abc');
  await assert.rejects(f.reader.putImmutable(local,remote,true),/storage_cloud_api_network/);
  assert.equal(f.reader.fileId(remote),undefined);
  await f.reader.putImmutable(local,remote,true);
  await f.reader.assertPresent(remote,3,'file');
  assert.equal(calls,names.length+5);
  assert.deepEqual([leaves,created,uploads,gets],[0,1,1,1]);assert.ok(f.waits.every(ms=>ms>=1000));
  assert.equal(fs.readdirSync(path.join(f.root,'intents')).length,0);
 }
});

test('an uncertain generated create reconciles all pages, never deletes or takes an unverified object',async t=>{
 const name='catalog-20261218T055514139Z-receipt.json',remote='/test/recovery/'+name;
 for(const which of ['ambiguous','hash','partial','moved','existing','available']){
  let creates=0,pages=0,unexpected=0;
  const f=fixture(t,async(url,init)=>{
   const endpoint=String(url).split('/').pop(),body=typeof init?.body==='string'?JSON.parse(init.body):{};
   if(endpoint==='list'){
    if(body.parent_file_id!=='recovery'){
     const dir=body.parent_file_id==='root'?'test':'recovery';
     return Response.json({items:[{file_id:dir,type:'folder',name:dir}]});
    }
    pages++;
    const found={file_id:'same',name,type:'file',size:3,status:which==='partial'?'uploading':'available',
      content_hash_name:'sha1',content_hash:which==='hash'?'wrong':'a9993e364706816aba3e25717850c26c9cd0d89d'};
    if(!body.marker)return Response.json({items:which==='ambiguous'?[{...found,file_id:'other'}]:[],next_marker:'last'});
    return Response.json({items:[found]});
   }
   if(endpoint==='create'){
    creates++;
    if(which==='existing'||which==='moved')return Response.json({file_id:'wrong',upload_id:'wrong',
     exist:which==='existing',parent_file_id:which==='moved'?'other':'recovery'});
    return new Response('',{status:409});
   }
   unexpected++;throw Error('unwanted mutation');
  });
  const file=path.join(f.root,'source');fs.writeFileSync(file,'abc');
  const put=()=>f.reader.putImmutable(file,remote,true);
  await assert.rejects(put(),/http_409|create_identity/);
  assert.equal(f.reader.fileId(remote),undefined);
  if(which==='moved'||which==='existing'){assert.equal(unexpected,0);continue;}
  if(which==='available'){await put();assert.equal(f.reader.fileId(remote),'same');}
  else {
   await assert.rejects(put(),/ambiguous|existing_mismatch|requires_reconciliation/);
   assert.equal(f.reader.fileId(remote),undefined);
   assert.equal(fs.readdirSync(path.join(f.root,'intents')).length,1);
  }
  assert.deepEqual([creates,pages,unexpected],[1,2,0]);
 }
});
