import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { tenantIdentityForUser } from "./tenant-identities.js";

export function uploadBasename(name: string): string {
  if (!name || name === "." || name === ".." || /[/\\\0]/.test(name) || path.basename(name) !== name) {
    throw new Error("Invalid upload basename");
  }
  return name;
}

/** Pin each directory before descending; never follow a tenant-controlled link. */
export async function openUploadDirectory(root: string, segments: string[] = []): Promise<fs.promises.FileHandle> {
  let directory = await fs.promises.open(root, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try {
    for (const segment of segments) {
      const next = await fs.promises.open(`/proc/self/fd/${directory.fd}/${uploadBasename(segment)}`,
        fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
      await directory.close();
      directory = next;
    }
    return directory;
  } catch (error) {
    await directory.close();
    throw error;
  }
}

/** Only the pinned, completed inode receives access; partials remain private. */
export function grantCompletedUploadAccess(file: fs.promises.FileHandle, userId: string): void {
  const stat = fs.fstatSync(file.fd);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error("Unsafe completed upload inode");
  const identity = tenantIdentityForUser(userId);
  // The owner is the Web service. Named ACLs use the existing execution identity
  // registry, never a request parameter or a display name. Other stays closed.
  const acl = identity
    ? `u::rw-,u:${identity.uid}:rw-,g::---,m::rw-,o::---`
    : "u::rw-,g::---,o::---";
  const result = spawnSync("setfacl", ["--set", acl, "/proc/self/fd/3"], {
    stdio: ["ignore", "ignore", "pipe", file.fd], encoding: "utf8", timeout: 10_000,
  });
  if (result.error || result.status !== 0) throw new Error("Completed upload permission setup failed");
}

/** Restore the conversation writer's named ACL after a restrictive directory
 * mode masked inherited rights. Codex itself protects its metadata mounts.
 * Do not recurse into inputs or config, or grant the Unix group access.
 */
export async function prepareTenantSandbox(tenantRoot: string, userId: string, conversationId: string): Promise<void> {
  const identity = tenantIdentityForUser(userId);
  if (!identity || process.platform !== "linux") return;
  const conversation = await openUploadDirectory(tenantRoot, [userId, "conversations", conversationId]);
  try {
    const output = await fs.promises.open(`/proc/self/fd/${conversation.fd}/outputs`, fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    try {
      for (const directory of [conversation, output]) {
        const stat = await directory.stat();
        if (stat.uid !== process.getuid?.()) continue; // Existing tenant-owned directories already grant owner access.
        const acl = `u::rwx,u:${identity.uid}:rwx,g::---,m::rwx,o::---`;
        const result = spawnSync("setfacl", ["--set", acl, "/proc/self/fd/3"], {
          stdio: ["ignore", "ignore", "pipe", directory.fd], timeout: 10_000,
        });
        if (result.error || result.status !== 0) throw new Error("无法准备当前租户的会话工作目录");
      }
    } finally { await output.close(); }
  } finally { await conversation.close(); }
}
