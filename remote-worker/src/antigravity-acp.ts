import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import readline from 'node:readline';
import { antigravityLaunch, ANTIGRAVITY_VERIFIED_VERSION } from './antigravity-runtime.js';
import { runDirectoryEnvironment } from './run-directories.js';
import { ANTIGRAVITY_PROGRESS_INSTRUCTIONS, antigravityToolProgress } from './antigravity-progress.js';
import type { AntigravityTurnOptions, AntigravityCallbacks } from './antigravity-client.js';

type Json = Record<string, any>;
type Call = { id: number; result: Promise<Json>; resolve(value: Json): void; reject(error: Error): void };
const object = (v: unknown): Json | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Json : null;
const aborted = () => Object.assign(new Error('任务已停止'), { name: 'AbortError' });

/** One process/session belongs to one platform Job. ACP supersedes the previous
 * prompt reply when steering; only the latest outstanding prompt may finish Job.
 * Never restart, replay, or turn an uncertain delivery into an automatic retry. */
export class AntigravityAcpExecution {
  private child?: ChildProcessWithoutNullStreams;
  private sequence = 0;
  private calls = new Map<number, Call>();
  private sessionId: string | null = null;
  private activePrompt?: Call;
  private ready = false;
  private terminal = false;
  private completing = false;
  private cancelled = false;
  private response = '';
  private permissionFailure = false;
  private authReady = false;
  private initialAccepted = false;
  private authPromise: Promise<void> = Promise.resolve();
  private tools = new Map<string, Json>();
  private timer?: ReturnType<typeof setTimeout>;
  private resolveResult!: (value: string) => void;
  private rejectResult!: (error: Error) => void;
  private steerTail: Promise<unknown> = Promise.resolve();
  private readonly onAbort = () => this.interrupt();
  readonly result: Promise<string>;

  constructor(private options: AntigravityTurnOptions, private callbacks: AntigravityCallbacks) {
    this.result = new Promise<string>((resolve, reject) => { this.resolveResult = resolve; this.rejectResult = reject; });
    callbacks.signal.addEventListener('abort', this.onAbort, { once: true });
    if (callbacks.signal.aborted) { this.interrupt(); return; }
    void this.start().catch(error => this.fail(error));
  }

  private async start(): Promise<void> {
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(this.options.model)) throw new Error('Gemini 原生模型标识无效。');
    if (this.options.imagePaths?.length) throw new Error('Gemini 附件应通过本次任务文件路径读取，未发送不支持的预载图片。');
    if (this.options.outputSchema) throw new Error('当前 Gemini ACP 接入不支持结构化输出约束。');
    const args = ['acp', '--dangerously-skip-permissions'];
    if (this.options.sandbox === 'workspace-write') args.push('--sandbox');
    for (const root of new Set(this.options.runtimeWorkspaceRoots ?? [])) args.push('--add-dir', root);
    const env = { ...(this.options.env ?? process.env), ...this.options.shellEnvironment, ...runDirectoryEnvironment(this.options.directories),
      ...(this.options.threadId ? { PPAGENT_NATIVE_RESUME_ID: this.options.threadId } : {}) };
    const launch = antigravityLaunch(args, env, this.options.executablePath);
    const child = this.child = spawn(launch.command, launch.args, { cwd: this.options.cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
    const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', line => this.receive(line));
    child.stderr.on('data', () => { /* Native diagnostics may include credentials; never relay them. */ });
    child.stdin.on('error', () => this.fail(new Error('Gemini ACP 连接中断，引导送达可能未确认，请检查任务结果后再操作。')));
    child.on('error', () => this.fail(new Error('Gemini ACP 无法启动。')));
    child.on('close', () => { lines.close(); if (!this.terminal) this.fail(new Error('Gemini ACP 在任务确认完成前退出。')); });
    this.timer = setTimeout(() => this.fail(new Error('Gemini ACP 启动超过120秒。')), 120_000);
    this.callbacks.onProgress({ kind: 'status', label: this.options.threadId ? '正在恢复 Gemini 会话' : '正在启动 Gemini' });
    const init = await this.call('initialize', { protocolVersion: 1, clientInfo: { name: 'pp-agent', version: '1.0' }, clientCapabilities: {} }).result;
    if (init.protocolVersion !== 1 || init.agentInfo?.version !== ANTIGRAVITY_VERIFIED_VERSION) throw new Error('Gemini ACP 运行版本或协议未经验证，请升级受管运行时。');
    const session = await this.call(this.options.threadId ? 'session/resume' : 'session/new', {
      cwd: this.options.cwd, mcpServers: [], ...(this.options.threadId ? { sessionId: this.options.threadId } : {}),
    }).result;
    const id = session.sessionId ?? this.options.threadId;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/.test(id) || (this.options.threadId && id !== this.options.threadId)) throw new Error('Gemini ACP 会话标识不匹配。');
    this.sessionId = id;
    if (!session.models?.availableModels?.some((m: Json) => m.modelId === this.options.model)) throw new Error('此账号的 ACP 协议未提供所选模型，请刷新模型目录。');
    await this.call('session/set_model', { sessionId: id, modelId: this.options.model }).result;
    // Exact native slug already encodes the selected effort; never choose a default.
    this.callbacks.onThreadStarted(id);
    if (this.timer) clearTimeout(this.timer);
    const instructions = [this.options.threadInstructions, ANTIGRAVITY_PROGRESS_INSTRUCTIONS].filter(Boolean).join('\n\n');
    const prompt = instructions ? `<pp_agent_runtime_instructions>\n${instructions}\n</pp_agent_runtime_instructions>\n\n${this.options.prompt}` : this.options.prompt;
    this.ready = true;
    this.submit(prompt);
  }

  private call(method: string, params: Json): Call {
    if (this.terminal || !this.child?.stdin.writable) throw new Error('Gemini ACP 连接已关闭。');
    const id = ++this.sequence;
    let resolve!: Call['resolve'], reject!: Call['reject'];
    const result = new Promise<Json>((yes, no) => { resolve = yes; reject = no; });
    // A caller may be waiting for the previous prompt handoff before observing this one.
    void result.catch(() => undefined);
    const call = { id, result, resolve, reject }; this.calls.set(id, call);
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return call;
  }

  private submit(prompt: string): Call {
    const call = this.call('session/prompt', { sessionId: this.sessionId, prompt: [{ type: 'text', text: prompt }] });
    this.activePrompt = call;
    void call.result.then(async result => {
      if (this.activePrompt !== call || this.terminal) return;
      this.ready = false; this.completing = true;
      if (this.cancelled) throw aborted();
      if (result.stopReason !== 'end_turn') throw new Error(`Gemini 未完整结束本次任务（${String(result.stopReason).slice(0,80)}）。`);
      await this.authPromise;
      if (this.permissionFailure) throw new Error('Gemini 的工具操作被权限规则拒绝，任务未完整完成。');
      if (!this.response.trim()) throw new Error('Gemini ACP 未返回最终回答，任务未确认完成。');
      this.terminal = true;
      await this.dispose(); this.resolveResult(this.response.trim());
    }).catch(error => this.fail(error));
    return call;
  }

  steer(prompt: string, imagePaths: string[] = []): Promise<string> {
    const operation = this.steerTail.then(async () => {
      if (imagePaths.length) throw new Error('Gemini 引导不支持预载图片，请保留附件并使用文件路径。');
      const previous = this.activePrompt;
      if (!this.ready || this.terminal || this.completing || !previous || !this.calls.has(previous.id)) throw new Error('Gemini 当前任务尚未就绪或已经结束，补充内容已保留。');
      const current = this.submit(prompt);
      // The official server releases the prior prompt when it accepts steering.
      // This is a protocol acknowledgement, not merely a successful stdin write.
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          previous.result,
          current.result.then(() => undefined),
          new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('Gemini 引导送达未确认；内容已保留，不能自动重发。')), 20_000); }),
        ]);
        if (this.cancelled) throw aborted();
        this.callbacks.onProgress({ kind: 'input_accepted', threadId: this.sessionId, turnId: `${this.sessionId}:acp:${current.id}` });
        return `${this.sessionId}:acp:${current.id}`;
      } finally { if (timeout) clearTimeout(timeout); }
    });
    this.steerTail = operation.catch(() => undefined);
    return operation;
  }

  interrupt(): void {
    if (this.terminal || this.cancelled) return;
    this.cancelled = true; this.ready = false;
    if (this.sessionId && this.child?.stdin.writable) {
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.sessionId } }) + '\n');
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => this.fail(aborted()), 2_000);
    } else this.fail(aborted());
  }

  private receive(line: string): void {
    if (this.terminal || !line.trim()) return;
    let message: Json | null;
    try { message = object(JSON.parse(line)); } catch { this.fail(new Error('Gemini ACP 返回无效 JSON。')); return; }
    if (!message || message.jsonrpc !== '2.0') { this.fail(new Error('Gemini ACP 协议响应无效。')); return; }
    if (typeof message.id === 'number' && !message.method) {
      const call = this.calls.get(message.id); if (!call) return;
      this.calls.delete(message.id);
      if (message.error) call.reject(new Error(`Gemini ACP 请求失败（${message.error.code ?? 'unknown'}），请检查账号或节点状态。`));
      else call.resolve(object(message.result) ?? {});
      return;
    }
    if (message.id !== undefined && message.method) {
      // Skip-permissions never overrides explicit deny rules or grants client-side tools.
      const permission = message.method === 'session/request_permission';
      if (permission) this.permissionFailure = true;
      this.child?.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...(permission
        ? { result: { outcome: { outcome: 'cancelled' } } }
        : { error: { code: -32601, message: 'Client capability not supported' } }) }) + '\n');
      return;
    }
    if (message.method !== 'session/update' || message.params?.sessionId !== this.sessionId) return;
    const update = object(message.params?.update); if (!update) return;
    if (!this.authReady && this.ready) {
      this.authReady = true; this.authPromise = Promise.resolve(this.callbacks.onAuthReady?.());
      void this.authPromise.catch(error => this.fail(error));
    }
    if (!this.initialAccepted && this.activePrompt && ['agent_message_chunk', 'tool_call', 'agent_thought_chunk'].includes(update.sessionUpdate)) {
      this.initialAccepted = true;
      this.callbacks.onProgress({ kind: 'input_accepted', threadId: this.sessionId, turnId: `${this.sessionId}:acp:${this.activePrompt.id}` });
    }
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        if (update.content?.type === 'text') {
          this.response = (this.response + String(update.content.text ?? '')).slice(-200_000);
          this.callbacks.onProgress({ kind: 'assistant_stream', label: '正在生成回答', detail: this.response });
        } break;
      case 'usage_update':
        if (typeof update.used === 'number' && update.used >= 0) this.callbacks.onContextUsage?.({ threadId: this.sessionId!, inputTokens: update.used, modelContextWindow: typeof update.size === 'number' ? update.size : null });
        break;
      case 'tool_call': case 'tool_call_update': {
        const id = String(update.toolCallId), tool = { ...this.tools.get(id), ...update }; this.tools.set(id, tool);
        const parameters = object(tool.rawInput ?? tool.args) ?? {};
        const done = tool.status === 'completed' || tool.status === 'failed';
        if (tool.status === 'failed' && /permission|denied|approval/i.test(JSON.stringify(tool.rawOutput ?? {}).slice(0, 16000))) this.permissionFailure = true;
        // Keep only the latest answer after a tool step, like the native result envelope.
        if (!done && update.sessionUpdate === 'tool_call') this.response = '';
        const name = String(tool.name ?? '');
        const adapted = { ...parameters, ...(parameters.Path ? { AbsolutePath: parameters.Path } : {}) };
        this.callbacks.onProgress(antigravityToolProgress(name, adapted, done, tool.status === 'failed'));
        if (done && tool.status !== 'failed' && tool.kind === 'edit') {
          for (const location of tool.locations ?? []) if (typeof location.path === 'string') this.callbacks.onChangedFile?.(location.path);
        }
        break;
      }
    }
  }

  private fail(error: unknown): void {
    if (this.terminal) return;
    this.terminal = true; this.ready = false;
    const reason = this.cancelled ? aborted() : error instanceof Error ? error : new Error(String(error));
    for (const call of this.calls.values()) call.reject(reason);
    this.calls.clear(); void this.dispose().then(() => this.rejectResult(reason));
  }

  private async dispose(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.callbacks.signal.removeEventListener('abort', this.onAbort);
    if (!this.child) return;
    this.child.stdin.end();
    const child = this.child;
    if (child.exitCode !== null || child.signalCode !== null) return;
    const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
    if (process.platform !== 'win32' && child.pid) { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* exited */ } }
    else child.kill();
    const kill = setTimeout(() => { if (child.exitCode === null) { if (process.platform !== 'win32' && child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} } else child.kill('SIGKILL'); } }, 3_000);
    kill.unref(); child.once('close', () => clearTimeout(kill));
    await closed;
  }
}
