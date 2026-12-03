import type { Socket } from "node:net";
import type { HostRootClientMessage, HostRootServerMessage } from "./host-root-protocol.js";
import { createTaskMemoryScope, finishTaskMemoryScope, resolveTenantMemoryPid } from "./task-memory-scope.js";
import { taskMemoryEnabled, taskMemoryErrorCode } from "./task-memory.js";

type MemoryRequest = Extract<HostRootClientMessage, { type: "memory_scope_attach" | "memory_scope_finish" }>;

export class TenantMemoryRequests {
  private readonly owners = new Map<string, string>();
  async handle(message: MemoryRequest, socket: Socket): Promise<void> {
    const requestId = message.requestId;
    let response: HostRootServerMessage;
    try {
      if (message.type === "memory_scope_attach") {
        const target = message.target;
        if (!taskMemoryEnabled() || this.owners.has(target.token)) throw new Error("Task memory protection unavailable");
        this.owners.set(target.token, target.userId);
        try {
          const pid = await resolveTenantMemoryPid(target);
          await createTaskMemoryScope(pid, target.token, { tenant: true });
          if (socket.destroyed) {
            await finishTaskMemoryScope(target.token);
            this.owners.delete(target.token);
            return;
          }
        } catch (error) {
          this.owners.delete(target.token);
          throw error;
        }
        response = { type: "memory_scope_ready", requestId };
      } else {
        if (!this.owners.has(message.token) || this.owners.get(message.token) !== message.userId) throw new Error("Unknown task memory scope");
        const result = await finishTaskMemoryScope(message.token);
        this.owners.delete(message.token);
        response = { type: "memory_scope_result", requestId, result };
      }
    } catch (error) {
      response = { type: "request_failed", requestId, message: error instanceof Error ? error.message : "Task memory protection unavailable",
        resourceCode: message.type === "memory_scope_attach" ? taskMemoryErrorCode(error) ?? "MEMORY_GUARD_UNAVAILABLE" : undefined };
    }
    if (!socket.destroyed && !socket.writableEnded) socket.end(JSON.stringify(response) + "\n");
  }
}
