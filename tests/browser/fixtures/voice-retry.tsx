import { useState } from "react";
import { createRoot } from "react-dom/client";
import { api, type PendingPrompt } from "../../../src/api";
import { useVoiceInput } from "../../../src/conversation/useVoiceInput";
import { ConversationVoicePanel } from "../../../src/conversation/ConversationVoiceInput";
import { PendingVoiceStatus } from "../../../src/conversation/VoiceRecovery";
import "../../../src/styles.css";

const edit = location.search === "?edit";
const revision = "fixture-v1";
function Fixture() {
  const [text, setText] = useState("原草稿");
  const [pending, setPending] = useState<PendingPrompt | null>(null);
  const voice = useVoiceInput({
    accountId: "fixture", conversationId: "c", draftScope: "main-composer", persistDraft: true,
    draftText: text, attachmentNames: ["sample.txt"],
    pendingPromptId: edit ? "p" : undefined, pendingEditRevision: revision,
    pendingEdit: edit ? () => ({ expectedUpdatedAt: revision, insertAt: 1, files: [], removedFileIds: [], transcriptionIds: [] }) : undefined,
    onTranscript: value => setText(old => old + value),
    onSendRecording: async (audio, filename, session, ids, upload) => {
      const received = session.edit
        ? await api.sendPendingVoiceEdit("c", "p", session.edit, audio, filename,
          session.clientRecordingId, session.draftText, "", upload)
        : await api.sendVoiceMessage("c", audio, filename, session.clientRecordingId, session.draftText, "", ids, upload);
      setPending(received.pendingPrompt);
    },
  });
  const submission = pending?.voiceSubmission;
  const status = pending && <PendingVoiceStatus prompt={pending} disabled={false} onDiscard={edit ? undefined : () => setPending(null)}
    onRetry={async (prompt, provider) => {
      await api.retryVoiceMessage("c", prompt.id, prompt.voiceSubmission!, provider);
      setPending(null);
    }} />;
  return <main style={{ margin: "16px auto", width: "min(680px, calc(100% - 24px))" }}>
    {submission && (edit ? <section className="pending-queue"><div className="pending-queue-list">
      <article className="pending-queue-item"><span /><span className="pending-queue-label">编辑中的任务</span>
        <span className="pending-queue-actions"><button onClick={() => setPending(null)}>删除</button></span>{status}
      </article>
    </div></section> : <article className="message user voice-message voice-slot">
      <div className="message-body"><span className="voice-slot-status">{status}</span><p>{text}</p></div>
    </article>)}
    <section className="composer expanded">
      <textarea value={text} readOnly />
      <ConversationVoicePanel voice={voice} onStart={() => void voice.start()} />
      {voice.state === "recording" && <button onClick={() => voice.finish(true)}>发送语音</button>}
      {voice.canSendPending && <button className="send-button" onClick={voice.sendPending}>{edit ? "确认" : "发送"}</button>}
    </section>
  </main>;
}

createRoot(document.querySelector("#root")!).render(<Fixture />);
