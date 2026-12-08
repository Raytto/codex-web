import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DeploymentDetails } from "../src/deployment-progress";
import type { DeploymentStatus } from "../src/api";

test("waiting for running jobs shows task diagnostics without the timeout reminder", (t) => {
  t.mock.method(Date, "now", () => Date.parse("2026-12-01T02:46:24Z"));
  const status: DeploymentStatus = {
    phase: "waiting_for_jobs",
    status: "ready",
    message: "等待任务空闲后更新，期间仍可正常发起任务。",
    requestId: 1,
    targetSha: null,
    runningJobCount: 1,
    blockers: [{
      jobId: "job-1",
      title: "测试任务",
      executor: "test-desktop",
      startedAt: "2026-12-01T00:00:00Z",
      lastActivityAt: "2026-12-01T02:46:00Z",
    }],
  };
  const html = renderToStaticMarkup(createElement(DeploymentDetails, { status }));
  assert.match(html, /等待完成：1 个任务/);
  assert.match(html, /测试任务/);
  assert.match(html, /test-desktop · 已运行 166 分 24 秒 · 上次更新于/);
  assert.doesNotMatch(html, /排空最多等待|2\s*小时|等待超时会延期发布/);
});
