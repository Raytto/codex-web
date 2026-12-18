import type { AgentSelection } from "../api";

type Choice = {
  confirmed?: AgentSelection;
  pending?: AgentSelection;
  error?: string;
  explicit?: boolean;
};

// Both PUT routes also update the account's last-used preference. Serialize
// writes within this Workspace, but only lock submission in the affected scope.
export class AgentSelectionQueue {
  private choices = new Map<string, Choice>();
  private tail = Promise.resolve();

  constructor(private readonly changed: () => void) {}

  // Reusing an empty conversation with a pending PUT would also inherit its
  // not-yet-committed selection in a newly opened composer.
  hasPending() {
    return Array.from(this.choices.values()).some(choice => choice.pending);
  }

  get(scope: string) {
    return this.choices.get(scope);
  }

  private replace(scope: string, choice: Choice) {
    this.choices.set(scope, choice);
    this.changed();
  }

  // Snapshot identity changes at both ends of a write. A read started before
  // or during a save must never restore its old value, even after the PUT ends.
  beginRead(scope: string) {
    const snapshot = this.get(scope);
    return (confirmed: AgentSelection) => {
      if (!snapshot?.pending && this.get(scope) === snapshot) {
        this.replace(scope, { confirmed, error: snapshot?.error });
      }
    };
  }

  opened(scope: string, confirmed: AgentSelection) {
    // A choice made while POST /conversations was in flight will be written
    // against the returned id. The POST supplies only its rollback baseline.
    this.replace(scope, { ...this.get(scope), confirmed });
  }

  clearError(scope: string) {
    this.replace(scope, { ...this.get(scope), error: undefined });
  }

  save(scope: string, selection: AgentSelection, write: () => Promise<AgentSelection>) {
    const pending = { ...selection };
    this.replace(scope, { ...this.get(scope), pending, error: undefined });
    this.tail = this.tail.then(async () => {
      if (this.get(scope)?.pending !== pending) return;
      try {
        const confirmed = await write();
        const current = this.get(scope)!;
        // Remember a successful intermediate write for rollback, without
        // showing it over a newer choice or enabling Send prematurely.
        this.replace(scope, { confirmed, explicit: true, pending: current.pending === pending ? undefined : current.pending });
      } catch (reason) {
        const current = this.get(scope)!;
        if (current.pending !== pending) return;
        const message = reason instanceof Error ? reason.message : "请稍后重试";
        this.replace(scope, { ...current, pending: undefined, error: `模型设置保存失败，已恢复上次确认的选择。请重新选择。\n${message}` });
      }
    });
    return this.tail;
  }
}
