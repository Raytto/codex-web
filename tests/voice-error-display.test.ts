import assert from "node:assert/strict";
import test from "node:test";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConversationVoicePanel } from "../src/conversation/ConversationVoiceInput.js";

test("a retained recording shows the same failure once, keeping distinct alerts and retry controls", () => {
  type Voice = ComponentProps<typeof ConversationVoicePanel>["voice"];
  const render = (error: string, lastError?: string) => renderToStaticMarkup(createElement(ConversationVoicePanel, {
    voice: { state: "idle", error, pendingDraft: lastError ? { lastError } : null, retryPending() {}, discardPending() {} } as Voice,
  }));
  const retained = render("稍后重试", "稍后重试");
  assert.equal(retained.split("稍后重试").length, 2);
  assert.match(retained, /重试识别语音/);
  assert.match(retained, /删除保留的语音/);
  assert.match(render("新错误", "旧错误"), /旧错误.*新错误/);
  assert.match(render("独立错误"), /role="alert".*独立错误/);
});

test("speech progress stays ordered and only a panel with its own start action gets a microphone", () => {
  type Voice = ComponentProps<typeof ConversationVoicePanel>["voice"];
  const render = (completed: number, total: number, start: boolean, canStart = true) => renderToStaticMarkup(
    createElement(ConversationVoicePanel, {
      voice: { state: "transcribing", canStart, clipProgress: { completed, total } } as Voice,
      onStart: start ? () => {} : undefined,
    }),
  );
  assert.match(render(0, 2, true), /0\/2/);
  assert.match(render(1, 2, true), /1\/2/);
  assert.equal(render(0, 2, true).split('aria-label="语音输入"').length, 2);
  assert.doesNotMatch(render(0, 2, false), /aria-label="语音输入"/);
  assert.doesNotMatch(render(0, 2, true, false), /aria-label="语音输入"/);
  assert.doesNotMatch(render(0, 1, true), /0\/1/);
  assert.doesNotMatch(render(2, 2, true), /2\/2/);
});
