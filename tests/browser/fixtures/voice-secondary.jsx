// Loaded by the isolated voice-secondary Vite harness. Only these test exports
// and network boundaries are substituted; forms and recorder hooks are real.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { SearchVoiceInput } from "../../../src/App";
import { ReaderAskBubble } from "../../../src/reader-ask";
import { IdeaForm, ResourceForm } from "../../../src/para";
import { api } from "../../../src/api";
import { para } from "../../../src/para-api";
import { opportunities } from "../../../src/opportunity-api";
import { activateOpportunityUploads, queueOpportunityRecording, retryOpportunityUpload } from "../../../src/opportunity-voice-uploads";
import { getVoiceDraft } from "../../../src/conversation/voice-draft-store";
import { OpportunityUploadStatus } from "../../../src/opportunity-upload-status";
import "../../../src/styles.css";

const test = window.secondary = {
  requests: [], saves: [], sends: [], uploads: [], failSend: false,
  switchTo: () => {}, retry: retryOpportunityUpload,
  firstDraft: () => getVoiceDraft("example", "para:one:idea", null),
  queue: (card, id) => queueOpportunityRecording(card, card, {
    id, accountId: "example", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    draftText: "", blob: new Blob(["fixture"]), fileName: "fixture.webm", retryCount: 0,
  }),
};
api.transcribeAudio = (_blob, _file, options) => new Promise((resolve, reject) => {
  options.onUploadComplete?.();
  test.requests.push({
    id: options.clientRecordingId, projectId: options.projectId, purpose: options.purpose,
    done: (text) => resolve({ text, transcriptionId: "text-" + text }),
    fail: () => reject(new Error("录音识别暂时失败")),
  });
});
api.conversation = async () => ({ messages: [], jobEvents: [] });
api.conversationActivity = async () => ({ jobEvents: [] });
api.agentOptions = async () => ({
  defaults: { model: "example", reasoningEffort: "medium" },
  models: [{ id: "example", label: "测试模型", reasoningEfforts: ["medium"] }],
  reasoningEfforts: [{ id: "medium", label: "中" }],
});
api.sendMessage = async (id, text, _files, quote, _flag, ids) => {
  test.sends.push({ id, text, quote, ids });
  if (test.failSend) throw new Error("发送失败");
  return {};
};
para.createProject = async (_id, { title }) => { test.saves.push(title); return { project: {} }; };
para.upload = async (_id, form) => { test.saves.push(form.get("body")); };
opportunities.voiceFeedback = (card, _blob, _name, id) => new Promise((resolve, reject) => {
  test.uploads.push({ card, id, done: () => resolve({ submission: { id, state: "processing" } }), fail: () => reject(new Error("上传中断")) });
});
opportunities.detail = async () => ({ voiceFeedback: [] });

const mode = location.search.slice(1);
if (mode === "opportunity") activateOpportunityUploads("example");
function Fixture() {
  const [target, setTarget] = useState("one");
  const [query, setQuery] = useState("");
  test.switchTo = setTarget;
  const close = () => {};
  if (mode === "idea") return <IdeaForm key={target} accountId="example" stage="idea" boardId={target} onClose={close} onCreated={close} />;
  if (mode === "resource") return <ResourceForm accountId="example" data={{ board: { id: "one" }, resources: [] }} onClose={close} onSaved={close} />;
  if (mode === "reader") return <ReaderAskBubble conversationId={target} conversationTitle="会话" quoteExcerpt="引文" userInitials="U" open onClose={close} />;
  if (mode === "opportunity") return <OpportunityUploadStatus accountId="example" />;
  return <div className="search-box">
    <input aria-label="搜索" value={query} onChange={event => setQuery(event.target.value)} />
    <SearchVoiceInput query={query} projectId={target} key={target} onClear={() => setQuery("")}
      onTranscript={text => setQuery(current => current ? current + " " + text : text)} />
  </div>;
}
createRoot(document.getElementById("root")).render(<StrictMode><Fixture /></StrictMode>);
