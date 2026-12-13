import { isSqliteBusy } from "./sqlite-job-events.js";
import { beforeSteerSubmission } from "./steer-readiness.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AppConfig } from "./config.js";
import { AppDatabase, type ConversationRow, type PendingPromptWithFiles, type StoredAgentSelection } from "./db.js";
import { formatVoiceLexiconTerms } from "./voice-lexicon.js";
import { persistVoiceRecording, removePersistedVoiceRecording, resolveVoiceRecordingPath, sha256File, type PersistedVoiceRecording } from "./voice-recording.js";
import { transcriptionIdentity, type TranscriptionService } from "./transcription.js";
import { resolveInside } from "./paths.js";

type Submission = {
  id: string; user_id: string; conversation_id: string; pending_prompt_id: string | null;
  client_recording_id: string; payload_hash: string; audio_json: string; created_at: string;
  state: "queued" | "processing" | "failed" | "completed" | "cancelled"; error: string | null;
};
export class VoiceSubmissionError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

/** The HTTP acknowledgement owns no transcription promise. SQLite and the
 * persisted recording are the source of truth after navigation or restart. */
export class VoiceSubmissionService {
  private stopped = false;
  private retryTimer?: NodeJS.Timeout;
  private waiting = new Set<string>();
  private workers = new Set<Promise<unknown>>();
  private controllers = new Map<string, AbortController>();
  constructor(private config: AppConfig, private db: AppDatabase, private transcription: Pick<TranscriptionService, "audioRoot" | "transcribe">,
    private changed: (conversationId: string) => void, private ready: () => void,
    private deliver?: (pending: PendingPromptWithFiles) => Promise<unknown>,
    private draftInFlight?: (userId: string, recordingId: string) => Promise<unknown> | undefined) {
    db.sqlite.prepare("UPDATE voice_submissions SET state='queued' WHERE state='processing'").run();
    // An interrupted external delivery may already have been accepted. Never
    // replay it automatically or let the ordinary queue send it a second time.
    db.sqlite.prepare("UPDATE pending_prompts SET steer_state='failed',steer_error=? WHERE steer_state='sending'")
      .run("执行端回执未确认，请核对原任务后再决定是否重新引导。");
    db.sqlite.prepare("UPDATE voice_submissions SET steer_state='failed',steer_error=? WHERE steer_state='sending'")
      .run("引导结果未确认，请核对当前任务后重试或编辑；不会自动重复发送。");
  }
  get(userId: string, recordingId: string): Submission | undefined {
    return this.db.sqlite.prepare("SELECT * FROM voice_submissions WHERE user_id=? AND client_recording_id=?").get(userId, recordingId) as Submission | undefined;
  }
  private nextSlot(conversationId: string): string {
    const last = this.db.sqlite.prepare("SELECT MAX(slot_at) AS last FROM (SELECT slot_at FROM voice_submissions WHERE conversation_id=? UNION ALL SELECT steer_slot_at FROM pending_prompts WHERE conversation_id=? AND steer_state IS NOT NULL)")
      .get(conversationId, conversationId) as { last: string | null };
    return new Date(Math.max(Date.now(), last.last ? Date.parse(last.last) + 1 : 0)).toISOString();
  }
  accept(input: { conversation: ConversationRow; recordingId: string; filePath: string; mimeType: string;
    content: string; quote: string | null; selection: StoredAgentSelection; voiceIds: string[]; maximumBytes: number }): PendingPromptWithFiles | null {
    const { conversation, recordingId } = input;
    const audioHash = sha256File(input.filePath);
    // A retry after a lost acknowledgement may omit browser metadata. The
    // original receipt owns the links; only new submissions consume draft links.
    const payloadHash = crypto.createHash("sha256").update(JSON.stringify([conversation.id, input.content, input.quote, audioHash])).digest("hex");
    const existing = this.get(conversation.user_id, recordingId);
    if (existing) {
      if (existing.payload_hash !== payloadHash) throw new VoiceSubmissionError("同一录音 ID 对应了不同发送内容。");
      // A pagehide save after a lost response can recreate the text we already
      // accepted. Clear only that exact text-only draft, never newer work/files.
      const draft = this.db.getComposerDraft(conversation.id);
      if (draft && draft.content.trim() === input.content && (draft.quote_excerpt ?? "") === (input.quote ?? "")
        && draft.files.length === 0 && this.db.getComposerDraftVoiceTranscriptionIds(conversation.id).length === 0
        && this.db.listActiveResumableUploads(conversation.id).length === 0) {
        this.db.deleteComposerDraft(conversation.id); this.changed(conversation.id);
      }
      return existing.pending_prompt_id ? this.db.getPendingPrompt(existing.pending_prompt_id) ?? null : null;
    }
    const recognized = this.db.getVoiceTranscriptionByClientRecordingId(conversation.user_id, recordingId);
    const receipt = this.db.getVoiceTranscriptionReceipt(conversation.user_id, recordingId);
    const source = recognized ?? receipt;
    if (source && (source.audio_sha256 !== audioHash || source.audio_bytes !== fs.statSync(input.filePath).size)) throw new VoiceSubmissionError("同一录音 ID 对应了不同音频内容。");
    if (recognized && (recognized.submitted_at || (recognized.conversation_id && recognized.conversation_id !== conversation.id))) throw new VoiceSubmissionError("该录音已经发送或属于其他会话。");
    const voiceIds = [...new Set([...this.db.getComposerDraftVoiceTranscriptionIds(conversation.id), ...input.voiceIds])].slice(-20);
    if (!this.db.validateVoiceTranscriptions(voiceIds, conversation.user_id)) throw new VoiceSubmissionError("语音转写记录无效或已经发送。", 400);
    if (this.db.listPendingPrompts(conversation.id, "editing").length) throw new VoiceSubmissionError("请先完成或取消正在编辑的待发送任务。");
    if (this.db.listActiveResumableUploads(conversation.id).length) throw new VoiceSubmissionError("附件尚未上传完成，请完成后再发送。");
    const bytes = fs.statSync(input.filePath).size;
    const reserved = this.db.sqlite.prepare("SELECT COALESCE(SUM(json_extract(audio_json,'$.bytes')),0) AS bytes FROM voice_submissions WHERE user_id=? AND state IN ('queued','processing','failed')").get(conversation.user_id) as { bytes: number };
    if (this.db.sumStoredFileBytesForUser(conversation.user_id) + reserved.bytes + bytes > input.maximumBytes) throw new VoiceSubmissionError("文件存储已达到安全上限。", 413);
    const id = crypto.randomUUID(), pendingId = crypto.randomUUID(), now = new Date().toISOString();
    const audio = persistVoiceRecording({ dataRoot: this.config.dataRoot, sourcePath: input.filePath, userId: conversation.user_id, transcriptionId: id, mimeType: input.mimeType });
    let transactionStarted = false;
    try {
      this.db.sqlite.exec("BEGIN IMMEDIATE"); transactionStarted = true;
      const idle = conversation.external_status !== "running" && !this.db.getActiveJobForConversation(conversation.id)
        && !this.db.listPendingPrompts(conversation.id).length && !this.db.getActiveWakePlan(conversation.id);
      this.db.createPendingPrompt(pendingId, conversation.id, input.content, input.selection, input.quote);
      // Older releases treat editing prompts as non-dispatchable too. A rollback
      // must never execute typed context before its audio has been recognized.
      this.db.sqlite.prepare("UPDATE pending_prompts SET status='editing' WHERE id=?").run(pendingId);
      this.db.sqlite.prepare("UPDATE files SET pending_prompt_id=?,composer_draft_id=NULL WHERE conversation_id=? AND composer_draft_id=?").run(pendingId, conversation.id, conversation.id);
      this.db.deleteComposerDraft(conversation.id);
      this.db.sqlite.prepare("INSERT INTO voice_submissions(id,user_id,conversation_id,pending_prompt_id,client_recording_id,payload_hash,audio_json,state,created_at,updated_at,slot_at) VALUES(?,?,?,?,?,?,?,'queued',?,?,?)")
        .run(id, conversation.user_id, conversation.id, pendingId, recordingId, payloadHash, JSON.stringify(audio), now, now, idle ? this.nextSlot(conversation.id) : null);
      for (const voiceId of voiceIds) this.db.sqlite.prepare("UPDATE voice_transcriptions SET conversation_id=?,project_id=?,pending_prompt_id=?,submitted_at=? WHERE id=? AND user_id=? AND submitted_at IS NULL")
        .run(conversation.id, conversation.project_id, pendingId, now, voiceId, conversation.user_id);
      this.db.sqlite.exec("COMMIT");
    } catch (error) {
      try { if (transactionStarted) this.db.sqlite.exec("ROLLBACK"); }
      finally { removePersistedVoiceRecording(this.config.dataRoot, audio.relativePath); }
      throw error;
    }
    console.info("[voice-timing]", JSON.stringify({ at: new Date().toISOString(), stage: "submission_accepted", submissionId: id, audioId: path.basename(input.filePath).split(".")[0] }));
    this.changed(conversation.id);
    return this.db.getPendingPrompt(pendingId)!;
  }
  requestSteer(userId: string, pendingId: string, action: "steer" | "insert", targetJobId: string | null = null): PendingPromptWithFiles {
    const pending = this.db.getPendingPromptForUser(pendingId, userId);
    const voice = pending?.voiceSubmission;
    if (pending && !voice && action === "steer" && targetJobId) {
      if (pending.steer_state === "sending" || pending.steer_state === "requested") return pending;
      const result = this.db.sqlite.prepare(`UPDATE pending_prompts SET status='editing',steer_state='requested',steer_error=NULL,
        target_job_id=?,steer_slot_at=COALESCE(steer_slot_at,?) WHERE id=? AND (status='queued' OR steer_state='failed')`)
        .run(targetJobId, this.nextSlot(pending.conversation_id), pending.id);
      if (!result.changes) throw new VoiceSubmissionError("请先完成编辑。");
      this.changed(pending.conversation_id);
      return this.db.getPendingPrompt(pending.id)!;
    }
    if (!pending || !voice || voice.state === "cancelled") throw new VoiceSubmissionError("语音消息已经变化，请刷新后重试。");
    if (voice.steer_state === "requested" || voice.steer_state === "sending") return pending;
    if (voice.state === "failed") throw new VoiceSubmissionError("请先重试语音识别。");
    this.db.sqlite.prepare("UPDATE voice_submissions SET steer_state='requested',steer_action=?,steer_error=NULL,slot_at=COALESCE(slot_at,?),target_job_id=?,updated_at=? WHERE id=?")
      .run(action, this.nextSlot(pending.conversation_id), targetJobId, new Date().toISOString(), voice.id);
    this.changed(pending.conversation_id);
    return this.db.getPendingPrompt(pendingId)!;
  }
  private waitForTarget(id: string): void {
    this.waiting.add(id);
    if (!this.stopped && !this.retryTimer) {
      this.retryTimer = setTimeout(() => {
        this.retryTimer = undefined;
        this.waiting.clear();
        if (!this.stopped) this.track(this.dispatchRequested().catch(error => {
          if (isSqliteBusy(error)) this.waitForTarget(id);
          else console.error("[pending-steer] Unable to resume pending deliveries", error instanceof Error ? error.name : "Error");
        }));
      }, 1000);
      this.retryTimer.unref();
    }
  }
  async dispatchRequested(onlyId: string | null = null): Promise<unknown> {
    while (!this.stopped) {
      const row = this.db.sqlite.prepare(`SELECT a.pending_id FROM pending_delivery_actions a
        JOIN conversations c ON c.id=a.conversation_id
        WHERE a.ready AND a.steer_state='requested' AND c.deleted_at IS NULL AND c.archived_at IS NULL
          AND (? IS NULL OR a.action_id=?) AND a.pending_id NOT IN (SELECT value FROM json_each(?))
          AND NOT EXISTS (SELECT 1 FROM pending_delivery_actions earlier WHERE earlier.conversation_id=a.conversation_id
            AND (earlier.slot_at,earlier.action_id)<(a.slot_at,a.action_id))
        ORDER BY a.slot_at,a.action_id LIMIT 1`).get(onlyId, onlyId, JSON.stringify([...this.waiting])) as {pending_id:string} | undefined;
      if (!row) return;
      const pending = this.db.getPendingPrompt(row.pending_id)!;
      const targetId = pending.target_job_id ?? pending.voiceSubmission?.target_job_id;
      if (targetId && this.db.getJob(targetId)?.status === "queued") {
        this.waitForTarget(pending.id);
        continue;
      }
      const table = pending.voiceSubmission ? "voice_submissions" : "pending_prompts";
      const id = pending.voiceSubmission?.id ?? pending.id;
      const claimed = this.db.sqlite.prepare(`UPDATE ${table} SET steer_state='sending',updated_at=? WHERE id=? AND steer_state='requested'`)
        .run(new Date().toISOString(), id);
      if (!claimed.changes) continue;
      try {
        if (!this.deliver) throw new Error("自动引导暂不可用，请重试。");
        const result = await this.deliver(pending);
        this.db.sqlite.prepare(`UPDATE ${table} SET steer_state=NULL,steer_error=NULL WHERE id=?`).run(id);
        if (onlyId) return result;
      } catch (error) {
        if (error instanceof Error && beforeSteerSubmission.has(error.message)) {
          this.waitForTarget(pending.id);
          this.db.sqlite.prepare(`UPDATE ${table} SET steer_state='requested' WHERE id=?`).run(id);
          continue;
        }
        this.db.sqlite.prepare(`UPDATE ${table} SET steer_state='failed',steer_error=?,updated_at=? WHERE id=?`)
          .run(error instanceof Error ? error.message.slice(0, 500) : "自动引导未确认，请核对原任务。", new Date().toISOString(), id);
        if (onlyId) throw error;
      } finally {
        if (!this.waiting.has(pending.id)) { this.changed(pending.conversation_id); this.ready(); }
      }
    }
  }
  retry(userId: string, pendingId: string): boolean {
    const row = this.db.sqlite.prepare("SELECT * FROM voice_submissions WHERE user_id=? AND pending_prompt_id=?").get(userId, pendingId) as Submission | undefined;
    if (!row || row.state !== "failed") return false;
    this.db.sqlite.prepare("UPDATE voice_submissions SET state='queued',error=NULL,updated_at=? WHERE id=?").run(new Date().toISOString(), row.id);
    this.changed(row.conversation_id); return true;
  }
  cancel(pendingId: string): void {
    const row = this.db.sqlite.prepare("SELECT * FROM voice_submissions WHERE pending_prompt_id=?").get(pendingId) as Submission | undefined;
    if (!row || row.state === "completed" || row.state === "cancelled") return;
    this.db.sqlite.prepare("UPDATE voice_submissions SET state='cancelled',updated_at=? WHERE id=?").run(new Date().toISOString(), row.id);
    this.controllers.get(row.id)?.abort();
    removePersistedVoiceRecording(this.config.dataRoot, (JSON.parse(row.audio_json) as PersistedVoiceRecording).relativePath);
  }
  stop(): void { this.stopped = true; clearTimeout(this.retryTimer); }
  async wait(): Promise<void> {
    while (this.workers.size) await Promise.all(this.workers);
  }
  private track(work: Promise<unknown>): void {
    const tracked = work.finally(() => this.workers.delete(tracked));
    this.workers.add(tracked);
  }
  pump(): Promise<void> {
    this.startAvailable();
    return this.wait();
  }
  private startAvailable(): void {
    this.track(this.dispatchRequested());
    // Claim synchronously up to three recordings. Further uploads can start
    // recognition while an older provider request or delivery is in flight.
    while (!this.stopped && this.controllers.size < 3) {
      const row = this.db.sqlite.prepare(`SELECT voice.* FROM voice_submissions voice JOIN conversations c ON c.id=voice.conversation_id
        WHERE voice.state='queued' AND c.deleted_at IS NULL AND c.archived_at IS NULL ORDER BY voice.created_at,voice.id LIMIT 1`).get() as Submission | undefined;
      if (!row) break;
      const pending = row.pending_prompt_id ? this.db.getPendingPrompt(row.pending_prompt_id) : undefined;
      if (!pending) { this.db.sqlite.prepare("UPDATE voice_submissions SET state='cancelled' WHERE id=?").run(row.id); removePersistedVoiceRecording(this.config.dataRoot, (JSON.parse(row.audio_json) as PersistedVoiceRecording).relativePath); continue; }
      this.db.sqlite.prepare("UPDATE voice_submissions SET state='processing',error=NULL,updated_at=? WHERE id=?").run(new Date().toISOString(), row.id);
      this.track(this.recognize(row, pending).then(() => { if (!this.stopped) this.startAvailable(); }));
    }
  }
  private async recognize(row: Submission, pending: PendingPromptWithFiles): Promise<void> {
    const audio = JSON.parse(row.audio_json) as PersistedVoiceRecording;
    const temporary = path.join(this.transcription.audioRoot, crypto.randomUUID() + path.extname(audio.relativePath));
    console.info("[voice-timing]", JSON.stringify({ at: new Date().toISOString(), stage: "recognition_started", submissionId: row.id, audioId: path.basename(temporary).split(".")[0], acceptedAgeMs: Math.max(0, Date.now() - Date.parse(row.created_at)) }));
    this.changed(row.conversation_id);
    const controller = new AbortController();
    this.controllers.set(row.id, controller);
    try {
      fs.copyFileSync(resolveVoiceRecordingPath(this.config.dataRoot, audio.relativePath), temporary);
      const conversation = this.db.getConversationForUser(row.conversation_id, row.user_id)!;
      const selection = this.db.selectVoiceLexiconTerms(row.user_id, conversation.project_id, this.config.voiceLexiconMaxTerms);
      const lexicon = formatVoiceLexiconTerms(selection.terms);
      const workspace = path.join(this.config.tenantRoot, row.user_id, "conversations", row.conversation_id);
      let usageSeconds: number | undefined;
      // Reuse the draft request already running in this process. On restart
      // there is no promise, so the durable queue resumes from its own audio.
      const inFlight = this.draftInFlight?.(row.user_id, row.client_recording_id);
      if (inFlight) await inFlight;
      const recognized = this.db.getVoiceTranscriptionByClientRecordingId(row.user_id, row.client_recording_id);
      if (recognized && (recognized.submitted_at || (recognized.conversation_id && recognized.conversation_id !== row.conversation_id))) throw new VoiceSubmissionError("该录音已经发送或属于其他会话。");
      const provider = this.db.getTranscriptionProvider(row.user_id, this.config.transcriptionProvider);
      const text = recognized?.raw_text ?? await this.transcription.transcribe(path.basename(temporary), {
        purpose: "composer", draftText: [pending.content, pending.quote_excerpt].filter(Boolean).join("\n"), attachmentNames: pending.files.map(f => f.original_name),
        attachments: pending.files.map(f => ({ name: f.original_name, filePath: resolveInside(workspace, f.relative_path), mimeType: f.mime_type, size: f.size })),
        recentMessages: this.db.listMessages(row.conversation_id).filter(m => m.created_at <= row.created_at).slice(-10).map(m => ({ role: m.role, content: m.content })),
        projectTitle: conversation.project_id ? this.db.getActiveProjectForUser(conversation.project_id, row.user_id)?.name : undefined,
        keywordSelection: selection.diagnostics,
        excludedTerms: this.db.suppressedVoiceLexiconTerms(row.user_id, conversation.project_id),
        personalizedTerms: ["Codex Web", ...lexicon.lines],
      }, { provider, signal: controller.signal, onUsage: seconds => { usageSeconds = seconds; } });
      if (!text.trim()) throw new Error("没有识别到清晰语音，请重试。");
      const current = this.get(row.user_id, row.client_recording_id);
      if (current?.state !== "processing" || !this.db.getPendingPrompt(pending.id) || !this.db.getConversationForUser(row.conversation_id, row.user_id)) return;
      const combined = pending.content ? `${pending.content}\n${text}` : text;
      const acceptedContext = this.db.sqlite.prepare("SELECT snapshot FROM para_pending_context WHERE pending_id=?").get(pending.id) as { snapshot: string } | undefined;
      this.db.sqlite.exec("BEGIN IMMEDIATE");
      try {
        if (!recognized) this.db.createVoiceTranscription({ id: row.id, userId: row.user_id, clientRecordingId: row.client_recording_id, conversationId: row.conversation_id,
          projectId: conversation.project_id, rawText: text, ...transcriptionIdentity(this.config, provider), usageSeconds, selectedTermIds: lexicon.ids, audio });
        // Move the original transcript onto the queue's durable audio. Keep
        // its provider, usage and ID; do not bill or link a second recognition.
        if (recognized) this.db.sqlite.prepare("UPDATE voice_transcriptions SET conversation_id=?,project_id=?,audio_relative_path=?,audio_mime_type=?,audio_bytes=?,audio_sha256=?,audio_storage_state='local' WHERE id=?")
          .run(row.conversation_id, conversation.project_id, audio.relativePath, audio.mimeType, audio.bytes, audio.sha256, recognized.id);
        this.db.sqlite.prepare("UPDATE voice_transcriptions SET pending_prompt_id=?,submitted_at=? WHERE id=?").run(pending.id, new Date().toISOString(), recognized?.id ?? row.id);
        this.db.sqlite.prepare("UPDATE pending_prompts SET content=?,status='queued',updated_at=? WHERE id=?").run(combined, new Date().toISOString(), pending.id);
        // Adding recognition text is not a new user edit of project context.
        this.db.sqlite.prepare("DELETE FROM para_pending_context WHERE pending_id=?").run(pending.id);
        if (acceptedContext) this.db.sqlite.prepare("INSERT INTO para_pending_context(pending_id,snapshot) VALUES(?,?)").run(pending.id, acceptedContext.snapshot);
        this.db.sqlite.prepare("UPDATE voice_submissions SET state='completed',error=NULL,updated_at=? WHERE id=?").run(new Date().toISOString(), row.id);
        this.db.sqlite.exec("COMMIT");
      } catch (error) { this.db.sqlite.exec("ROLLBACK"); throw error; }
      if (recognized?.audio_relative_path && recognized.audio_relative_path !== audio.relativePath) removePersistedVoiceRecording(this.config.dataRoot, recognized.audio_relative_path);
      this.changed(row.conversation_id); this.ready();
    } catch (error) {
      this.db.sqlite.prepare("UPDATE voice_submissions SET state='failed',error=?,updated_at=? WHERE id=? AND state='processing'")
        .run(error instanceof Error ? error.message.slice(0, 500) : "语音识别失败", new Date().toISOString(), row.id);
      this.changed(row.conversation_id);
    } finally { this.controllers.delete(row.id); fs.rmSync(temporary, { force: true }); }
  }
}
