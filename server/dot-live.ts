import {LivePacing,liveModel} from "./live-pacing.js";
import { VoicePlaybackEvidence } from './voice-playback.js';
import { formatConversationVoiceContext, VOICE_CONTEXT_DATA_PREFIX } from './voice-startup-context.js';
import { VoiceMediaFence } from './voice-media-fence.js';
import { VoiceCallerFloor } from './voice-caller-floor.js';
import { VoiceBargeIn } from './voice-barge-in.js';
import { VOICE_PROTOCOL_VERSION, VOICE_REFRESH_MESSAGE, isPhysicalRecoveryReason } from '../src/voice-protocol.js';
import { VoiceTranscripts } from './voice-transcripts.js';
import { ConversationVoiceScope, CONVERSATION_VOICE_INSTRUCTIONS, CONVERSATION_VOICE_INTERRUPTION_INSTRUCTIONS, CONVERSATION_VOICE_IDENTIFIER_INSTRUCTIONS, type VoiceHooks } from './conversation-voice.js';
import { voiceIdentifierSpeechReference } from './voice-identifier-speech.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { contextTokens as contextEncoding } from './context-tokens.js';
import type { Server, Agent } from 'node:http';
import WebSocket, { WebSocketServer } from 'ws';
import { probeOpenAIConnect } from './codex-egress.js';
import { selectVoiceEgress, voiceProxyUrl, voiceProxyAgent, VoiceProxyError } from './voice-egress.js';
import { DotError, DotStore } from './dot-store.js';
import type { AppConfig } from './config.js';
import type { SessionRow } from './db.js';
export function liveConfigured(env = process.env): boolean {
    try {
        const url = new URL(env.CODEX_WEB_LIVE_ENDPOINT || '');
        return env.CODEX_WEB_LIVE_ENABLED === 'true' && Boolean(env.CODEX_WEB_LIVE_MODEL?.trim()) && url.protocol === 'wss:' && !url.username && !url.password && !url.search && !url.hash && Boolean(env.CODEX_WEB_LIVE_API_KEY_FILE && path.isAbsolute(env.CODEX_WEB_LIVE_API_KEY_FILE) && fs.statSync(env.CODEX_WEB_LIVE_API_KEY_FILE).isFile());
    } catch { return false; }
}
const uuid = () => crypto.randomUUID();
function liveContext(content:string) {
    // Live append events accept at most 500 tokens. Character counts are not
    // token bounds for multilingual results; leave room below the documented cap.
    while(contextEncoding.encode(content).length>480)content=content.slice(0,Math.floor(content.length*.85));
    return content;
}
const RECOVERY_INSTRUCTIONS = 'Connection recovery: 旧会话及历史只作背景；物理重连后等待本次新的麦克风输入，不重播旧回答、不重派已接收的后台工作。自然对话中短附和或无关声音不是新意图，误停后自然接续未完的话。倾听短回应可以轻声重叠，不抢走用户话轮。停止声音不等于取消任务；显式停止后等待新要求。';
const INSTRUCTIONS = `你是 PP Dot，中文长期事务总管的语音界面。简短自然地交谈。不能声称尚未核实的任务已完成。Backchannel policy: 长讲话中从早期开始，在自然思路边界给少量、可闻、简短的嗯或嗯嗯，继续听，不抢话、不按定时器反应；用户表示还没说完时，思考停顿不代表交出话轮，只给非语言倾听声，等明确交接再作实质回答；明确要求完全安静时保持安静；不将嗯或好视为破坏性授权。Interruption policy: 对真实新要求、更正和先别说及时让出话轮；短附和、咳嗽、背景声音和思考停顿不等于新要求，误停后接续未完的话，不从头重播。先别说只停止播报，等待新要求。Delegation policy: Backend tools: 总管 Codex 可维护有来源的记忆台账，派发、补充、取消本人项目及节点任务。Generate <|SpawnThinking|> when 用户提出实际工作、记住、纠正、查询任务、改变要求或取消。Do not generate <|SpawnThinking|> when 普通问候或简短澄清。后台返回实际accepted/queued/steered回执之前不能声称已交Agent；只有文件名不代表看过图片，必须引用原Agent有来源的分析。后台结果返回前不要编造进展；挂断不取消已派任务。`;
type Ticket = {
    session: SessionRow;
    expires: number;
    takeover: boolean;
    conversationId: string;
    dialogueId: string;
};
export class DotLiveGateway {
    hooks?: VoiceHooks;
    readonly limits = { contextRatio: 0.7, maxDurationMs: 20 * 60000 };
    private tickets = new Map<string, Ticket>();
    private calls = new Map<string, DotCall>();
    readonly allCalls = new Set<DotCall>();
    private wss = new WebSocketServer({ noServer: true, maxPayload: 70000, handleProtocols: p => p.has('pp-dot') ? 'pp-dot' : false });
    constructor(readonly store: DotStore, readonly config: AppConfig, readonly changed: (cid: string) => void) { for(const table of ['dot_calls','conversation_voice_calls']) store.sql.prepare(`UPDATE ${table} SET state='interrupted',closed_at=? WHERE closed_at IS NULL`).run(new Date().toISOString()); }
    scope(session: SessionRow, cid?: string) {
        this.store.owner(session.user_id);
        const id=cid??this.store.session(session.user_id)?.conversation_id;
        if(!id)throw new DotError(409,'请先打开会话。');
        const hooks=this.hooks??{eligibility:()=>null,selection:()=>this.store.coordinatorSelection(session.user_id),steer:async()=>({mode:'queued_next_turn',message:'已进入原会话队列。'}),cancel:()=>false,changed:this.changed};
        return new ConversationVoiceScope(this.store,session.user_id,id,hooks);
    }
    availability(session:SessionRow,cid:string) {
        try { const scope=this.scope(session,cid); if(!liveConfigured())return {available:false,reason:'语音服务未配置。'};
            const active=this.calls.get(session.user_id);return {available:true,conversationId:cid,title:scope.validate().title,isDot:scope.dot,activeConversationId:active?.scope.cid??null};
        }catch(e){return {available:false,reason:e instanceof DotError?e.message:'此会话暂不可通话。'};}
    }
    ticket(session: SessionRow, takeover: boolean, cid?:string, protocolVersion?:unknown, dialogueId?:unknown) {
        const scope=this.scope(session,cid);
        // Old open tabs send ordinary interruptions as resync. Reject before
        // allocating a ticket, taking over a call, or starting a paid session.
        if(protocolVersion!==VOICE_PROTOCOL_VERSION)throw new DotError(409,VOICE_REFRESH_MESSAGE);
        if(dialogueId!==undefined&&(typeof dialogueId!=='string'||!/^[-0-9a-f]{36}$/i.test(dialogueId)))throw new DotError(400,'通话标识无效，请重新开始通话。');
        const active=this.calls.get(session.user_id);
        const dialogue=crypto.createHash('sha256').update(session.user_id+':'+scope.cid+':'+(dialogueId??uuid())).digest('hex');
        if(active&&!active.closing&&!takeover&&!active.sameDialogue(session,scope.cid,dialogue))throw new DotError(409,'另一端正在通话。请明确接管后重试。');
        if(!liveConfigured())throw new DotError(503,'语音服务未配置。');
        for(const [k,v] of this.tickets)if(v.expires<Date.now())this.tickets.delete(k);
        const token=crypto.randomBytes(24).toString('base64url');
        this.tickets.set(token,{session,expires:Date.now()+30000,takeover,conversationId:scope.cid,dialogueId:dialogue});
        return {ticket:token,path:`${this.config.basePath}/api/dot/live`,expiresIn:30,conversationId:scope.cid,protocolVersion:VOICE_PROTOCOL_VERSION};
    }
    attach(server: Server) { server.on('upgrade', (req, socket, head) => { if (req.url?.split('?')[0] !== `${this.config.basePath}/api/dot/live`)
        return; const protocols = String(req.headers['sec-websocket-protocol'] ?? '').split(',').map(s => s.trim()); const token = protocols.find(s => s !== 'pp-dot') ?? '', ticket = this.tickets.get(token); this.tickets.delete(token); let origin = false; try {
        origin = req.headers.origin === new URL(this.config.publicBaseUrl).origin;
    }
    catch { } if (!ticket || ticket.expires < Date.now() || !origin || !this.store.db.getSession(ticket.session.token_hash)) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        return;
    } try{this.scope(ticket.session,ticket.conversationId);}catch{socket.end('HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n');return;} const old = this.calls.get(ticket.session.user_id); if (old && !old.closing && !ticket.takeover && !old.sameDialogue(ticket.session,ticket.conversationId,ticket.dialogueId)) {
        socket.end('HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n');
        return;
    } this.wss.handleUpgrade(req, socket, head, ws => { const call = new DotCall(this, ticket.session, ws, ticket.conversationId, ticket.dialogueId); this.allCalls.add(call); this.calls.set(ticket.session.user_id, call); void (async () => { if (old)
        await old.close('taken_over'); await call.start(); })().catch(() => void call.close('connection_failed')); ws.on('close', () => { void call.close('browser_disconnected').finally(()=>{if(this.calls.get(ticket.session.user_id)===call)this.calls.delete(ticket.session.user_id);}); }); }); }); }
    async close() { await Promise.all([...this.allCalls].map(c => c.close('server_shutdown'))); this.wss.close(); }
}
export class DotCall {
    readonly scope: ConversationVoiceScope;
    private seenEvents=new Set<string>();
    private delegating=Promise.resolve();
    private upstream?: WebSocket;
    private sideband?: WebSocket;
    private sidebandRetry?: NodeJS.Timeout;
    private playbackEvidence=new VoicePlaybackEvidence();
    private playbackDigest="";
    private attachPlayback?: (sessionId:string)=>void;
    private agent?: ReturnType<typeof voiceProxyAgent>;
    private callId = '';
    private started = false;
    private ended = false;
    private rotating = false;
    private finalized = false;
    private muted = false;
    private suppressed = false;
    private localBlocked = false;
    private waitForSpeech = false;
    private interruptionReason = '';
    private fence?: VoiceMediaFence;
    private inputHeld = false;
    private inputFrames: {audio:string;seq:number}[] = [];
    private maxInputFrames = 0;
    private trimmedSilenceFrames = 0;
    private lastForwardedSeq=-1;
    private speechEndSeq=-1;
    private lastAudioAt=0;
    private inputTimer?: NodeJS.Timeout;
    private outputTimer?: NodeJS.Timeout;
    private diagnosticCount = 0;
    private latestInputAt = 0;
    private latestOutputAt = 0;
    private lastInput = Date.now();
    private readonly transcripts: VoiceTranscripts;
    private upstreamGeneration = 0;
    private recoveryId = 0;
    private recoveryPending = false;
    private resumeRequested = false;
    private stopping?: Promise<void>;
    private retiring = false;
    private starting = false;
    private speechActive = false;
    private speechChangedAt = 0;
    private inputEpoch = 0;
    private callerFloor = new VoiceCallerFloor();
    private bargeIn = new VoiceBargeIn();
    private bargeCandidateSeen=false;
    private awaitingBargeInput=false;
    private bargeReplyEpoch=-1;
    private bargeStartedAt=0;
    private bargeInputText='';
    private assistantTail='';
    private bargeResumeAnchor='';
    private bargeMode:'ack'|'request'|'unclear'='unclear';
    private recoveryTimes: number[] = [];
    private readonly queuedDelegations=new Set<string>();
    private readonly delegationTimers = new Set<NodeJS.Timeout>();
    private heartbeat?: NodeJS.Timeout;
    private readonly pacing = new LivePacing();
    private readonly model = liveModel(process.env.CODEX_WEB_LIVE_MODEL);
    sameDialogue(session:SessionRow, cid:string, dialogueId:string) {
        return this.session.user_id===session.user_id && this.session.token_hash===session.token_hash
            && this.scope.cid===cid && dialogueId===this.dialogueId;
    }
    private lastCaptureSeq = -1;
    private textTimer?: NodeJS.Timeout;
    private poll?: NodeJS.Timeout;
    private lastSeq = 0;
    private checkpointId = '';
    private delegation: string | null = null;
    private readonly delegationGenerations = new Map<string, number>();
    private audioSeq = 0;
    private played = 0;
    private closePromise?: Promise<void>;
    private birth = Date.now();
    private startupTimer?: NodeJS.Timeout;
    constructor(readonly gateway: DotLiveGateway, readonly session: SessionRow, readonly browser: WebSocket, conversationId?: string, private readonly dialogueId:string=uuid()) { this.scope=gateway.scope(session,conversationId);
        this.transcripts=new VoiceTranscripts(s=>this.scope.record(s.role,s.text,s.source,s.createdAt,s));
        browser.on('message', raw => { try {
        const msg = JSON.parse(raw.toString());
        this.receive(msg);
    }
    catch {
        this.send({ type: 'error', message: '通话输入格式无效。' });
    } }); }
    get closing(){return this.ended;}
    get store() { return this.gateway.store; }
    get user() { return this.session.user_id; }
    send(event: unknown) { if (this.browser.readyState === WebSocket.OPEN) {
        if (this.browser.bufferedAmount > 1000000) {
            void this.close('slow_client');
            return;
        }
        this.browser.send(JSON.stringify(event));
    } }
    up(event: unknown) { if (this.upstream?.readyState === WebSocket.OPEN)
        this.upstream.send(JSON.stringify(event)); }
    async start() {
        if (this.ended || this.starting || this.browser.readyState !== WebSocket.OPEN) return;
        this.starting=true;
        try {
            this.send({ type: 'status', state: this.rotating ? 'reconnecting' : 'connecting', recoveryId:this.recoveryId });
            const signal = AbortSignal.timeout(25000);
            if (!liveConfigured()) throw new DotError(503, '语音服务未完整配置。');
            const explicit = process.env.CODEX_WEB_LIVE_PROXY_URL;
            const egress = explicit ? { proxyUrl: voiceProxyUrl(explicit), kind: 'configured-proxy' } : await selectVoiceEgress(signal);
            if (egress.kind === 'backup') await probeOpenAIConnect(egress.proxyUrl, 10000, signal);
            if (this.ended)
                return;
            const key = fs.readFileSync(process.env.CODEX_WEB_LIVE_API_KEY_FILE || '', 'utf8').trim();
            if (!key)
                throw new DotError(503, '语音服务密钥未配置。');
            this.scope.validate();
            await this.scope.prepareContext();
            if (this.ended) return;
            const checkpoint = this.scope.checkpoint();
            const startupContext = this.scope.dot ? VOICE_CONTEXT_DATA_PREFIX + checkpoint.text : formatConversationVoiceContext(checkpoint.text);
            this.checkpointId = checkpoint.id;
            this.lastSeq = checkpoint.watermark;
            this.callId = uuid();
            const physical = ++this.upstreamGeneration;
            this.stopping=undefined; this.retiring=false; this.lastCaptureSeq=-1;
            this.birth = Date.now();
            this.delegation = null;
            this.delegationGenerations.clear();
            this.finalized = false;
            const agent = voiceProxyAgent(egress.proxyUrl);
            this.agent = agent;
            this.scope.startCall(this.callId,egress.kind,checkpoint.id);
            const ws = new WebSocket(process.env.CODEX_WEB_LIVE_ENDPOINT!, { agent: agent as unknown as Agent, headers: { Authorization: `Bearer ${key}` }, handshakeTimeout: 20000, followRedirects: false });
            this.upstream = ws;
            this.playbackEvidence=new VoicePlaybackEvidence();this.playbackDigest="";
            let sidebandAttempts=0;
            this.attachPlayback=(sessionId:string)=>{
                if(this.ended||this.retiring||physical!==this.upstreamGeneration)return;
                sidebandAttempts++;
                if(!/^[-a-zA-Z0-9_]+$/.test(sessionId))return;
                const side=new WebSocket(`${process.env.CODEX_WEB_LIVE_ENDPOINT!.replace(/\/$/, '')}/${sessionId}/attach`,{agent:agent as unknown as Agent,headers:{Authorization:`Bearer ${key}`},handshakeTimeout:10000,followRedirects:false});
                this.sideband=side;
                side.on('message',raw=>{if(physical!==this.upstreamGeneration||this.ended)return;try{const e=JSON.parse(raw.toString());if(e.type==='session.output_audio.delta'){this.playbackEvidence.reflected(Buffer.from(String(e.delta??''),'base64'),e.start_ms,e.end_ms);this.scheduleFlush();}}catch{/* Missing evidence stays unconfirmed. */}});
                side.on('error',()=>this.diagnostic('playback_evidence_unavailable'));
                side.on('unexpected-response',(_req,res)=>{this.diagnostic('playback_evidence_unavailable',{reason:'http_'+res.statusCode});res.resume();side.terminate();if(res.statusCode===503&&sidebandAttempts<3)this.sidebandRetry=setTimeout(()=>this.attachPlayback?.(sessionId),1500*sidebandAttempts);});
            };
            this.startupTimer = setTimeout(() => { this.send({ type: 'error', message: 'Live 启动超时。' }); void this.close('startup_timeout'); }, 25000);
            ws.on('open', () => { if (this.ended || physical!==this.upstreamGeneration || this.retiring) {
                ws.terminate();
                return;
            } this.up({ type: 'session.start', session: { model: this.model, instructions: (this.scope.dot?INSTRUCTIONS:CONVERSATION_VOICE_INSTRUCTIONS)+"\n"+RECOVERY_INSTRUCTIONS, input: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: startupContext }] }], audio: { format: { type: 'audio/pcm', rate: 24000 }, output: { voice: process.env.CODEX_WEB_LIVE_VOICE || 'marin' } }, delegation: { type: 'client' }, store: false } }); });
            ws.on('message', raw => { try {
                if (physical!==this.upstreamGeneration || ws!==this.upstream) return;
                this.pacing.received(Date.now());
                this.event(JSON.parse(raw.toString()),physical);
            }
            catch {
                this.send({ type: 'error', message: 'Live 事件处理失败；已保留任务与检查点。' });
                void this.close('event_error');
            } });
            ws.on('pong', () => { if(physical===this.upstreamGeneration)this.pacing.received(Date.now(),true); });
            clearInterval(this.heartbeat);
            this.heartbeat=setInterval(()=>{
                if(this.ended||this.retiring||physical!==this.upstreamGeneration||!this.started)return;
                if(ws.readyState!==WebSocket.OPEN)return;
                const action=this.pacing.heartbeat(Date.now());
                if(action==='recover')this.requireRecovery('upstream_unresponsive');
                else if(action==='probe')ws.ping();
            },500);
            ws.on('unexpected-response', (_req, res) => { res.resume(); this.send({ type: 'error', message: `Live 服务拒绝连接（HTTP ${res.statusCode}）。` }); ws.terminate(); });
            ws.on('error', () => { if(physical!==this.upstreamGeneration || this.retiring)return; if(this.started){this.requireRecovery('upstream_disconnected');return;} this.send({ type: 'error', message: 'Live 连接失败；已保留任务和检查点。' }); void this.close('transport_error'); });
            ws.on('close', code => {
                if (physical!==this.upstreamGeneration || this.retiring || this.ended) return;
                this.diagnostic('upstream_close',{reason:String(code)});
                if (this.started) this.requireRecovery('upstream_disconnected');
                else {
                this.send({ type: 'status', state: 'failed' });
                void this.close('upstream_disconnected');
            } });
            if (!this.poll)
                this.poll = setInterval(() => { try {
                    this.tick();
                }
                catch {
                    this.send({ type: 'error', message: '台账同步失败，通话已停止。' });
                    void this.close('state_error');
                } }, 2000);
        }
        catch (e) {
            const message = e instanceof VoiceProxyError ? '主备代理未配置或配置无效，已停止连接。'
                : e instanceof DotError ? e.message : 'Live 代理不可用或服务未配置，已停止连接。';
            this.send({ type: 'error', message });
            await this.close('connection_failed');
        } finally {this.starting=false;}
    }
    private event(e: Record<string, any>, physical=this.upstreamGeneration) {
        if(physical!==this.upstreamGeneration)return;
        if(e.event_id){const key=this.callId+':'+String(e.event_id);if(this.seenEvents.has(key))return;this.seenEvents.add(key);if(this.seenEvents.size>4000)this.seenEvents.delete(this.seenEvents.values().next().value!);}
        if (this.retiring && !['session.closed','session.input_transcript.delta','session.output_transcript.delta','session.usage.updated'].includes(e.type)) return;
        if (e.type === 'session.started') {
            clearTimeout(this.startupTimer);
            if(e.session?.id)this.attachPlayback?.(String(e.session.id));
            this.started = true; this.birth=Date.now();this.speechActive=false;this.lastForwardedSeq=-1;this.speechEndSeq=-1;this.lastAudioAt=Date.now();
            this.callerFloor=new VoiceCallerFloor();
            this.bargeIn=new VoiceBargeIn();this.bargeCandidateSeen=false;this.awaitingBargeInput=false;this.bargeReplyEpoch=-1;
            this.bargeStartedAt=0;this.bargeInputText='';this.assistantTail='';this.bargeResumeAnchor='';this.bargeMode='unclear';
            this.suppressed = false; this.localBlocked=false;this.waitForSpeech=false;this.fence=undefined;this.inputHeld=false; this.recoveryPending=false; this.resumeRequested=false; this.pacing.reset(Date.now());
            this.rotating = false;
            this.store.sql.prepare(`UPDATE ${this.scope.callTable} SET state='active' WHERE id=?`).run(this.callId);
            this.diagnostic('protocol_bound',{protocolVersion:VOICE_PROTOCOL_VERSION});
            this.send({ type: 'status', state: this.muted ? 'muted' : 'listening', callId: this.callId, recoveryId:this.recoveryId });
            for(const pending of this.scope.pendingDelegations?.()??[])this.queueDelegation(pending.id);
            this.outputTimer??=setInterval(()=>this.continueOutput(),200);
            this.inputTimer??=setInterval(()=>this.drainInput(),100);
            this.outputTimer.unref();this.inputTimer.unref();
            if (this.muted)
                this.up({ type: 'session.input_audio.mute' });
        }
        else if(e.type==='session.input_audio.muted'||e.type==='session.input_audio.unmuted'){this.send({type:'input_ack',muted:e.type==='session.input_audio.muted',clientEventId:e.client_event_id});}
        else if(e.type==='session.output_audio.fixture.played' && this.fence && this.fence.fixtureId===e.client_event_id) {
            this.fence.drained=true;this.inputHeld=false;this.continueOutput();
        }
        else if (e.type === 'session.output_audio.delta') {
            if(this.retiring)return;
            let bytes:Buffer=Buffer.from(String(e.delta??''),'base64');
            if(this.fence?.injected){const f=this.fence;bytes=f.consume(bytes);if(bytes.length&&!this.waitForSpeech)f.after.push(bytes);this.continueOutput();return;}
            if (!this.suppressed && bytes.length)
                this.sendAudio(bytes);
        }
        else if (e.type === 'session.input_transcript.delta') {
            if(!this.scope.fragment('user',{...e,presentationVersion:1,dialogueId:this.dialogueId,outputEpoch:this.recoveryId,inputEpoch:this.inputEpoch},this.callId,this.birth))return;
            this.transcripts.add('user',{...e,dialogue_id:this.dialogueId,output_epoch:this.inputEpoch,full_duplex:true},this.callId,this.birth);
            this.lastInput = Date.now();this.latestInputAt=Date.now();
            if(this.bargeCandidateSeen||this.awaitingBargeInput)this.bargeInputText=(this.bargeInputText+String(e.delta??'')).slice(-600);
            if(this.bargeIn.observe(String(e.delta??''))){
                this.send({type:'confirm_barge',callId:this.callId,recoveryId:this.recoveryId});
                this.diagnostic('caller_barge_confirmed');
            }
            if(this.bargeIn.takeAcknowledgment())this.send({type:'release_barge',callId:this.callId,recoveryId:this.recoveryId});
            if(this.callerFloor.observe(String(e.delta??''))==='hold'){
                this.up({type:'session.instructions.append',delegation_id:null,event_id:uuid(),content:'The caller explicitly said they have not finished and want to retain the floor. Until they hand over or finish, produce only sparse, brief nonverbal listening cues such as 嗯 or 嗯嗯. Do not ask a question, interpret, summarize, or start a substantive answer at a thinking pause. Keep listening to every word. This internal update is not a caller request or backend work; do not acknowledge it.'});
                this.diagnostic('caller_floor_held');
                this.send({type:'caller_floor',callId:this.callId,holding:true});
            }
            this.send({ type: 'transcript', callId:this.callId, role: 'user', delta: e.delta });
            this.scheduleFlush();
        }
        else if (e.type === 'session.output_transcript.delta') {
            if(!this.scope.fragment('assistant',{...e,withheld:this.suppressed||this.retiring,presentationVersion:1,dialogueId:this.dialogueId,outputEpoch:this.recoveryId},this.callId,this.birth))return;
            this.latestOutputAt=Date.now();
            if(!this.suppressed)this.assistantTail=(this.assistantTail+String(e.delta??'')).slice(-500);
            this.transcripts.add('assistant',{...e,dialogue_id:this.dialogueId,output_epoch:this.recoveryId},this.callId,this.birth,this.suppressed||this.retiring);
            if(!this.suppressed)this.send({ type: 'transcript', callId:this.callId, role: 'assistant', delta: e.delta });
            this.scheduleFlush();
        }
        else if (e.type === 'session.delegation.created') {
            const id = String(e.delegation?.id ?? '');
            if (!id)
                return;
            this.delegation = id;
            this.delegationGenerations.set(id,physical);
            this.scope.event('voice_delegation_requested',id,JSON.stringify({callId:this.callId,offsetMs:e.offset_ms}));
            this.send({type:'execution',message:'正在准备后台请求'});
            this.queueDelegation(id);
        }
        else if (e.type === 'session.usage.updated') {
            this.store.sql.prepare(`UPDATE ${this.scope.callTable} SET usage_json=? WHERE id=?`).run(JSON.stringify(e.usage ?? {}), this.callId);
            if (!this.retiring && Number(e.context_window?.usage_ratio) >= this.gateway.limits.contextRatio)
                void this.rotate();
        }
        else if (e.type === 'session.closed') {
            this.finalized = true;
            this.store.sql.prepare(`UPDATE ${this.scope.callTable} SET state='closed',usage_json=?,closed_at=? WHERE id=?`).run(JSON.stringify(e.usage ?? {}), new Date().toISOString(), this.callId);
            this.send({ type: 'usage', usage: e.usage, finalized: true });
            this.upstream?.close();
        }
        else if (e.type === 'error' || e.type === 'session.error') {
            const code = String(e.error?.code ?? 'live_error').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 100);
            if (code === 'context_injection_incomplete' && (this.rotating || this.ended)) {
                this.scope.event('live_context_pending', this.callId, JSON.stringify({ code, checkpointId: this.checkpointId }));
                return;
            }
            this.diagnostic('upstream_error',{reason:code});
            if(this.started && code==='input_audio_rate_limit_exceeded'){
                this.send({type:'error',message:'网络拥堵，正在恢复通话。请核对最后一句，未识别的内容需要重说。'});
                this.requireRecovery('upstream_unresponsive');
                return;
            }
            this.send({ type: 'error', message: code === 'credit_balance_exhausted' ? 'OpenAI API 余额不足。' : `Live 服务错误：${code}`, code });
            void this.close('upstream_error');
        }
    }
    private sendAudio(bytes:Buffer){const seq=++this.audioSeq;this.playbackEvidence.sent(seq,bytes,this.recoveryId);this.send({type:'audio',callId:this.callId,recoveryId:this.recoveryId,seq,delta:bytes.toString('base64')});}
    private scheduleFlush() {
        if(this.textTimer)return;
        this.textTimer=setTimeout(()=>{this.textTimer=undefined;this.flush();},1200);
    }
    private flush() {
        try{
            const digest=this.playbackEvidence.digest;
            if(this.callId&&digest!==this.playbackDigest){this.playbackDigest=digest;this.scope.playback(this.callId,this.playbackEvidence.ranges,[...this.playbackEvidence.heardEpochs]);}
            this.transcripts.flush();}catch{this.send({type:'error',message:'会话状态已变化，语音未继续写入。'});}
    }
    private queueDelegation(id:string) {
        if(this.queuedDelegations.has(id))return;
        this.queuedDelegations.add(id);
        const attempt=()=>{
            this.delegationTimers.delete(timer);
            if(this.ended)return;
            if(this.retiring||this.recoveryPending||this.speechActive||this.lastForwardedSeq<this.speechEndSeq||(this.lastAudioAt>0&&!this.muted&&Date.now()-this.lastAudioAt>1000)||Date.now()-this.speechChangedAt<3500||Date.now()-this.latestInputAt<1500){
                timer=setTimeout(attempt,500);this.delegationTimers.add(timer);return;
            }
            this.delegating=this.delegating.then(async()=>{
                if(this.ended)return;
                if(this.retiring||this.recoveryPending||this.speechActive){timer=setTimeout(attempt,500);this.delegationTimers.add(timer);return;}
                this.flush();
                const physical=this.upstreamGeneration,begin=Date.now(),outcome=await this.scope.delegate(id);
                this.diagnostic('delegation_resolved',{elapsedMs:Date.now()-begin,reason:outcome.mode});
                this.scope.event('voice_delegation_resolved',id,JSON.stringify(outcome));
                this.queuedDelegations.delete(id);
                if(this.ended||this.retiring||physical!==this.upstreamGeneration)return;
                // A request from a previous physical session has no delegation ID
                // in this one. The real receipt is quiet general context instead.
                const accepted=['queued_next_turn','delivered'].includes(outcome.mode);
                const conversationOnly=outcome.mode==='conversation_only',direct=conversationOnly||outcome.mode==='prepared_context';
                this.up({type:(accepted||direct)&&!this.waitForSpeech&&!this.muted?'session.commentary.append':'session.thinking.append',delegation_id:this.delegationGenerations.get(id)===this.upstreamGeneration?id:null,content:liveContext(JSON.stringify(outcome)+(conversationOnly?'\nNo backend request was sent: the caller explicitly asked for conversation without new background work. Answer the latest spoken request directly; do not announce a queue or claim any file/save/task action completed. If it cannot be answered without work, briefly clarify that need. Existing accepted work is unaffected. Only a newer explicit work request permits delegation. Do not acknowledge this control message. '+CONVERSATION_VOICE_IDENTIFIER_INSTRUCTIONS:direct?'\nNo backend request was sent: this question is about the briefing already supplied at startup. Answer from it now, state its limits rather than claiming complete original history, and give a short grounded recap. Only explicit fresh retrieval or missing essential facts needs another lookup. '+CONVERSATION_VOICE_IDENTIFIER_INSTRUCTIONS:accepted?'\nApplication receipt only, not a completed result. If you have not acknowledged it yet, briefly tell the caller it was received and is still pending. Do not repeat an acknowledgment or invent progress.':'')),event_id:uuid()});
                this.send({type:'execution',...outcome});
            }).catch(()=>{this.queuedDelegations.delete(id);this.send({type:'error',message:'本次语音工作未确认送达。请查看原会话状态；没有自动重派。'});});
        };
        let timer=setTimeout(attempt,1300);this.delegationTimers.add(timer);
    }
    private diagnostic(phase:string, values:Record<string,unknown>={}) {
        if(this.diagnosticCount++>=120&&!['upstream_error','call_close','upstream_close','protocol_bound','physical_recovery'].includes(phase))return;
        const safe:Record<string,unknown>={phase,callId:this.callId,recoveryId:this.recoveryId,at:Date.now()};
        if(phase==='protocol_bound')safe.model=this.model;
        for(const key of ['reason','rttMs','queuedMs','contextState','visibility','source','protocolVersion','inputFrames','maxInputFrames','trimmedSilenceFrames','audioAtMs','elapsedMs','inputEpoch']) {
            const v=values[key];if(typeof v==='number'&&Number.isFinite(v))safe[key]=Math.round(v);
            else if(typeof v==='string')safe[key]=v.replace(/[^a-zA-Z0-9_-]/g,'').slice(0,64);
        }
        this.scope.event('voice_diagnostic',uuid(),JSON.stringify(safe));
    }
    private interrupt(id:number,reason:string) {
        if(!Number.isSafeInteger(id)||id<=this.recoveryId||this.ended)return;
        this.recoveryId=id;this.localBlocked=true;this.suppressed=true;
        this.interruptionReason=reason;
        this.awaitingBargeInput=reason==='speech_candidate'||(reason==='interruption'&&this.bargeCandidateSeen);this.bargeCandidateSeen=false;this.bargeReplyEpoch=-1;this.bargeIn.clear();
        this.waitForSpeech=reason==='stop_audio';
        // An in-flight fixture still owns its short input hold until played.
        if(!this.fence?.injected)this.fence=undefined;
        this.diagnostic('local_output_veto',{reason});
        this.send({type:'clear_audio',recoveryId:id});
        this.send({type:'status',state:reason==='stop_audio'?'output_stopped':'listening',callId:this.callId,recoveryId:id});
        this.continueOutput();
    }
    private continueOutput() {
        if(this.awaitingBargeInput&&this.started&&!this.ended&&!this.retiring&&!this.muted&&!this.waitForSpeech&&this.fence?.ready
            &&!this.speechActive&&this.speechEndSeq>=0&&this.lastForwardedSeq>=this.speechEndSeq){
            this.awaitingBargeInput=false;this.fence=undefined;this.interruptionReason='barge_resolved';this.bargeIn.clear();
            this.bargeMode=VoiceBargeIn.acknowledgment(this.bargeInputText)?'ack':this.bargeInputText.trim()?'request':'unclear';
            this.diagnostic('caller_barge_input_drained',{elapsedMs:Date.now()-this.bargeStartedAt});
        }
        if(this.started&&!this.ended&&!this.retiring&&!this.localBlocked&&!this.waitForSpeech&&!this.muted
            &&this.callerFloor.settle(!this.speechActive&&this.lastForwardedSeq>=this.speechEndSeq&&Date.now()-this.latestInputAt>600)){
            // The hold instruction already expires at the caller's handover.
            // Appending instructions here can interrupt an answer Live has
            // already started while its input captions are still catching up.
            this.diagnostic('caller_floor_released');
            this.send({type:'caller_floor',callId:this.callId,holding:false});
        }
        if(!this.localBlocked||this.ended||this.retiring||!this.started)return;
        if(this.fence){
            if(this.fence.ready){this.openOutput();return;}
            if(Date.now()-this.fence.createdAt>18000){
                this.diagnostic('output_fence_timeout');this.send({type:'error',message:'播报恢复未确认，请暂停后继续通话。后台任务保持原状态。',code:'output_fence_timeout'});void this.close('output_fence_timeout');
            }
            return;
        }
        // Clear the obsolete output at the START of an interruption, while the
        // microphone stays live. Clearing at utterance-end can erase the new
        // answer too. Instruction acceptance is not a media barrier: only the
        // exact application PCM marker plus fixture completion is one.
        const f=this.fence=new VoiceMediaFence(this.recoveryId);
        // fixture.play interrupts inference. Asking for the new answer before
        // playing it can cut that answer off too. Resume only after its marker
        // and mixer drain, once, for this same completed microphone turn.
        if(this.interruptionReason==='barge_resolved')this.bargeReplyEpoch=this.inputEpoch;
        else this.up({type:'session.instructions.append',delegation_id:null,event_id:f.instructionId,content:this.waitForSpeech
            ?'The caller stopped audio playback. Do not continue the old answer or acknowledge this update. Listen for a new request. Stopping audio does not cancel any backend task.'
            :this.interruptionReason==='speech_candidate'
            ?'Pause the current answer and listen to the caller. Do not continue the old answer unless the application confirms this was only an acknowledgment or noise. Answer a meaningful new request or correction after the caller finishes. Do not acknowledge this internal update, ask them to repeat a clear request, or repeat backend work.'+(this.callerFloor.holding?' The caller still retains the floor; only sparse nonverbal listening cues until handover.':'')
            :['output_age','output_congestion','capture_delay','input_congestion','transport_delay'].includes(this.interruptionReason)
            ?'An application audio delay interrupted playback; this is not a request from the caller to stop. Keep listening to live input. Follow any newer correction; otherwise resume the unfinished thought concisely from context without restarting the whole answer. Do not acknowledge this internal update or repeat backend work. Use already prepared information directly.'+(this.callerFloor.holding?' The caller explicitly retains the floor: only sparse nonverbal listening cues, no question or substantive answer until handover.':'')
            :this.scope.dot?'The caller is speaking or correcting the request. Discard the unfinished earlier answer; keep listening to the live microphone, then answer only the latest effective request and corrections. Do not acknowledge this update or report a task as delivered without an application receipt.'
            :CONVERSATION_VOICE_INTERRUPTION_INSTRUCTIONS+(this.callerFloor.holding?' The caller explicitly retains the floor: use only sparse nonverbal listening cues during pauses, not questions or substantive answers, until their handover.':'')});
        f.injected=true;this.inputHeld=true;
        this.up({type:'session.output_audio.fixture.play',event_id:f.fixtureId,audio:f.marker.toString('base64')});
    }
    private drainInput() {
        if(this.inputHeld||!this.started||this.retiring||!this.inputFrames.length||(this.upstream?.bufferedAmount??0)>64000)return;
        if(!this.pacing.claim(Date.now(),Buffer.byteLength(this.inputFrames[0].audio,'base64')))return;
        const frame=this.inputFrames.shift()!;
        this.up({type:'session.input_audio.append',audio:frame.audio});this.lastForwardedSeq=frame.seq;
        // The last captured frame, not a later 200ms poll, completes this gate.
        // Keep input at its original pace and retain both media confirmations.
        this.continueOutput();
    }
    private bargeResponseContext(){
        const policy=this.bargeMode==='ack'
            ?'The application received only a brief acknowledgment in this interruption, not a new request. Continue your unfinished response now. Do not ask the caller to continue or repeat themselves; they were listening to you.'
            :this.bargeMode==='unclear'
            ?'The brief input ended without a new transcribed request. Unless you clearly heard a meaningful new intent, continue your unfinished response now; do not turn unrelated sound into a new question.'
            :'The interrupted caller input is complete. Answer only the latest complete microphone intent now. If it was only acknowledgment or noise, continue the unfinished response instead.';
        return `${policy} A caller's mm, hmm, yes or okay during your answer means they are listening to YOU, not inviting you to listen to them. Continue YOUR unfinished sentence; do not mirror the acknowledgment or say "go on" or "continue" to the caller. Stopping the old answer while asking for a new answer means fulfill the new request. Stay quiet only if the caller asks for silence without a replacement request. Earlier audio while listening was withheld: give the appropriate reply once, without repeating work or explaining this internal update. Stopping speech does not cancel backend work.${this.bargeMode==='request'?'':`\nRecent unfinished assistant generation (not proof of heard words; continue rather than quote or restart):\n${this.bargeResumeAnchor}`}`;
    }
    private openOutput() {
        const f=this.fence;if(!f?.ready)return;
        if(f.epoch!==this.recoveryId){this.fence=undefined;return;}
        if(this.waitForSpeech||this.awaitingBargeInput){f.after=[];return;}
        this.fence=undefined;this.localBlocked=false;this.suppressed=false;
        const resume=this.interruptionReason==='barge_resolved'&&this.bargeReplyEpoch===this.inputEpoch
            &&!this.speechActive&&!this.muted&&!this.ended&&!this.retiring;
        this.bargeReplyEpoch=-1;
        this.diagnostic('media_fence_observed',{inputFrames:this.inputFrames.length,maxInputFrames:this.maxInputFrames,trimmedSilenceFrames:this.trimmedSilenceFrames});
        this.send({type:'playback_ready',callId:this.callId,recoveryId:this.recoveryId,mediaFence:f.id});
        // The ordered stream contains only post-interruption output after the
        // marker. The render thread plays fresh full-duplex output quietly during credible speech.
        // No answer/task is replayed and no caption/ack can open the old stream.
        for(const bytes of f.after)this.sendAudio(bytes);
        if(resume){
            this.up({type:'session.commentary.append',delegation_id:null,event_id:uuid(),content:this.callerFloor.holding
                ?'The caller still retains the floor. Only sparse nonverbal listening cues; no question or substantive answer until handover.'
                :liveContext(this.bargeResponseContext())});
            this.diagnostic('barge_reply_resumed');
        }
    }
    private requireRecovery(reason:string) {
        if(this.recoveryPending||this.ended)return;
        this.suppressed=true;
        this.send({type:'resync_required',reason,callId:this.callId});
        // The client supplies its render-thread invalidation number. Stop the old
        // billing connection now; never forward additional audio while waiting.
        void this.beginRecovery(this.recoveryId,reason);
    }
    private async beginRecovery(id:number,reason:string) {
        if(id<this.recoveryId||this.ended)return;
        this.recoveryId=id;this.suppressed=true;this.localBlocked=false;this.fence=undefined;this.inputHeld=false;
        if(this.recoveryPending){if(!this.retiring&&!this.upstream)this.send({type:'recovery_ready',recoveryId:this.recoveryId});return;}
        this.recoveryTimes=this.recoveryTimes.filter(t=>Date.now()-t<60000);
        if(this.recoveryTimes.length>=4){this.send({type:'error',message:'语音连接连续不稳定，已停止通话。请检查网络或耳机后重试。',code:'recovery_limit'});void this.close('recovery_limit');return;}
        this.recoveryTimes.push(Date.now());this.recoveryPending=true;this.rotating=true;
        this.diagnostic('physical_recovery',{reason,protocolVersion:VOICE_PROTOCOL_VERSION});
        this.send({type:'status',state:reason==='stop_audio'?'output_stopped':'resynchronizing',recoveryId:this.recoveryId});
        this.send({type:'clear_audio',recoveryId:this.recoveryId});
        await this.stopUpstream();
        if(this.ended)return;
        this.send({type:'recovery_ready',recoveryId:this.recoveryId});
        if(this.resumeRequested)await this.start();
    }
    private receive(m: Record<string, any>) { if (this.ended)
        return; if (m.type === 'hangup') {
        void this.close('hangup');
        return;
    } if(m.type==='ping'){this.send({type:'pong',at:m.at});return;
    } if(m.type==='diagnostic'){this.diagnostic('browser',m);return;
    } if(m.type==='barge_candidate'){
        if(m.callId===this.callId&&m.recoveryId===this.recoveryId&&!this.localBlocked&&!this.retiring){this.bargeIn.begin();this.bargeCandidateSeen=true;this.bargeStartedAt=Date.now();this.bargeInputText='';this.bargeResumeAnchor=this.assistantTail.slice(-240);this.diagnostic('caller_barge_candidate');}
        return;
    } if(m.type==='interrupt'){this.interrupt(Number(m.recoveryId),String(m.reason));return;
    } if(m.type==='resync'||m.type==='stop_audio') {
        const id=Number(m.recoveryId);
        if(!Number.isSafeInteger(id)||id<0)return;
        if(m.type==='stop_audio'){this.interrupt(id,'stop_audio');return;}
        if(!isPhysicalRecoveryReason(m.reason)){
            this.diagnostic('rejected_resync',{reason:typeof m.reason==='string'?m.reason:'missing',source:'browser'});
            this.send({type:'error',message:VOICE_REFRESH_MESSAGE,code:'client_protocol_mismatch'});
            void this.close('client_protocol_mismatch');return;
        }
        this.diagnostic('resync_requested',{reason:m.reason,source:'browser'});
        void this.beginRecovery(id,m.reason);return;
    } if(m.type==='resume_audio') {
        if(m.recoveryId!==this.recoveryId||!this.recoveryPending)return;
        this.resumeRequested=true;
        if(!this.retiring&& !this.upstream)void this.start();return;
    } if(m.type==='speech'){
        if(m.callId!==this.callId)return;
        if(this.speechActive!==(m.active===true)){
            this.speechActive=m.active===true;this.speechChangedAt=Date.now();
            if(this.speechActive){this.inputEpoch++;this.bargeReplyEpoch=-1;}
            this.diagnostic(this.speechActive?'caller_speech_started':'caller_speech_stopped',{audioAtMs:Number(m.at)*1000,inputEpoch:this.inputEpoch});
        }
        if(!this.speechActive&&Number.isSafeInteger(m.endCaptureSeq)&&m.endCaptureSeq>=-1)this.speechEndSeq=m.endCaptureSeq;
        if(this.speechActive){this.waitForSpeech=false;this.openOutput();}
        else this.continueOutput();
        return;
    } if(m.type==='playback_activity'){
        if(m.callId===this.callId&&m.recoveryId===this.recoveryId&&!this.suppressed)this.diagnostic(m.active?'rendered_audio_started':'rendered_audio_stopped',{audioAtMs:Number(m.at)*1000,inputEpoch:this.inputEpoch});
        return;
    } if (m.type === 'played') {
        if(m.callId!==this.callId||m.recoveryId!==this.recoveryId||this.suppressed)return;
        if(!Number.isSafeInteger(m.seq)||m.seq<1||m.seq>this.audioSeq)return;
        this.playbackEvidence.played(m.seq);this.scheduleFlush();
        this.played = Math.max(this.played, m.seq);
        return;
    } if (m.type === 'rotate') {
        void this.rotate();
        return;
    } if (m.type === 'mute') {
        this.muted = m.muted === true;
        if(this.muted){this.bargeIn.clear();this.bargeReplyEpoch=-1;if(this.awaitingBargeInput){this.awaitingBargeInput=false;this.waitForSpeech=true;}}
        this.up({ type: this.muted ? 'session.input_audio.mute' : 'session.input_audio.unmute',event_id:uuid() });
        this.send({ type: 'status', state: this.recoveryPending?'resynchronizing':this.localBlocked?'output_stopped':this.muted?'muted':'listening', recoveryId:this.recoveryId });
        return;
    } if (m.type === 'audio' && this.started && !this.muted && !this.rotating) {
        if(m.callId!==this.callId || m.recoveryId!==this.recoveryId || !Number.isSafeInteger(m.captureSeq) || m.captureSeq<=this.lastCaptureSeq)return;
        this.lastCaptureSeq=m.captureSeq;
        if (typeof m.audio !== 'string' || m.audio.length > 64000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(m.audio))
            throw Error('audio');
        const bytes = Buffer.from(m.audio, 'base64');
        if (bytes.length % 2)
            throw Error('pcm');
        this.lastAudioAt=Date.now();
        // A fixture briefly holds input. Draining at exactly capture rate would
        // keep that delay forever and add it again on every interruption. Keep
        // all captured speech and its end watermark plus 300ms; only omit quiet
        // surplus tail while a backlog exists. Never speed up or splice speech.
        if(this.inputFrames.length>=3&&!this.speechActive&&this.speechEndSeq>=0&&m.captureSeq>this.speechEndSeq+3){
            let power=0,peak=0;
            for(let i=0;i<bytes.length;i+=2){const n=bytes.readInt16LE(i)/32768;power+=n*n;peak=Math.max(peak,Math.abs(n));}
            if(bytes.length>0&&peak<.02&&Math.sqrt(power/(bytes.length/2))<.004){this.trimmedSilenceFrames++;return;}
        }
        if (this.inputHeld||this.inputFrames.length||(this.upstream?.bufferedAmount ?? 0)>64000||!this.pacing.claim(Date.now(),bytes.length)) {
            this.inputFrames.push({audio:m.audio,seq:m.captureSeq});
            this.maxInputFrames=Math.max(this.maxInputFrames,this.inputFrames.length);
            if(this.inputFrames.length>200){this.send({type:'error',message:'上游持续无法接收语音，通话已停止，请完整重复未确认的要求。',code:'input_overflow'});void this.close('input_overflow');}
            return;
        }
        this.up({ type: 'session.input_audio.append', audio: m.audio });this.lastForwardedSeq=m.captureSeq;
    } }
    private tick() { if (this.ended)
        return; if (!this.store.db.getSession(this.session.token_hash)) {
        void this.close('login_expired');
        return;
    } if (Date.now() - this.lastInput > 120000 && !this.queuedDelegations.size && !this.scope.hasPendingVoiceWork?.() && Date.now()-this.latestOutputAt>5000) {
        void this.close('idle_timeout');
        return;
    } if (!this.started || this.rotating || this.retiring || this.inputHeld || this.localBlocked || this.waitForSpeech
        || (!this.scope.dot && this.queuedDelegations.size>0)
        || this.speechActive || this.lastForwardedSeq<this.speechEndSeq
        || Date.now()-this.speechChangedAt<3500 || Date.now()-this.latestInputAt<1500 || Date.now()-this.latestOutputAt<3500)
        return; this.scope.reconcile(); for (const e of this.scope.events(this.lastSeq)) {
        this.lastSeq = e.seq;
        if (this.scope.dot && e.kind === 'memory_forgotten') {
            void this.rotate();
            return;
        }
        if (this.scope.dot && e.kind === 'memory_changed') {
            const memory = this.store.memories(this.user).find(m => m.id === JSON.parse(e.content).id);
            if (memory)
                this.up({ type: 'session.thinking.append', delegation_id: null, event_id: `dot_memory_${e.seq}`, content: liveContext(JSON.stringify(memory)) });
        }
        if (e.kind === 'pending_state' || e.kind === 'job_state' || e.kind === 'task_state' || e.kind === 'message_assistant' || e.kind === 'message_user') {
            if(!this.scope.dot&&(e.kind==='message_assistant'||e.kind==='job_state')){try{if(JSON.parse(e.content).historical)continue;}catch{/* Legacy plain text is data only. */}}
            const result=!this.scope.dot&&e.kind==='message_assistant'?this.scope.spokenResult(e.source_id):undefined;
            if(result){
                // Thinking appends are deliberately silent. A verified current
                // result is spoken only after the existing speech/media guards.
                // Duplicate no-new-input delegations cannot steal its binding.
                this.up({type:'session.commentary.append',delegation_id:this.delegationGenerations.get(result.delegationId)===this.upstreamGeneration?result.delegationId:null,
                    content:liveContext(`Original Agent result for the caller's current request:\n${result.content}${voiceIdentifierSpeechReference(result.content)}`),event_id:`dot_event_${e.seq}`});
                continue;
            }
            const content = liveContext(`Background update (${e.kind}); reference only. Finish answering the latest microphone request before discussing this update.\n${e.content}`);
            if (this.scope.dot && e.kind === 'task_state') {
                const t = JSON.parse(e.content);
                if (this.store.task(this.user, t.taskId).revision !== t.revision)
                    continue;
            }
            this.up({ type: 'session.thinking.append', delegation_id: this.scope.dot?this.delegation:null, content, event_id: `dot_event_${e.seq}` });
        }
    } if (Date.now() - this.birth > this.gateway.limits.maxDurationMs)
        void this.rotate(); }
    private stopUpstream() {
        if(this.stopping)return this.stopping;
        this.retiring=true;this.started=false;this.inputHeld=false;this.inputFrames=[];this.fence=undefined;clearInterval(this.heartbeat);
        this.stopping=(async()=>{
            clearTimeout(this.sidebandRetry);this.sideband?.close();this.sideband=undefined;
            clearTimeout(this.startupTimer);clearTimeout(this.textTimer);this.textTimer=undefined;this.flush();
            if(this.callId)this.scope.event('playback_checkpoint',this.callId,JSON.stringify({produced:this.audioSeq,played:this.played,recoveryId:this.recoveryId}));
            const ws=this.upstream;
            if(ws && ws.readyState!==WebSocket.CLOSED)await new Promise<void>(resolve=>{
                const timer=setTimeout(()=>{ws.terminate();resolve();},15000);
                ws.once('close',()=>{clearTimeout(timer);resolve();});
                if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'session.close'}));else ws.terminate();
            });
            clearTimeout(this.textTimer);this.textTimer=undefined;this.flush();this.agent?.destroy();
            if(this.callId&&!this.finalized)this.store.sql.prepare(`UPDATE ${this.scope.callTable} SET state='finalization_unconfirmed',closed_at=? WHERE id=? AND closed_at IS NULL`).run(new Date().toISOString(),this.callId);
            this.upstream=undefined;this.retiring=false;
        })();
        return this.stopping;
    }
    async rotate() { this.requireRecovery('context_rotation'); }
    close(reason: string) { if (this.closePromise)
        return this.closePromise; this.diagnostic('call_close',{reason,maxInputFrames:this.maxInputFrames,trimmedSilenceFrames:this.trimmedSilenceFrames});this.ended = true; for(const t of this.delegationTimers)clearTimeout(t);this.delegationTimers.clear();clearInterval(this.heartbeat);clearInterval(this.outputTimer);clearInterval(this.inputTimer); clearInterval(this.poll); clearTimeout(this.textTimer); this.closePromise = (async () => { await this.stopUpstream(); try {
        this.scope.checkpoint();
    }
    catch { }
    try { this.scope.maintainContinuity(this.callId); }
    catch { this.scope.event('continuity_failed',this.callId,'语音接续记录未能入队，需原 Agent 核对。'); }
    this.send({ type: 'status', state: 'ended', reason }); this.browser.close(1000); this.gateway.allCalls.delete(this); })(); return this.closePromise; }
}
