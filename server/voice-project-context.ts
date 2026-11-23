import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { getEncoding } from 'js-tiktoken';
import { z } from 'zod';
import { HOST_ROOT_USER_ID } from './host-root-user.js';
import { HOST_EXECUTOR_ID } from './remote-worker-protocol.js';

const encoding = getEncoding('o200k_base');
export const VOICE_CONTEXT_MANIFEST = '.pp-agent/voice-context.json';
const sourceSchema = z.object({
  path: z.string().min(1).max(240),
  latest: z.boolean().optional(),
  suffix: z.string().regex(/^[\w.-]*\.md$/).default('.md'),
  maxTokens: z.number().int().min(100).max(3000).default(1200),
});
const manifestSchema = z.object({
  version: z.literal(1),
  conversations: z.record(z.string(), z.object({
    label: z.string().min(1).max(120),
    sources: z.array(sourceSchema).max(12),
  })),
});
export type VoiceProjectContext = {
  status: 'loaded' | 'not_configured' | 'unsupported';
  label?: string;
  loadedAt?: string;
  sources: { path: string; modifiedAt: string; sha256: string; content: string; truncated: boolean }[];
};

// Only explicitly selected project documents are sent to the voice provider.
// Resolve every component without symlinks; never crawl a project or follow an
// imported Markdown link into other projects, account secrets, or source dumps.
function member(root: string, relative: string) {
  if (path.isAbsolute(relative) || relative.includes('\\') || relative.split('/').some(p => !p || p === '.' || p === '..')) throw new Error('语音资料路径无效。');
  let current = root;
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    if (fs.lstatSync(current).isSymbolicLink()) throw new Error('语音资料不能使用符号链接。');
  }
  return current;
}
function readDocument(file: string, limit = 65536) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) throw new Error('语音资料必须是限额内的普通文本文件。');
    const bytes = Buffer.alloc(limit + 1), size = fs.readSync(fd, bytes, 0, bytes.length, 0);
    if (size > limit) throw new Error('语音资料超过读取限额。');
    return { text: bytes.subarray(0, size).toString('utf8'), modifiedAt: stat.mtime.toISOString() };
  } finally { fs.closeSync(fd); }
}
function excerpt(text: string, budget: number) {
  const tokens = encoding.encode(text);
  if (tokens.length <= budget) return { content: text, truncated: false };
  const half = Math.floor((budget - 30) / 2);
  return { content: encoding.decode(tokens.slice(0, half)) + '\n[中段省略；需细节时委派原 Agent 读取来源]\n' + encoding.decode(tokens.slice(-half)), truncated: true };
}
export function loadVoiceProjectContext(root: string, conversationId: string): VoiceProjectContext {
  if (!/^[a-zA-Z0-9-]{1,80}$/.test(conversationId)) throw new Error('语音会话标识无效。');
  let manifest: ReturnType<typeof manifestSchema.parse> = {version:1,conversations:{}};
  try { manifest = manifestSchema.parse(JSON.parse(readDocument(member(root, VOICE_CONTEXT_MANIFEST)).text)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('语音上下文配置不可读取，请先修复项目资料配置。');
  }
  const config = manifest.conversations[conversationId];
  const result: VoiceProjectContext = { status: 'loaded', label: config?.label, loadedAt: new Date().toISOString(), sources: [] };
  const ownNote = `.pp-agent/voice/${conversationId}.md`;
  const addSource = (relative: string, budget: number) => {
    const doc = readDocument(member(root, relative));
    const item = { path: relative, modifiedAt: doc.modifiedAt, sha256: crypto.createHash('sha256').update(doc.text).digest('hex'), ...excerpt(doc.text, budget) };
    const index = result.sources.findIndex(s => s.path === relative);
    if (index < 0) result.sources.push(item);
    else result.sources[index] = item; // Explicit budgets may refine built-ins, without duplicate context.
  };
  // A useful default for every server conversation. The private continuity
  // note is owned by this conversation; never read another conversation's note.
  for (const [relative, budget] of [[ownNote,1800],['README.md',700],['AGENTS.md',500]] as const) {
    try {
      addSource(relative, budget);
    } catch(error) { if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error; }
  }
  for (const source of config?.sources ?? []) {
    let relative = source.path;
    // The same current-conversation note is safe whether automatic or explicitly
    // selected by its maintenance Agent. Never allow another hidden file/directory.
    if ((relative !== ownNote || source.latest) && relative.split('/').some(p => p.startsWith('.'))) throw new Error('语音来源仅支持项目内显式选择的 Markdown 资料。');
    if (source.latest) {
      const directory = member(root, relative);
      const names = fs.readdirSync(directory);
      if (names.length > 1000) throw new Error('语音资料目录过大，请使用专用摘要目录。');
      const name = names.filter(n => /^\d{4}-\d{2}-\d{2}/.test(n) && n.endsWith(source.suffix)).sort().at(-1);
      if (!name) continue; // A new session/review directory may legitimately be empty.
      relative += '/' + name;
    }
    if (!/\.md$/i.test(relative)) throw new Error('语音来源仅支持项目内显式选择的 Markdown 资料。');
    addSource(relative, source.maxTokens);
  }
  // Preserve every source and its provenance, proportionally shorten excerpts
  // if needed. The remaining startup budget is reserved for current dialogue.
  if (!result.sources.length) result.status='not_configured';
  while (encoding.encode(JSON.stringify(result)).length > 4800) {
    const largest = result.sources.reduce((a, b) => a.content.length > b.content.length ? a : b);
    const tokens = encoding.encode(largest.content).length;
    if (tokens < 100) throw new Error('语音资料索引超过预算。');
    Object.assign(largest, excerpt(largest.content, Math.floor(tokens * .8)));
  }
  return result;
}

export function loadHostVoiceProjectContext(databasePath: string, userId: string, conversationId: string, projectId: string) {
  if (userId !== HOST_ROOT_USER_ID) throw new Error('语音项目权限不足。');
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = db.prepare(`SELECT p.root_path FROM projects p JOIN conversations c ON c.project_id=p.id
      WHERE c.id=? AND c.user_id=? AND p.id=? AND p.user_id=? AND p.executor_id=?
      AND p.archived_at IS NULL AND c.archived_at IS NULL AND c.deleted_at IS NULL AND c.deletion_state='active'`)
      .get(conversationId, userId, projectId, userId, HOST_EXECUTOR_ID) as {root_path: string} | undefined;
    if (!row || !path.isAbsolute(row.root_path)) throw new Error('语音项目身份已变化。');
    return loadVoiceProjectContext(fs.realpathSync(row.root_path), conversationId);
  } finally { db.close(); }
}
