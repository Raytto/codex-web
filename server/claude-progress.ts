import { antigravityToolProgress } from '../remote-worker/src/antigravity-progress.js';

export type ClaudeObject = Record<string, unknown>;
export const claudeObject = (value: unknown): ClaudeObject => value && typeof value === 'object' && !Array.isArray(value) ? value as ClaudeObject : {};
const toolNames: Record<string, string> = {
  Bash: 'run_command', Read: 'read_file', Write: 'write_to_file', Edit: 'replace_file_content',
  Grep: 'grep_search', Glob: 'find_by_name', WebSearch: 'search_web', WebFetch: 'read_url_content',
};

// Native errors may contain OAuth links, filesystem paths and tool arguments.
// Only stable categories cross the user-facing boundary.
export function claudeFailureMessage(stderr: string, result?: ClaudeObject | null, apiError?: string): string {
  const suffix = '；保留会话与工具状态，不自动重放。';
  if (/boundary refused/.test(stderr)) return 'Claude Code 日本出口边界拒绝本次执行；未直连。';
  if (/bwrap:.*(?:Permission denied|Can't find source path)/s.test(stderr)) return 'Claude Code 无法进入授权的工作目录，请检查隔离目录挂载' + suffix;
  const code = apiError || String(result?.startup_failure_reason ?? result?.terminal_reason ?? result?.subtype ?? '');
  if (/authentication|oauth|not_logged_in|auth_required/.test(code)) return 'Claude Code 官方登录已失效，请在账号管理重新授权' + suffix;
  if (/billing|account_on_hold/.test(code)) return 'Claude 官方账号的订阅或计费状态阻止了本次请求，请在官方账号查看' + suffix;
  if (/rate_limit|blocking_limit|budget/.test(code)) return 'Claude 官方用量限制阻止了本次执行，请稍后继续或查看官方额度' + suffix;
  if (/model_not_found/.test(code)) return '当前 Claude 账号无法使用所选模型，请选择该账号可用的模型' + suffix;
  if (/overloaded|server_error|api_error|cloud_credential/.test(code)) return 'Claude 官方服务或连接未完成本次请求' + suffix;
  if (/prompt_too_long|image_error|max_output_tokens/.test(code)) return 'Claude 本轮输入或输出超出支持范围，请缩小附件或任务内容后继续' + suffix;
  if (/max_turns|tool_deferred|aborted|hook_stopped|background_requested/.test(code)) return 'Claude 本轮在完成前停止' + suffix;
  if (Array.isArray(result?.permission_denials) && result.permission_denials.length) return 'Claude 本轮有工具未获执行权限，任务未完整完成' + suffix;
  return 'Claude Code 本轮未完整成功' + suffix;
}

/** Public prose and selected tool metadata only; never forward thinking/signature deltas. */
export class ClaudeProgress {
  private partial = '';
  private publicText = '';
  private thinking = false;
  private readonly tools = new Map<string, { name: string; input: ClaudeObject; nativeName: string }>();
  private readonly seen = new Set<string>();
  private readonly tasks = new Map<string, { text: string; completed: boolean }>();

  constructor(private readonly emit: (payload: unknown) => void) {}

  private stage(): void {
    const detail = (this.publicText || this.partial).trim();
    if (detail) this.emit({ kind: 'update', label: '阶段反馈', detail: detail.slice(0, 20000) });
    this.publicText = this.partial = '';
  }

  private taskResult(name: string, input: ClaudeObject, output: unknown): void {
    const result = claudeObject(output);
    if (result.success === false) return;
    let changed = false;
    const put = (value: unknown) => {
      const task = claudeObject(value);
      if (typeof task.id !== 'string' || typeof task.subject !== 'string' || !['pending', 'in_progress', 'completed'].includes(String(task.status))) return;
      this.tasks.set(task.id, { text: task.subject.slice(0, 2000), completed: task.status === 'completed' });
      changed = true;
    };
    if (name === 'TaskCreate') put({ ...claudeObject(result.task), status: 'pending' });
    if (name === 'TaskGet') put(result.task);
    if (name === 'TaskList' && Array.isArray(result.tasks)) {
      this.tasks.clear(); changed = true;
      for (const task of result.tasks.slice(0, 100)) put(task);
    }
    if (name === 'TaskUpdate') {
      const id = input.taskId ?? input.id ?? input.task_id;
      const task = typeof id === 'string' ? this.tasks.get(id) : undefined;
      if (task && typeof id === 'string') {
        if (input.status === 'deleted') this.tasks.delete(id);
        else {
          if (['pending', 'in_progress', 'completed'].includes(String(input.status))) task.completed = input.status === 'completed';
          if (typeof input.subject === 'string') task.text = input.subject.slice(0, 2000);
        }
        changed = true;
      }
    }
    if (changed) this.emit({ kind: 'todo', label: '工作计划', items: [...this.tasks.values()].slice(0, 100) });
  }

  accept(e: ClaudeObject): void {
    if (e.type === 'stream_event') {
      const event = claudeObject(e.event), delta = claudeObject(event.delta), block = claudeObject(event.content_block);
      if (event.type === 'message_start') { this.partial = ''; this.publicText = ''; this.thinking = false; }
      if ((block.type === 'thinking' || delta.type === 'thinking_delta') && !this.thinking) {
        this.thinking = true;
        this.emit({ kind: 'status', label: 'Claude 正在分析任务' });
      }
      if (delta.type === 'text_delta' && typeof delta.text === 'string') {
        this.partial = (this.partial + delta.text).slice(-200000);
        this.emit({ kind: 'assistant_stream', label: '正在生成回答', detail: this.partial });
      }
    } else if (e.type === 'assistant') {
      if (typeof e.uuid === 'string') { if (this.seen.has(e.uuid)) return; this.seen.add(e.uuid); }
      const message = claudeObject(e.message);
      for (const value of Array.isArray(message.content) ? message.content : []) {
        const b = claudeObject(value);
        if (b.type === 'text' && typeof b.text === 'string') this.publicText = (this.publicText + b.text).slice(-200000);
        if (b.type !== 'tool_use' || typeof b.id !== 'string' || this.tools.has(b.id)) continue;
        this.stage();
        const nativeName = String(b.name), name = toolNames[nativeName] ?? (nativeName.startsWith('mcp__') ? 'call_mcp_tool' : nativeName);
        const input = { ...claudeObject(b.input), ToolName: nativeName };
        this.tools.set(b.id, { name, input, nativeName });
        this.emit(antigravityToolProgress(name, input, false, false));
      }
    } else if (e.type === 'user' && e.isReplay !== true) {
      const message = claudeObject(e.message);
      for (const value of Array.isArray(message.content) ? message.content : []) {
        const b = claudeObject(value), tool = this.tools.get(String(b.tool_use_id));
        if (b.type !== 'tool_result' || !tool) continue;
        this.emit(antigravityToolProgress(tool.name, tool.input, true, b.is_error === true));
        if (tool.nativeName === 'TodoWrite' && b.is_error !== true && Array.isArray(tool.input.todos)) {
          const items = tool.input.todos.map(claudeObject).filter(todo => typeof todo.content === 'string').slice(0, 100)
            .map(todo => ({ text: String(todo.content).slice(0, 2000), completed: todo.status === 'completed' }));
          this.emit({ kind: 'todo', label: '工作计划', items });
        }
        if (b.is_error !== true) this.taskResult(tool.nativeName, tool.input, e.tool_use_result);
        this.tools.delete(String(b.tool_use_id));
      }
    } else if (e.type === 'tool_progress') {
      const tool = this.tools.get(String(e.tool_use_id));
      if (tool && typeof e.elapsed_time_seconds === 'number' && Number.isFinite(e.elapsed_time_seconds)) {
        const progress = antigravityToolProgress(tool.name, tool.input, false, false);
        this.emit({ ...progress, label: `${progress.label}（已运行 ${Math.max(0, Math.floor(e.elapsed_time_seconds))} 秒）` });
      }
    } else if (e.type === 'tool_use_summary' && typeof e.summary === 'string') {
      this.emit({ kind: 'update', label: '操作摘要', detail: e.summary.slice(0, 20000) });
    } else if (e.type === 'system' && e.subtype === 'status' && e.status === 'compacting') {
      this.emit({ kind: 'status', label: 'Claude 正在整理上下文，完成后继续当前任务' });
    } else if (e.type === 'system' && e.subtype === 'compact_boundary') {
      this.publicText = this.partial = '';
      this.emit({ kind: 'update', label: '阶段反馈', detail: 'Claude 已完成上下文整理，将继续当前会话。' });
    } else if (e.type === 'system' && e.subtype === 'api_retry') {
      this.emit({ kind: 'status', label: 'Claude 正在恢复官方服务连接，工具操作未自动重放' });
    } else if (e.type === 'auth_status' && e.isAuthenticating === true) {
      this.emit({ kind: 'status', label: 'Claude 正在更新官方登录状态' });
    } else if (e.type === 'rate_limit_event' && claudeObject(e.rate_limit_info).status === 'rejected') {
      this.emit({ kind: 'status', label: 'Claude 官方用量受限，等待官方执行结果' });
    }
  }
}
