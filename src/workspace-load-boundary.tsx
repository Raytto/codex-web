import { Component, type ReactNode } from "react";

export class WorkspaceLoadBoundary extends Component<{ children: ReactNode; onBack: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return <main className="workspace">
      <section className="ui-dialog" role="alert">
        <p>定时任务页面加载失败。可以返回聊天，或刷新后重试。</p>
        <button type="button" onClick={this.props.onBack}>返回聊天</button>
        <button type="button" onClick={() => window.location.reload()}>刷新页面</button>
      </section>
    </main>;
  }
}
