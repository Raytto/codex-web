import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { StorageCatalog } from './storage-catalog.js';
import type { StorageRoots } from './storage-inventory.js';
import { safeStorageMember, assertFileNotOpen } from './storage-file-lifecycle.js';
export const AGY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function agyAccounts(roots: StorageRoots): string[] {
  const root = path.join(path.dirname(roots.hostRootCodexHome), 'agent-accounts', 'antigravity');
  const file = safeStorageMember(root, 'index.json');
  if (!fs.existsSync(file)) return [];
  if (!fs.lstatSync(file).isFile() || fs.statSync(file).size > 1024**2) throw new Error('storage_agy_registry_invalid');
  const index = JSON.parse(fs.readFileSync(file,'utf8'));
  if (!Array.isArray(index.accounts) || index.accounts.some((a: {id:string}) => !AGY_UUID.test(a.id))) throw new Error('storage_agy_registry_invalid');
  return index.accounts.map((a: {id:string}) => a.id);
}
export function agyRoot(catalog: StorageCatalog, roots: StorageRoots, user: string, account: string): string {
  if (user !== roots.hostUserId || !catalog.db.prepare('SELECT 1 FROM users WHERE id=?').get(user)
    || !AGY_UUID.test(account) || !agyAccounts(roots).includes(account)) throw new Error('storage_agy_account_owner');
  return safeStorageMember(path.dirname(roots.hostRootCodexHome), `agent-accounts/antigravity/profiles/${account}/.gemini/antigravity-cli`);
}
export function agyProfile(root: string): string { return path.dirname(path.dirname(root)); }
export function lockAgyProfile(root: string): () => void {
  const profile = agyProfile(root);
  if (fs.realpathSync(profile) !== path.resolve(profile)) throw new Error('storage_agy_profile_alias');
  const fd = fs.openSync(path.join(profile,'.pp-agent-agy.lock'),fs.constants.O_CREAT|fs.constants.O_RDWR|fs.constants.O_NOFOLLOW,0o600);
  try { execFileSync('flock',['--exclusive','--nonblock','3'],{stdio:['ignore','ignore','pipe',fd]}); }
  catch { fs.closeSync(fd); throw new Error('storage_agy_runtime_active'); }
  return () => fs.closeSync(fd);
}
export function assertAgyIdle(root: string, files: string[] = []): void {
  const profile = agyProfile(root);
  for (const pid of fs.readdirSync('/proc').filter(n => /^\d+$/.test(n) && Number(n) !== process.pid)) {
    try {
      const command = fs.readFileSync(`/proc/${pid}/cmdline`,'utf8').split('\0');
      if (command.some(s => /(?:^|[/\\])(?:agy|antigravity)(?:\.exe)?$/.test(s))) {
        const env = fs.readFileSync(`/proc/${pid}/environ`,'utf8').split('\0');
        if (env.includes(`HOME=${profile}`)) throw new Error('storage_agy_unmanaged_runtime_active');
      }
    } catch (error) { if (!['ENOENT','ESRCH'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error; }
  }
  for (const file of files) assertFileNotOpen(file);
}
