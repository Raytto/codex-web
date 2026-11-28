import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnClaude, stopClaude, claudeCommand, claudeExecutable, type ClaudeRuntime } from './claude-runtime.js';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { ClaudeAccount, ClaudeAccountsState, ClaudeLogin, ClaudeAccountRequest, ClaudeAccountResult } from './claude-account-types.js';
import type { AgentOptions } from './model-options.js';
import { ClaudeUsageService } from './claude-usage.js';
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
type Entry=Omit<ClaudeAccount,'active'|'authenticated'>;
type Registry={version:1;activeAccountId:string|null;accounts:Entry[]};
type Login=ClaudeLogin & {child:ChildProcessWithoutNullStreams|null;home:string;output:string;timer:NodeJS.Timeout;checking:boolean};
const live=(l:ClaudeLogin)=>l.status==='starting'||l.status==='waiting';
export class ClaudeAccountManager {
 private usage = new ClaudeUsageService();
 private logins=new Map<string,Login>(); private closed=false; private statusReads=new Map<string,Promise<{authenticated:boolean;email:string|null}>>();
 constructor(private options:{root:string;assertSwitchAllowed():void}) { fs.mkdirSync(options.root,{recursive:true,mode:0o700}); fs.chmodSync(options.root,0o700); }
 private runtimeAvailable():boolean { try { const launcher=process.env.CODEX_WEB_CLAUDE_LAUNCHER; return Boolean(launcher && path.isAbsolute(launcher) && fs.existsSync(launcher) && fs.existsSync(claudeExecutable(this.options.root))); } catch { return false; } }
 private registry():Registry { try{return JSON.parse(fs.readFileSync(path.join(this.options.root,'index.json'),'utf8')) as Registry;}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return{version:1,activeAccountId:null,accounts:[]};throw new Error('Claude 账号登记无法读取');} }
 private write(r:Registry):void {const p=path.join(this.options.root,'index.json'),t=p+'.'+randomUUID();fs.writeFileSync(t,JSON.stringify(r),{mode:0o600});fs.renameSync(t,p);}
 private runtime(id:string):ClaudeRuntime {if(!UUID.test(id))throw new Error('Claude 账号标识无效');return{home:path.join(this.options.root,'profiles',id),accountId:id,executable:claudeExecutable(this.options.root)};}
 private status(runtime:ClaudeRuntime):Promise<{authenticated:boolean;email:string|null}> {
  const pending=this.statusReads.get(runtime.home);if(pending)return pending;
  const read=this.readStatus(runtime).finally(()=>this.statusReads.delete(runtime.home));this.statusReads.set(runtime.home,read);return read;
 }
 private async readStatus(runtime:ClaudeRuntime):Promise<{authenticated:boolean;email:string|null}> {
  const result=await claudeCommand(['auth','status'],{runtime,cwd:runtime.home});
  let value:Record<string,unknown>;try{value=JSON.parse(result.stdout);}catch{throw new Error('Claude 状态未确认，请检查日本出口后刷新。');}
  return{authenticated:result.code===0&&value.loggedIn===true&&value.authMethod==='claude.ai',email:typeof value.email==='string'?value.email:null};
 }
 async listAccounts():Promise<ClaudeAccountsState> {
  const registry=this.registry(),available=this.runtimeAvailable(); let incomplete=false;
  const accounts:ClaudeAccount[]=[];
  for(const entry of registry.accounts){let authenticated=false;try{if(available)authenticated=(await this.status(this.runtime(entry.id))).authenticated;}catch{incomplete=true;}accounts.push({...entry,active:entry.id===registry.activeAccountId,authenticated});}
  return{accounts,activeAccountId:registry.activeAccountId,runtimeAvailable:available,loginAvailable:available,error:!available?'此节点尚未安装经校验的 Claude Code 运行程序。':incomplete?'账号状态待确认；请检查日本出口并刷新。':undefined};
 }
 async getActiveRuntime():Promise<ClaudeRuntime|null>{const r=this.registry();if(!r.activeAccountId||!r.accounts.some(a=>a.id===r.activeAccountId))return null;const runtime=this.runtime(r.activeAccountId);return (await this.status(runtime)).authenticated&&this.registry().activeAccountId===runtime.accountId?runtime:null;}
 async getModelCatalog():Promise<AgentOptions|null>{
  const aliases=(process.env.CODEX_WEB_CLAUDE_MODELS||'').split(',').map(s=>s.trim()).filter(Boolean);
  const effort=process.env.CODEX_WEB_CLAUDE_DEFAULT_EFFORT||'';
  if(!aliases.length||aliases.some(s=>!['sonnet','opus','haiku'].includes(s))||!['low','medium','high'].includes(effort)||!await this.getActiveRuntime())return null;
  return {models:[...new Set(aliases)].map(id=>({id:'claude:'+id,label:'Claude '+id[0].toUpperCase()+id.slice(1),engineId:'claude' as const,providerLabel:'Claude Code',description:'官方 CLI 别名；实际权限由账号决定',reasoningEfforts:['low','medium','high'],defaultReasoningEffort:effort})),reasoningEfforts:['low','medium','high'].map(id=>({id,label:id})),defaults:{model:'claude:'+aliases[0],reasoningEffort:effort}};
 }
 private view(l:Login):ClaudeLogin {const {child:_child,home:_home,output:_output,timer:_timer,checking:_checking,...view}=l;return view;}
 private login(id:string|undefined):Login {if(!id||!UUID.test(id)||!this.logins.has(id))throw new Error('Claude 登录验证不存在或已过期');return this.logins.get(id)!;}
 private cancel(l:Login,message='已取消 Claude 登录'):void{if(!live(l))return;l.status='cancelled';l.requiresCode=false;l.verificationUrl=null;l.message=message;clearTimeout(l.timer);if(l.child)stopClaude(l.child);else fs.rmSync(l.home,{recursive:true,force:true});}
 private fail(l:Login):void{if(!live(l))return;this.cancel(l,'Claude 登录未完成；请确认官方授权及日本出口后重试。');l.status='failed';}
 private async finish(l:Login):Promise<void>{if(!live(l)||l.checking)return;l.checking=true;try{
   const status=await this.status({...this.runtime(l.id),home:l.home});if(!status.authenticated){this.fail(l);return;}
   if(!live(l)||this.closed)return;
   const r=this.registry();if(r.accounts.length>=20)throw new Error('账号数量已满');
   const id=randomUUID(),home=this.runtime(id).home;fs.mkdirSync(path.dirname(home),{recursive:true,mode:0o700});fs.renameSync(l.home,home);
   r.accounts.push({id,label:l.label,email:status.email,createdAt:new Date().toISOString(),lastUsedAt:null});
   if(!r.activeAccountId){try{this.options.assertSwitchAllowed();r.activeAccountId=id;}catch{/* save without activation */}}
   this.write(r);l.status='completed';l.accountId=id;l.verificationUrl=null;l.requiresCode=false;l.message='Claude 官方登录已保存。';clearTimeout(l.timer);
  }catch{this.fail(l);}finally{l.checking=false;}}
 async handle(request:ClaudeAccountRequest):Promise<ClaudeAccountResult>{
  if(this.closed)throw new Error('Claude 账号管理正在停止');
  if(request.action==='list')return{state:await this.listAccounts()};
  if(request.action==='catalog')return{catalog:await this.getModelCatalog()};
  if(request.action==='usage'){
   const r=this.registry(),entry=r.accounts.find(a=>a.id===r.activeAccountId);
   const usage=await this.usage.get(entry?{id:entry.id,label:entry.label,runtime:this.runtime(entry.id)}:null,request.refresh===true);
   // A switch or deletion during the request must not show the previous account.
   if(this.registry().activeAccountId!==r.activeAccountId)return{usage:{accountId:null,accountLabel:null,state:'unavailable',windows:[],updatedAt:null,checkedAt:usage.checkedAt,retryAt:null,error:'Claude 账号已切换，请刷新用量。'}};
   return{usage};
  }
  if(request.action==='login_start'){
   if([...this.logins.values()].some(l=>live(l)))throw new Error('请先完成或取消当前 Claude 登录');
   if(!this.runtimeAvailable())throw new Error('Claude Code 受管程序尚未安装');
   const id=randomUUID(),home=path.join(this.options.root,'logins',id);fs.mkdirSync(home,{recursive:true,mode:0o700});fs.mkdirSync(path.join(home,'.claude'),{mode:0o700});
   const l:Login={id,home,label:(request.label??'Claude Code 账号').replace(/[\x00-\x1f]/g,'').trim().slice(0,60)||'Claude Code 账号',status:'starting',verificationUrl:null,requiresCode:false,message:'正在验证日本出口并准备官方登录',accountId:null,createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+900_000).toISOString(),child:null,output:'',checking:false,timer:setTimeout(()=>this.cancel(l,'Claude 登录已过期'),900_000)};
   this.logins.set(id,l);
   // Official auth command supports the manual code flow, without starting an Agent session.
   let child:ChildProcessWithoutNullStreams;
   // The boundary permits the isolated profile itself, but rejects project paths inside the credential store.
   try{child=l.child=spawnClaude(['auth','login','--claudeai'],{runtime:{...this.runtime(id),home},cwd:home,terminal:true,env:{TERM:'xterm-256color'}});}catch{this.fail(l);return{login:this.view(l)};}
   const output=(data:Buffer)=>{if(!live(l))return;l.output=(l.output+data.toString().replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g,'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'')).slice(-32000);
    const urls=l.output.match(/https:\/\/[^\s<>"\x00-\x20\x7f]+/g)??[];
    for(const raw of urls){try{const u=new URL(raw);if(['claude.ai','claude.com','console.anthropic.com','platform.claude.com'].includes(u.hostname)&&!u.username&&!u.password&&(!u.port||u.port==='443')&&u.pathname.includes('oauth')&&u.searchParams.get('code_challenge')&&u.searchParams.get('state')){l.verificationUrl=u.toString();l.status='waiting';l.requiresCode=/Paste code here|Paste.*authorization code/i.test(l.output);l.message='请在官方页面授权，将一次性授权码填回本页。';}}catch{/* split terminal URL */}}
    if(l.verificationUrl&&/Paste code here|Paste.*authorization code/i.test(l.output))l.requiresCode=true;
   };
   child.stdout.on('data',output);child.stderr.on('data',output);child.once('error',()=>this.fail(l));child.once('close',()=>{l.child=null;if(live(l))void this.finish(l);else if(l.status!=='completed')fs.rmSync(l.home,{recursive:true,force:true});});
   return{login:this.view(l)};
  }
  if(request.action.startsWith('login_')){const l=this.login(request.loginId);if(request.action==='login_cancel')this.cancel(l);
   if(request.action==='login_code'){const code=request.code?.trim();if(!live(l)||!l.requiresCode||!l.child||!code||code.length>4096||/[\r\n\0]/.test(code))throw new Error('此登录当前不接受授权码');l.child.stdin.write(code+'\r');l.requiresCode=false;l.message='正在核验官方授权结果';}
   return{login:this.view(l)};
  }
  this.options.assertSwitchAllowed();const id=request.accountId;if(!id||!UUID.test(id))throw new Error('Claude 账号标识无效');const r=this.registry();if(!r.accounts.some(a=>a.id===id))throw new Error('Claude 账号不存在');
  if(request.action==='activate'){if(!(await this.status(this.runtime(id))).authenticated)throw new Error('Claude 官方登录未通过');this.options.assertSwitchAllowed();const current=this.registry();if(!current.accounts.some(a=>a.id===id))throw new Error('Claude 账号已移除');current.activeAccountId=id;this.write(current);}
  else if(request.action==='delete'){if(this.statusReads.has(this.runtime(id).home)||this.usage.busy(id))throw new Error('正在核验此账号，请稍后再退出');r.accounts=r.accounts.filter(a=>a.id!==id);if(r.activeAccountId===id)r.activeAccountId=null;this.write(r);this.usage.forget(id);fs.rmSync(this.runtime(id).home,{recursive:true,force:true});}
  else throw new Error('Claude 账号操作无效');
  return{state:await this.listAccounts()};
 }
 close():void{this.closed=true;for(const l of this.logins.values()){this.cancel(l);clearTimeout(l.timer);}}
}
