import readline from 'node:readline';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnClaude, stopClaude, type ClaudeLaunch } from './claude-runtime.js';
import { claudeObject as obj, claudeFailureMessage, ClaudeProgress, type ClaudeObject } from './claude-progress.js';
import type { AntigravityCallbacks } from '../remote-worker/src/antigravity-client.js';

type ClaudeTurnOptions = ClaudeLaunch & {
  threadId: string | null; model: string; reasoningEffort: string; prompt: string; instructions: string;
  imagePaths?: string[]; outputSchema?: Record<string, unknown>;
};
type ClaudeProcess = ReturnType<typeof spawnClaude>;
type ClaudeTransport = { spawn: typeof spawnClaude; stop: typeof stopClaude };

function sharedSkillCatalog(root: string | undefined): string {
  if (!root) return '';
  const entries: string[] = [];
  const scan = (directory: string, depth: number) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = path.join(directory, entry.name), skill = path.join(full, 'SKILL.md');
      if (fs.existsSync(skill)) {
        const description = /^description:\s*(.*)$/m.exec(fs.readFileSync(skill, 'utf8'))?.[1] ?? '';
        entries.push(`- ${entry.name}: ${description.slice(0, 700)} (file: ${skill})`);
      } else if (depth < 1) scan(full, depth + 1);
    }
  };
  scan(root, 0);
  return '\nAvailable shared skills (source locators are authoritative; read the complete SKILL.md before applying):\n' + entries.join('\n');
}

function userContent(prompt: string, images: string[], options: ClaudeTurnOptions): string | ClaudeObject[] {
  if (!images.length) return prompt;
  const roots = [options.cwd, ...(options.writable ?? [])].map(root => fs.realpathSync(root));
  const content: ClaudeObject[] = [{ type: 'text', text: prompt }];
  let total = 0;
  for (const image of [...new Set(images)].slice(0, 12)) {
    const resolved = fs.realpathSync(image);
    if (!roots.some(root => resolved.startsWith(root + path.sep))) throw new Error('Claude 图片必须位于当前任务授权目录');
    const stat = fs.statSync(resolved), extension = path.extname(resolved).toLowerCase();
    const mime = ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' } as Record<string, string>)[extension];
    // Larger/unsupported attachments retain their validated file locator in the prompt.
    if (!mime || !stat.isFile() || stat.size > 5 * 1024 * 1024 || total + stat.size > 15 * 1024 * 1024) continue;
    total += stat.size;
    content.push({ type: 'image', source: { type: 'base64', media_type: mime, data: fs.readFileSync(resolved).toString('base64') } });
  }
  return content;
}

export function startClaudeTurn(options: ClaudeTurnOptions, callbacks: AntigravityCallbacks,
  transport: ClaudeTransport = { spawn: spawnClaude, stop: stopClaude }) {
  const configRoot = fs.mkdtempSync('/tmp/pp-claude-mcp-');
  const initialId = randomUUID(), unanswered = new Set<string>(), acknowledged = new Set<string>();
  const progress = new ClaudeProgress(callbacks.onProgress);
  let child: ClaudeProcess | null = null, closed = false, ending = false, settled = false;
  let session: string | null = null, resultEvent: ClaudeObject | null = null, apiError = '', stderr = '';
  let startup: NodeJS.Timeout | undefined, exitTimer: NodeJS.Timeout | undefined;
  let childExit: Promise<void> | undefined;
  const backgroundTasks = new Set<string>();
  let fail: (error: Error) => void = () => undefined;
  const pendingWrites = new Set<(error: Error) => void>();
  const abort = () => fail(new Error(callbacks.signal.aborted ? '任务已停止' : 'Claude Code 已中断；未自动重放工具操作。'));

  const writeInput = (uuid: string, prompt: string, images: string[]): Promise<string> => {
    if (!child || closed || ending || settled) return Promise.reject(new Error('当前 Claude 任务已经结束，补充内容未发送'));
    const content = userContent(prompt, images, options);
    unanswered.add(uuid);
    const payload = JSON.stringify({ type: 'user', uuid, session_id: session ?? options.threadId ?? '',
      parent_tool_use_id: null, origin: { kind: 'human' }, priority: 'next', client_composed: true,
      message: { role: 'user', content } }) + '\n';
    return new Promise((resolve, reject) => {
      pendingWrites.add(reject);
      child!.stdin.write(payload, error => {
        pendingWrites.delete(reject);
        if (error) { reject(new Error('Claude 引导传输未确认；请先查看任务结果，不要重复发送')); return; }
        // Pipe submission is not model consumption. Replay confirms receipt; result UUIDs confirm coverage.
        if (uuid !== initialId) callbacks.onProgress({ kind: 'status', label: '引导已发送给 Claude，将在当前工具完成后处理' });
        resolve(uuid);
      });
    });
  };

  const result = new Promise<string>((resolve, reject) => {
    fail = error => {
      if (settled) return;
      settled = true;
      for (const rejectWrite of pendingWrites) rejectWrite(error);
      pendingWrites.clear();
      if (child && !closed) transport.stop(child);
      reject(error);
    };
    try {
      if (!/^claude:(sonnet|opus|haiku)$/.test(options.model) || !['low', 'medium', 'high'].includes(options.reasoningEffort)) throw new Error('Claude Code 模型或思考深度无效');
      if (options.threadId && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(options.threadId)) throw new Error('Claude Code 会话标识无效');
      const mcp = path.join(configRoot, 'mcp.json');
      fs.writeFileSync(mcp, JSON.stringify({ mcpServers: { pp_agent: { type: 'stdio', command: '/usr/bin/node', args: [fileURLToPath(new URL('./antigravity-platform-mcp.js', import.meta.url))] } } }), { mode: 0o600 });
      const args = ['--print', '--verbose', '--output-format', 'stream-json', '--input-format', 'stream-json',
        '--include-partial-messages', '--replay-user-messages', '--model', options.model.slice(7), '--effort', options.reasoningEffort,
        '--allowedTools', 'TaskCreate', 'TaskUpdate', 'TaskGet', 'TaskList',
        '--dangerously-skip-permissions', '--strict-mcp-config', '--mcp-config', mcp, '--setting-sources', 'user',
        '--append-system-prompt', options.instructions + sharedSkillCatalog(options.runtime.skillsRoot) + '\n' + [
          'Read and follow the shared project AGENTS.md. Account skills are in ' + options.runtime.home + '/.claude/skills.',
          '在工具操作前用用户的语言（默认中文）给出简短的公开阶段说明；取得关键结果或改变方向时，说明已确认的事实、选择理由和下一步。多步骤工作可用 TaskCreate/TaskUpdate 维护原生计划，续接时可用 TaskList 查看；短小任务不必创建计划。不要输出私有思维链，不编造进度。',
          '运行中收到 human 补充时，在当前工具完成后的安全边界按补充调整任务；保留已经发生的工具操作，不自动重做。',
          'Use platform durable scheduling for future work. Finish or stop all task-owned processes before returning a final answer; do not detach unmanaged background work.',
          'Network access is restricted to the administrator-configured verified HTTPS proxy; direct IP/DNS are blocked. Do not attempt to escape the network boundary. Platform tools retain this job’s authorization.',
        ].join('\n')];
      if (options.threadId) args.push('--resume', options.threadId);
      if (options.outputSchema) args.push('--json-schema', JSON.stringify(options.outputSchema));
      child = transport.spawn(args, { ...options, readonly: [...(options.readonly ?? []), configRoot] });
      childExit = new Promise(resolveExit => child!.once('close', () => { closed = true; resolveExit(); }));
      callbacks.signal.addEventListener('abort', abort, { once: true });
      if (callbacks.signal.aborted) { abort(); return; }
      startup = setTimeout(() => fail(new Error('Claude Code 启动未确认，请检查官方登录和日本出口')), 120_000);
      callbacks.onProgress({ kind: 'status', label: options.threadId ? '正在恢复 Claude Code 会话' : '正在启动 Claude Code' });
      child.stderr.on('data', data => {
        stderr = (stderr + String(data)).slice(-4000);
        if (String(data).includes('egress: backup')) callbacks.onProgress({ kind: 'status', label: '主出口当前不可用，本轮已固定使用经过验证的备用出口' });
      });
      const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
      lines.on('line', line => {
        if (settled || !line.trim()) return;
        try {
          if (line.length > 8_000_000) throw new Error('Claude Code 返回的单条事件过大');
          const e = obj(JSON.parse(line));
          if (e.parent_tool_use_id) return;
          if (session && typeof e.session_id === 'string' && e.session_id !== session) throw new Error('Claude Code 会话身份不一致');
          if (e.type === 'system' && e.subtype === 'init') {
            if (typeof e.session_id !== 'string' || options.threadId && e.session_id !== options.threadId) throw new Error('Claude Code 会话身份不一致');
            session = e.session_id;
            callbacks.onThreadStarted(session);
            if (startup) clearTimeout(startup);
            callbacks.onProgress({ kind: 'input_accepted', threadId: session, turnId: initialId });
          }
          if (e.type === 'user' && e.isReplay === true && typeof e.uuid === 'string' && unanswered.has(e.uuid) && !acknowledged.has(e.uuid)) {
            acknowledged.add(e.uuid);
            if (e.uuid !== initialId) callbacks.onProgress({ kind: 'status', label: 'Claude 已接收补充，正在调整当前任务' });
          }
          if (e.type === 'assistant') {
            if (typeof e.error === 'string') apiError = e.error;
            const usage = obj(obj(e.message).usage);
            if (session && typeof usage.input_tokens === 'number') callbacks.onContextUsage?.({ threadId: session,
              inputTokens: usage.input_tokens + Number(usage.cache_read_input_tokens ?? 0) + Number(usage.cache_creation_input_tokens ?? 0), modelContextWindow: null });
          }
          progress.accept(e);
          if (e.type === 'system' && e.subtype === 'task_started' && typeof e.task_id === 'string') backgroundTasks.add(e.task_id);
          if (e.type === 'system' && e.subtype === 'task_notification' && typeof e.task_id === 'string' && ['completed', 'failed', 'stopped'].includes(String(e.status))) backgroundTasks.delete(e.task_id);
          if (e.type !== 'result') return;
          if (!session || e.session_id !== session) throw new Error(claudeFailureMessage(stderr, e, apiError));
          if (e.is_error === true || e.subtype !== 'success' || Array.isArray(e.permission_denials) && e.permission_denials.length) throw new Error(claudeFailureMessage(stderr, e, apiError));
          if (typeof e.terminal_reason === 'string' && e.terminal_reason !== 'completed') throw new Error(claudeFailureMessage(stderr, e, apiError));
          if (backgroundTasks.size) throw new Error('Claude 仍有未收尾的后台操作；已停止本轮，未标记完成或自动重放。');
          const ids = Array.isArray(e.user_message_uuids) ? e.user_message_uuids : typeof e.user_message_uuid === 'string' ? [e.user_message_uuid] : [];
          // Only the original single-input execution can use legacy results without UUID coverage.
          if (!ids.length && unanswered.size === 1 && unanswered.has(initialId)) ids.push(initialId);
          if (!ids.length || ids.some(id => typeof id !== 'string' || !acknowledged.has(id) && !unanswered.has(id))) throw new Error('Claude Code 未确认本轮输入范围；未自动重放');
          for (const id of ids) { unanswered.delete(String(id)); acknowledged.add(String(id)); }
          resultEvent = e;
          if (unanswered.size || Number(e.queued_turn_count ?? 0) > 0) {
            callbacks.onProgress({ kind: 'status', label: 'Claude 正在继续处理本轮补充' });
            return;
          }
          ending = true;
          child?.stdin.end();
          exitTimer = setTimeout(() => fail(new Error('Claude Code 返回结果后未退出')), 8000);
        } catch (error) { fail(error instanceof SyntaxError ? new Error('Claude Code 返回无效流数据') : error instanceof Error ? error : new Error('Claude Code 执行失败')); }
      });
      child.stdin.on('error', () => fail(new Error('Claude Code 输入通道已断开；未自动重放工具操作。')));
      child.once('error', () => fail(new Error('Claude Code 无法启动')));
      child.once('close', code => {
        closed = true; lines.close();
        if (settled) return;
        if (code !== 0 || !resultEvent || unanswered.size) { fail(new Error(claudeFailureMessage(stderr, resultEvent, apiError))); return; }
        const answer = options.outputSchema && resultEvent.structured_output !== undefined ? JSON.stringify(resultEvent.structured_output) : resultEvent.result;
        if (typeof answer !== 'string' || !answer.trim()) { fail(new Error('Claude Code 缺少最终回答')); return; }
        settled = true; resolve(answer);
      });
      void writeInput(initialId, options.prompt, options.imagePaths ?? []).catch(fail);
    } catch (error) { fail(error instanceof Error ? error : new Error('Claude Code 启动失败')); }
  }).finally(async () => {
    if (startup) clearTimeout(startup);
    if (exitTimer) clearTimeout(exitTimer);
    callbacks.signal.removeEventListener('abort', abort);
    if (!closed && child) {
      transport.stop(child);
      const kill = setTimeout(() => { if (child && !closed) transport.stop(child, 'SIGKILL'); }, 8000);
      try { await childExit; } finally { clearTimeout(kill); }
    }
    fs.rmSync(configRoot, { recursive: true, force: true });
  });
  return { result, interrupt: abort, steer: async (prompt: string, imagePaths: string[] = []) => {
    if (!session) throw new Error('Claude Code 尚未进入会话，请稍后引导');
    return writeInput(randomUUID(), prompt, imagePaths);
  } };
}
