import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
export function claudeVersion(): string {
  const version = process.env.CODEX_WEB_CLAUDE_VERSION || '';
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Claude Code 固定版本未配置。');
  return version;
}
export type ClaudeRuntime = { home: string; executable: string; accountId: string; skillsRoot?: string };
export type ClaudeLaunch = { runtime: ClaudeRuntime; cwd: string; writable?: string[]; readonly?: string[]; env?: NodeJS.ProcessEnv; terminal?: boolean };
export function claudeExecutable(root: string): string { return path.join(root, 'runtime', claudeVersion(), 'package', 'claude'); }
export function spawnClaude(args: string[], options: ClaudeLaunch): ChildProcessWithoutNullStreams {
  if (process.platform !== 'linux' || process.getuid?.() !== 0) throw new Error('此节点尚未配置 Claude Code 的严格日本出口。');
  const executable = fs.realpathSync(options.runtime.executable);
  const home = fs.realpathSync(options.runtime.home);
  const launch = fs.mkdtempSync('/tmp/pp-claude-spec-');
  const spec = path.join(launch, `${randomUUID()}.json`);
  const release = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  
  // The installed launcher is root-owned; application releases do not run mutable project scripts.
  const launcher = process.env.CODEX_WEB_CLAUDE_LAUNCHER || '';
  if (!launcher || !path.isAbsolute(launcher)) throw new Error('Claude Code 隔离启动器未配置。');
  const launcherStat = fs.lstatSync(launcher);
  if (!launcherStat.isFile() || launcherStat.isSymbolicLink() || launcherStat.uid !== 0 || (launcherStat.mode & 0o022)) throw new Error('Claude Code 隔离启动器权限无效。');
  if (!fs.existsSync(launcher)) throw new Error('Claude Code 网络封闭边界尚未安装。');

  fs.writeFileSync(spec, JSON.stringify({ cwd: fs.realpathSync(options.cwd), profile: home,
    writable: [...new Set(options.writable ?? [])].map(p => fs.realpathSync(p)),
    skillsRoot: options.runtime.skillsRoot ? fs.realpathSync(options.runtime.skillsRoot) : undefined,
    readonly: [...new Set([...(options.runtime.skillsRoot ? [options.runtime.skillsRoot] : []),path.dirname(executable), path.join(release,'dist-server'), path.join(release,'node_modules'), ...(options.readonly ?? [])])].map(p => fs.realpathSync(p)) }), { mode: 0o600, flag: 'wx' });
  const quote = (v: string) => "'" + v.replace(/'/g, "'\"'\"'") + "'";
  const command = options.terminal ? ['/usr/bin/script','-q','-e','-f','-c', 'stty cols 1000 rows 80; exec '+[executable,...args].map(quote).join(' '),'/dev/null'] : [executable,...args];
  const child = spawn('/usr/bin/python3', [launcher, '--spec', spec, '--', ...command], {
    cwd: options.cwd, env: { ...process.env, ...options.env }, detached: true, stdio: ['pipe','pipe','pipe'],
  });
  const cleanup = () => fs.rmSync(launch, { recursive:true, force: true }); child.once('close', cleanup); child.once('error', cleanup);
  return child;
}
export async function claudeCommand(args: string[], options: ClaudeLaunch, timeout = 30_000): Promise<{ code: number | null; stdout: string }> {
  const child = spawnClaude(args, options); let stdout = '';
  return new Promise((resolve,reject) => {
    const timer=setTimeout(() => { stopClaude(child); reject(new Error('Claude Code 状态查询超时；未使用其他出口。')); },timeout);
    child.stdout.on('data', data => { stdout += String(data); if(stdout.length>1_000_000){stopClaude(child);reject(new Error('Claude Code 响应过大'));} });
    child.stderr.on('data', () => undefined); // Native errors may contain authorization URLs.
    child.once('error', () => { clearTimeout(timer);reject(new Error('Claude Code 无法启动')); });
    child.once('close', code => { clearTimeout(timer);resolve({ code, stdout }); }); child.stdin.end();
  });
}
export function stopClaude(child: { pid?: number }, signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM'): void {
  if(child.pid)try{process.kill(-child.pid,signal);}catch{/* already stopped */}
}
