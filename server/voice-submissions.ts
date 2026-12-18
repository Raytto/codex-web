import { canContinueGuide, ExpiredSteerTarget, pendingOwnerMatches, pendingSteerDestination, type PendingSteerTarget } from "./pending-steer-target.js";
import { nextDraftRevision } from "./draft-revision.js";
import { nextVoiceRetry, readVoiceRetry, validVoiceProvider } from "./voice-submission-state.js";
import type { VoiceRetryProgress } from "./transcription-retry.js";
import type { TranscriptionProvider } from "./transcription-config.js";
import {addVoiceClip, completeVoiceClip, MAX_VOICE_EDIT_CLIPS} from "./voice-edit.js";
import { isSqliteBusy } from "./sqlite-job-events.js";
import { beforeSteerSubmission } from "./steer-readiness.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {matchesDraftReceipt} from "../src/draft-submit.js";
import type { AppConfig } from "./config.js";
import { AppDatabase, type ConversationRow, type FileRow, type PendingPromptWithFiles, type StoredAgentSelection, type VoiceTranscriptionReceiptRow } from "./db.js";
import { formatVoiceLexiconTerms } from "./voice-lexicon.js";
import { persistVoiceRecording, removePersistedVoiceRecording, resolveVoiceRecordingPath, sha256File, type PersistedVoiceRecording } from "./voice-recording.js";
import { createTranscriptionAudit, type TranscriptionService } from "./transcription.js";
import { resolveInside } from "./paths.js";

type VoiceRecordingInput = {
  recordingId: string; filePath: string; mimeType: string; insertAt?: number; provider?: TranscriptionProvider;
};
type VoiceEditRecording = VoiceRecordingInput & { insertAt: number };
type VoiceBatch = VoiceRecordingInput & { content: string; additionalClips?: VoiceEditRecording[] };

function readBatch(input: VoiceBatch) {
  const { content } = input;
  const recordings = [input, ...(input.additionalClips ?? [])];
  if (recordings.length > MAX_VOICE_EDIT_CLIPS || new Set(recordings.map(r => r.recordingId)).size !== recordings.length)
    throw new VoiceSubmissionError("请核对本次录音数量和标识。",400);
  return recordings.map(({recordingId, insertAt = content.length, filePath, mimeType, provider}) => {
    if (!Number.isInteger(insertAt) || insertAt < 0 || insertAt > content.length || content.length > 100_000
        || (insertAt && /[\uD800-\uDBFF]/.test(content[insertAt-1]) && /[\uDC00-\uDFFF]/.test(content[insertAt] ?? "")))
      throw new VoiceSubmissionError("请核对文字长度和语音插入位置。",400);
    return { recordingId, filePath, mimeType, insertAt, provider, bytes:fs.statSync(filePath).size, audioHash:sha256File(filePath) };
  });
}

type RecordingBatch = ReturnType<typeof readBatch>;
function batchReceipt(clips: RecordingBatch) {
  return clips.map(c => [c.recordingId, c.insertAt, c.audioHash, c.provider ?? null]);
}

type Submission = {
  id: string; user_id: string; conversation_id: string; pending_prompt_id: string | null;
  client_recording_id: string; payload_hash: string; audio_json: string; created_at: string;
  state: "queued" | "processing" | "failed" | "completed" | "cancelled"; error: string | null;
  provider: TranscriptionProvider | null; isolated_switch: number; can_switch: number;
  retry_json: string | null; retry_version: number; run_epoch: number; draft_attempt: number | null;
};

// A receipt key can outlive one attempt. Only the exact audio and generation
// that were handed off may share progress, completion or cancellation.
const sameDraft = `r.user_id=v.user_id AND r.client_recording_id=v.client_recording_id AND r.attempts=v.draft_attempt
  AND (r.provider IS NULL OR r.provider=v.provider) AND r.isolated_switch=v.isolated_switch
  AND r.audio_sha256=json_extract(v.audio_json,'$.sha256') AND r.audio_bytes=json_extract(v.audio_json,'$.bytes')
  AND (r.purpose IS NULL OR r.purpose='composer') AND (r.conversation_id IS NULL OR r.conversation_id=v.conversation_id)
  AND EXISTS(SELECT 1 FROM conversations c WHERE c.id=v.conversation_id AND c.user_id=v.user_id
    AND (r.project_id IS NULL OR r.project_id=c.project_id))`;
const linkedReceipt = `r.user_id=? AND r.client_recording_id=? AND r.attempts=? AND EXISTS(
  SELECT 1 FROM voice_submissions v WHERE v.id=? AND v.run_epoch=? AND ${sameDraft})`;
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
    private draftInFlight?: (userId: string, recordingId: string) => Promise<unknown> | undefined,
    private cancelDraft?: (userId: string, recordingId: string) => void) {
    db.sqlite.prepare("UPDATE voice_submissions SET state='queued',updated_at=? WHERE state='processing'").run(new Date().toISOString());
    // An interrupted external delivery may already have been accepted. Never
    // replay it automatically or let the ordinary queue send it a second time.
    db.sqlite.prepare("UPDATE pending_prompts SET steer_state='failed',steer_error=? WHERE steer_state='sending'")
      .run("执行端回执未确认，请核对原任务后再决定是否重新引导。");
    // Historical sends with no named destination cannot be reinterpreted.
    // Keep the accepted files and recording available for their owner.
    db.sqlite.prepare(`UPDATE pending_prompts SET steer_expired=1,steer_version=steer_version+1
      WHERE steer_expired=0 AND id IN (SELECT pending_prompt_id FROM voice_submissions
        WHERE steer_action='insert' AND steer_state IN ('requested','sending','failed'))`).run();
    db.sqlite.prepare(`UPDATE voice_submissions SET steer_state='failed',steer_error=?
      WHERE pending_prompt_id IS NOT NULL AND steer_action='insert' AND steer_state IN ('requested','sending')`)
      .run("旧版请求没有明确的引导目标，内容已保留，请在当前会话核对后继续。");
    db.sqlite.prepare("UPDATE voice_submissions SET steer_state='failed',steer_error=? WHERE steer_state='sending'")
      .run("引导结果未确认，请核对当前任务后重试或编辑；不会自动重复发送。");
  }
  get(userId: string, recordingId: string): Submission | undefined {
    return this.db.sqlite.prepare("SELECT * FROM voice_submissions WHERE user_id=? AND client_recording_id=?").get(userId, recordingId) as Submission | undefined;
  }
  // A direct recording can enter the queue before, during or after an ASR
  // attempt. Its receipt carries the same ownership and retry budget in all
  // three cases. A provider override is never a new account preference.
  private captureProvider(conversation: ConversationRow, recording: string, provider?: TranscriptionProvider) {
    const user = conversation.user_id;
    const receipt = this.db.getVoiceTranscriptionReceipt(user, recording);
    const transcript = this.db.getVoiceTranscriptionByClientRecordingId(user, recording);
    if ((receipt?.conversation_id && receipt.conversation_id !== conversation.id)
        || (receipt?.project_id && receipt.project_id !== conversation.project_id)
        || (receipt?.purpose && receipt.purpose !== "composer")
        || (transcript?.project_id && transcript.project_id !== conversation.project_id))
      throw new VoiceSubmissionError("该录音已用于其他会话、项目或用途。");
    const previous = transcript?.provider ?? receipt?.provider;
    const switched = provider !== undefined && provider !== previous;
    if (provider !== undefined && (!validVoiceProvider(provider) || !receipt
        || (switched && (!receipt.can_switch || receipt.state !== "failed" || transcript))
        || (!switched && receipt.state !== "failed" && !receipt.isolated_switch && !receipt.attempts)))
      throw new VoiceSubmissionError("录音状态或转写服务已变化，请核对原录音。");
    const selected = provider ?? previous ?? this.db.getTranscriptionProvider(user, this.config.transcriptionProvider);
    const isolated = Number(switched || !!receipt?.isolated_switch);
    // A switch that wins the race with the direct retry POST starts its own
    // budget. Otherwise inherit the exact direct attempt, including failures.
    const attempt = !switched && receipt ? receipt.attempts : null;
    const progress = !switched && receipt && (receipt.state === "processing" || receipt.interrupted) ? receipt.retry_json : null;
    return (submission: string) => {
      this.db.sqlite.prepare(`UPDATE voice_submissions SET provider=?,isolated_switch=?,can_switch=?,draft_attempt=?,retry_json=?
        WHERE id=? AND user_id=? AND conversation_id=? AND client_recording_id=?`)
        .run(selected, isolated, receipt?.can_switch ?? 1, attempt, progress, submission, user, conversation.id, recording);
    };
  }

  draftRetry(userId: string, recordingId: string, provider: TranscriptionProvider, progress: VoiceRetryProgress | null,
      isolatedSwitch: boolean, expectedAttempt?: number): void {
    if (this.stopped || !validVoiceProvider(provider)) return;
    const receipt = this.db.getVoiceTranscriptionReceipt(userId, recordingId);
    if (!receipt || receipt.state !== "processing" || (receipt.provider && receipt.provider !== provider)
      || !!receipt.isolated_switch !== isolatedSwitch || (expectedAttempt !== undefined && expectedAttempt !== receipt.attempts)) return;
    const next = progress ? nextVoiceRetry(receipt.retry_json, progress) : receipt.retry_json;
    if (next === undefined) return;
    const now = new Date().toISOString();
    this.db.sqlite.exec("BEGIN IMMEDIATE");
    let notify: string | undefined;
    try {
      const receiptWrite = this.db.sqlite.prepare(`UPDATE voice_transcription_receipts SET retry_json=?,provider=?,updated_at=?
        WHERE user_id=? AND client_recording_id=? AND state='processing' AND attempts=? AND retry_json IS ?`)
        .run(next, provider, now, userId, recordingId, receipt.attempts, receipt.retry_json);
      if (receiptWrite.changes) {
        const linked = this.db.sqlite.prepare(`UPDATE voice_submissions AS v SET retry_json=?,updated_at=?
          WHERE user_id=? AND client_recording_id=? AND draft_attempt=? AND retry_version=0 AND provider=?
            AND EXISTS(SELECT 1 FROM voice_transcription_receipts r WHERE ${sameDraft})
            AND (state IN ('queued','processing') OR (state='failed' AND pending_prompt_id IS NULL
              AND EXISTS(SELECT 1 FROM voice_edit_clips WHERE submission_id=v.id)))
          RETURNING conversation_id`).get(next, now, userId, recordingId, receipt.attempts, provider);
        if (linked) notify = String(linked.conversation_id);
      }
      this.db.sqlite.exec("COMMIT");
    } catch (error) { this.db.sqlite.exec("ROLLBACK"); throw error; }
    if (notify) this.changed(notify);
  }

  private queueRetry(row: Submission, progress: VoiceRetryProgress): void {
    if (this.stopped || this.controllers.get(row.id)?.signal.aborted) return;
    const current = this.get(row.user_id, row.client_recording_id);
    if (current?.state !== "processing" || current.run_epoch !== row.run_epoch) return;
    const next = nextVoiceRetry(current.retry_json, progress);
    if (!next) return;
    const saved = this.db.sqlite.prepare(`UPDATE voice_submissions SET retry_json=?,updated_at=?
      WHERE id=? AND state='processing' AND run_epoch=? AND retry_json IS ?`)
      .run(next, new Date().toISOString(), row.id, row.run_epoch, current.retry_json);
    if (!saved.changes) return;
    if (row.draft_attempt !== null) {
      this.db.sqlite.prepare(`UPDATE voice_transcription_receipts AS r SET retry_json=?,updated_at=?
        WHERE state='failed' AND interrupted=1 AND ${linkedReceipt}`)
        .run(next, new Date().toISOString(), row.user_id, row.client_recording_id, row.draft_attempt, row.id, row.run_epoch);
    }
    this.changed(row.conversation_id);
  }

  private linkedDraft(row: Submission): VoiceTranscriptionReceiptRow | undefined {
    if (row.draft_attempt === null) return;
    return this.db.sqlite.prepare(`SELECT r.* FROM voice_transcription_receipts r WHERE ${linkedReceipt}`)
      .get(row.user_id, row.client_recording_id, row.draft_attempt, row.id, row.run_epoch) as VoiceTranscriptionReceiptRow | undefined;
  }

  private finishDraft(row: Submission, result: { transcriptionId: string } | { error: string; denied?: boolean }) {
    if (row.draft_attempt === null) return false;
    const success = "transcriptionId" in result;
    const saved = this.db.sqlite.prepare(`UPDATE voice_transcription_receipts AS r SET state=?,transcription_id=?,
      last_error=?,retry_json=NULL,interrupted=0,provider=COALESCE(provider,?),updated_at=?,
      can_switch=CASE WHEN ? THEN 0 ELSE can_switch END
      WHERE (state='processing' OR (state='failed' AND interrupted=1)) AND ${linkedReceipt}`)
      .run(success ? "succeeded" : "failed", success ? result.transcriptionId : null, success ? null : result.error,
        row.provider, new Date().toISOString(), Number(!success && !!result.denied),
        row.user_id, row.client_recording_id, row.draft_attempt, row.id, row.run_epoch);
    return !!saved.changes;
  }

  private nextSlot(conversationId: string): string {
    const last = this.db.sqlite.prepare(`SELECT MAX(slot_at) AS last FROM (
      SELECT MAX(slot_at) AS slot_at FROM voice_submissions WHERE conversation_id=?
      UNION ALL SELECT MAX(steer_slot_at) FROM pending_prompts WHERE conversation_id=? AND steer_state IS NOT NULL
      UNION ALL SELECT MAX(created_at) FROM pending_prompts WHERE conversation_id=?)`)
      .get(conversationId, conversationId, conversationId) as { last: string | null };
    return new Date(Math.max(Date.now(), last.last ? Date.parse(last.last) + 1 : 0)).toISOString();
  }
  private prepareBatch(conversation: ConversationRow, clips: RecordingBatch, voiceIds: string[]) {
    const user = conversation.user_id;
    return clips.map(clip => {
      const {recordingId, provider, audioHash, bytes} = clip;
      const saveProvider = this.captureProvider(conversation, recordingId, provider);
      const recognized = this.db.getVoiceTranscriptionByClientRecordingId(user,recordingId);
      const source = recognized ?? this.db.getVoiceTranscriptionReceipt(user,recordingId);
      if (source && (source.audio_sha256 !== audioHash || source.audio_bytes !== bytes))
        throw new VoiceSubmissionError("录音内容已经变化。");
      if (recognized && (recognized.submitted_at || recognized.conversation_id && recognized.conversation_id !== conversation.id
          || voiceIds.includes(recognized.id))) throw new VoiceSubmissionError("该录音已经发送或属于其他会话。");
      return { ...clip, id:crypto.randomUUID(), saveProvider };
    });
  }
  private persistBatch(user: string, prepared: ReturnType<VoiceSubmissionService["prepareBatch"]>) {
    const saved: PersistedVoiceRecording[] = [];
    const discard = () => { for (const item of saved) removePersistedVoiceRecording(this.config.dataRoot,item.relativePath); };
    try {
      for (const clip of prepared) saved.push(persistVoiceRecording({dataRoot:this.config.dataRoot,
        sourcePath:clip.filePath,userId:user,transcriptionId:clip.id,mimeType:clip.mimeType}));
    } catch (error) { discard(); throw error; }
    return {
      discard,
      register: (conversationId: string, pendingId: string, hash: string, slotAt?: string) => {
        prepared.forEach(({id, recordingId, insertAt, saveProvider}, index) => {
          addVoiceClip(this.db.sqlite,pendingId,user,conversationId,{id,recording:recordingId,hash,
            audio:saved[index],offset:insertAt,slotAt:index===0 ? slotAt : undefined});
          saveProvider(id);
        });
      },
    };
  }
  accept(input: VoiceBatch & { conversation: ConversationRow; quote: string | null;
    selection: StoredAgentSelection; voiceIds: string[]; maximumBytes: number; draftReceipt?: unknown; onReplay?:()=>void }): PendingPromptWithFiles | null {
    const { conversation } = input;
    const clips = readBatch(input);
    // The original receipt owns the links. A retry after a lost
    // acknowledgement can omit browser metadata but cannot replace clips.
    const signature = clips.length === 1 && clips[0].insertAt === input.content.length ? clips[0].audioHash : batchReceipt(clips);
    const payloadHash = crypto.createHash("sha256").update(JSON.stringify([conversation.id, input.content, input.quote, signature])).digest("hex");
    const existing = clips.map(c => this.get(conversation.user_id, c.recordingId));
    if (existing.some(Boolean)) {
      if (!existing.every(row=>row?.payload_hash===payloadHash)) throw new VoiceSubmissionError("同一录音 ID 对应了不同发送内容。");
      // A pagehide save after a lost response can recreate the text we already
      // accepted. Clear only that exact text-only draft, never newer work/files.
      input.onReplay?.();
      const draft = this.db.getComposerDraft(conversation.id);
      if (draft && matchesDraftReceipt(input.draftReceipt,draft) && draft.content.trim() === input.content && (draft.quote_excerpt ?? "") === (input.quote ?? "")
        && draft.files.length === 0 && this.db.getComposerDraftVoiceTranscriptionIds(conversation.id).length === 0
        && this.db.listActiveResumableUploads(conversation.id).length === 0) {
        this.db.deleteComposerDraft(conversation.id); this.changed(conversation.id);
      }
      // A later edit may already own this recording's original delivery
      // slot. The durable transcript still identifies the accepted prompt
      // after the completed clip list has been merged and removed.
      const pendingId = existing.find(row=>row?.pending_prompt_id)?.pending_prompt_id ?? this.db.sqlite.prepare(`
        SELECT pending_id FROM voice_edit_clips WHERE submission_id=?
        UNION ALL SELECT pending_prompt_id FROM voice_transcriptions
          WHERE user_id=? AND client_recording_id=? AND conversation_id=? AND pending_prompt_id IS NOT NULL
        LIMIT 1`).get(existing[0]!.id,conversation.user_id,clips[0].recordingId,conversation.id)?.pending_id;
      return typeof pendingId === "string" ? this.db.getPendingPromptForUser(pendingId,conversation.user_id) ?? null : null;
    }
    const voiceIds = [...new Set([...this.db.getComposerDraftVoiceTranscriptionIds(conversation.id), ...input.voiceIds])].slice(-20);
    const prepared = this.prepareBatch(conversation, clips, voiceIds);
    if (!this.db.canSubmitVoiceTranscriptions(voiceIds, conversation.user_id, conversation))
      throw new VoiceSubmissionError("语音转写记录无效或已经发送。", 400);
    if (this.db.listPendingPrompts(conversation.id, "editing").length) throw new VoiceSubmissionError("请先完成或取消正在编辑的待发送任务。");
    if (this.db.listActiveResumableUploads(conversation.id).length) throw new VoiceSubmissionError("附件尚未上传完成，请完成后再发送。");
    const bytes = clips.reduce((sum,c)=>sum+c.bytes,0);
    const reserved = this.db.sqlite.prepare("SELECT COALESCE(SUM(json_extract(audio_json,'$.bytes')),0) AS bytes FROM voice_submissions WHERE user_id=? AND state IN ('queued','processing','failed')").get(conversation.user_id) as { bytes: number };
    if (this.db.sumStoredFileBytesForUser(conversation.user_id) + reserved.bytes + bytes > input.maximumBytes) throw new VoiceSubmissionError("文件存储已达到安全上限。", 413);
    const pendingId = crypto.randomUUID(), now = new Date().toISOString();
    const batch = this.persistBatch(conversation.user_id,prepared);
    let transactionStarted = false;
    try {
      this.db.sqlite.exec("BEGIN IMMEDIATE"); transactionStarted = true;
      if (input.draftReceipt !== undefined && !matchesDraftReceipt(input.draftReceipt,this.db.getComposerDraft(conversation.id)))
        throw new VoiceSubmissionError("草稿或附件已变化，本次没有发送。录音已保留，请核对后重试。",412);
      const idle = conversation.external_status !== "running" && !this.db.getActiveJobForConversation(conversation.id)
        && !this.db.sqlite.prepare("SELECT 1 FROM jobs WHERE conversation_id=? AND status='delivering'").get(conversation.id)
        && !this.db.listPendingPrompts(conversation.id).length && !this.db.getActiveWakePlan(conversation.id);
      this.db.createPendingPrompt(pendingId, conversation.id, input.content, input.selection, input.quote);
      this.db.sqlite.prepare("UPDATE pending_prompts SET status='editing' WHERE id=?").run(pendingId);
      this.db.sqlite.prepare("UPDATE files SET pending_prompt_id=?,composer_draft_id=NULL WHERE conversation_id=? AND composer_draft_id=?").run(pendingId, conversation.id, conversation.id);
      this.db.deleteComposerDraft(conversation.id);
      batch.register(conversation.id,pendingId,payloadHash,idle ? this.nextSlot(conversation.id) : undefined);
      for (const voiceId of voiceIds) this.db.sqlite.prepare("UPDATE voice_transcriptions SET conversation_id=?,project_id=?,pending_prompt_id=?,submitted_at=? WHERE id=? AND user_id=? AND submitted_at IS NULL")
        .run(conversation.id, conversation.project_id, pendingId, now, voiceId, conversation.user_id);
      this.db.sqlite.exec("COMMIT");
    } catch (error) {
      try { if (transactionStarted) this.db.sqlite.exec("ROLLBACK"); }
      finally { batch.discard(); }
      throw error;
    }
    console.info("[voice-timing]", JSON.stringify({ at: new Date().toISOString(), stage: "submission_accepted", submissionId: prepared[0].id, audioId: path.basename(input.filePath).split(".")[0] }));
    this.changed(conversation.id);
    return this.db.getPendingPrompt(pendingId)!;
  }
  acceptEdit(input: VoiceEditRecording & {
    conversation: ConversationRow; pendingId: string; expectedUpdatedAt: string;
    content: string; additionalClips?: VoiceEditRecording[];
    quote: string | null; voiceIds: string[]; maximumBytes: number;
    files: FileRow[]; fileHashes: string[]; removeFileIds: string[];
  }): { pendingPrompt: PendingPromptWithFiles | null; replay: boolean; removed: FileRow[] } {
    const {conversation, pendingId, expectedUpdatedAt, content, voiceIds} = input;
    const user = conversation.user_id;
    const clips = readBatch(input);
    const hashes = input.files.map((file,i) => [file.original_name,file.mime_type,file.size,input.fileHashes[i]]);
    // Retain the legacy single-recording receipt. A multi-clip retry must
    // match the entire ordered batch, including all carets and attachments.
    const audio = clips.length === 1 ? [clips[0].insertAt, clips[0].audioHash]
      : ["clips", batchReceipt(clips)];
    const editHash = (text: string) => crypto.createHash("sha256").update(JSON.stringify(["edit", conversation.id, pendingId, expectedUpdatedAt,
      text, input.quote, ...audio, hashes, input.removeFileIds, voiceIds])).digest("hex");
    const hash = editHash(content);
    const existing = clips.map(c => this.get(user, c.recordingId));
    if (existing.some(Boolean)) {
      // A pre-upgrade browser may replay an acknowledged multipart body
      // hashed before the FormData CRLF conversion was corrected.
      const legacy = clips.length === 1 && content.includes("\n") ? editHash(content.replace(/\n/g, "\r\n")) : "";
      if (!existing.every(row => row && (row.payload_hash === hash || (legacy && row.payload_hash === legacy)))) throw new VoiceSubmissionError("该录音已经用于另一版编辑，请核对原任务。");
      return {pendingPrompt: this.db.getPendingPromptForUser(pendingId,user) ?? null, replay:true, removed:[]};
    }
    const pending = this.db.getPendingPromptForUser(pendingId,user);
    if (!pending || pending.conversation_id !== conversation.id || pending.status !== "editing" || pending.updated_at !== expectedUpdatedAt
        || (pending.voiceSubmission?.editable && !pending.voice_editor) || this.db.pendingVoiceActionBusy(pendingId))
      throw new VoiceSubmissionError("编辑版本已变化，请核对原任务。录音仍可恢复。");
    const removed = pending.files.filter(f => input.removeFileIds.includes(f.id));
    if (pending.files.length - removed.length + input.files.length > 12 || removed.length !== input.removeFileIds.length)
      throw new VoiceSubmissionError("请核对附件列表，单条任务最多包含 12 个附件。",400);
    const prepared = this.prepareBatch(conversation, clips, voiceIds);
    if (!this.db.validateVoiceTranscriptions(voiceIds,user,conversation.id)) throw new VoiceSubmissionError("语音转写记录无效或已经发送。",400);
    const reserved = this.db.sqlite.prepare("SELECT COALESCE(SUM(json_extract(audio_json,'$.bytes')),0) AS bytes FROM voice_submissions WHERE user_id=? AND state IN ('queued','processing','failed')").get(user)!;
    const maximumStoredBytes = input.maximumBytes - Number(reserved.bytes) - clips.reduce((sum,c) => sum + c.bytes,0);
    if (this.db.sumStoredFileBytesForUser(user) + this.db.sumActiveResumableBytesForUser(user)
        + input.files.reduce((sum,f)=>sum+f.size,0) > maximumStoredBytes)
      throw new VoiceSubmissionError("文件存储已达到安全上限。",413);
    const batch = this.persistBatch(user,prepared);
    let result;
    try {
      result = this.db.updatePendingPromptWithFiles({
        id:pendingId, expectedUpdatedAt, content, quoteExcerpt:input.quote,
        selection:{model:pending.agent_model,reasoningEffort:pending.reasoning_effort} as StoredAgentSelection,
        nextStatus:"editing", newFiles:input.files, removeFileIds:input.removeFileIds, userId:user, maximumStoredBytes,
        acceptVoice: () => {
          batch.register(conversation.id,pendingId,hash);
          for (const voiceId of voiceIds) {
            const attached = this.db.sqlite.prepare("UPDATE voice_transcriptions SET pending_prompt_id=?,submitted_at=? WHERE id=? AND user_id=? AND conversation_id=? AND submitted_at IS NULL")
              .run(pendingId,new Date().toISOString(),voiceId,user,conversation.id);
            if (!attached.changes) throw new VoiceSubmissionError("语音已关联到其他任务。");
          }
        },
      });
      if (!result) throw new VoiceSubmissionError("编辑版本已变化，请核对原任务后重试。");
    } catch (error) {
      batch.discard();
      throw error;
    }
    this.changed(conversation.id);
    return {pendingPrompt:result,replay:false,removed};
  }
  requestSteer(userId: string, pendingId: string, action: "steer", targetJobId: string | null = null,
      anchor?: PendingSteerTarget, expired = false): PendingPromptWithFiles {
    const pending = this.db.getPendingPromptForUser(pendingId, userId);
    const voice = pending?.voiceSubmission;
    if (action !== "steer" || !pending || voice?.state === "cancelled") throw new VoiceSubmissionError("待发送消息已经变化，请刷新后重试。");
    if (pending.voice_editor) throw new VoiceSubmissionError("请先确认或取消编辑。");
    if (pending.steer_state === "sending" || pending.steer_state === "requested"
        || voice?.steer_state === "requested" || voice?.steer_state === "sending") return pending;
    // Recognition can fail between the button press and this request.
    // Keep its exact target (or the explicit review hold). The delivery
    // view grants no send until that same recording is successfully retried.
    if (anchor && (pendingId === anchor.id || (!pending.steer_expired && voice?.slot_at
        && voice.slot_at <= anchor.slotAt))) throw new VoiceSubmissionError("无法把这条引导交给自身或后面的任务。");
    const state = expired ? "failed" : "requested";
    const error = expired ? new ExpiredSteerTarget().message : null;
    const next = this.nextSlot(pending.conversation_id);
    const slot = pending.steer_expired ? next : voice?.slot_at ?? pending.steer_slot_at ?? next;
    this.db.sqlite.exec("BEGIN IMMEDIATE");
    try {
      if (!voice) {
        if (!(targetJobId || anchor || expired)) throw new VoiceSubmissionError("请选择要引导的任务。");
        const result = this.db.sqlite.prepare(`UPDATE pending_prompts SET status='editing',steer_state=?,steer_error=?,
          target_job_id=?,steer_slot_at=?,target_pending_id=?,target_slot_at=?,steer_expired=?,steer_continuation=0,steer_version=steer_version+1
          WHERE id=? AND steer_version=? AND (status='queued' OR steer_state='failed')`)
          .run(state, error, targetJobId, slot, anchor?.id ?? null, anchor?.slotAt ?? null, Number(expired), pending.id, pending.steer_version ?? 0);
        if (!result.changes) throw new VoiceSubmissionError("请先完成编辑。");
      } else {
        const result = this.db.sqlite.prepare(`UPDATE voice_submissions SET steer_state=?,steer_action=?,steer_error=?,
          slot_at=?,target_job_id=?,updated_at=? WHERE id=? AND pending_prompt_id=? AND user_id=? AND conversation_id=?
          AND (steer_state IS NULL OR steer_state='failed')`)
          .run(state, action, error, slot, targetJobId, new Date().toISOString(), voice.id, pending.id, userId, pending.conversation_id);
        if (!result.changes) throw new VoiceSubmissionError("语音消息已经变化，请刷新后重试。");
        const updated = this.db.sqlite.prepare(`UPDATE pending_prompts SET target_pending_id=?,target_slot_at=?,steer_expired=?,steer_continuation=0,
          steer_version=steer_version+1 WHERE id=? AND steer_version=?`)
          .run(anchor?.id ?? null, anchor?.slotAt ?? null, Number(expired), pending.id, pending.steer_version ?? 0);
        if (!updated.changes) throw new VoiceSubmissionError("引导状态已变化，请核对原消息。");
      }
      this.db.sqlite.exec("COMMIT");
    } catch (error) { this.db.sqlite.exec("ROLLBACK"); throw error; }
    this.changed(pending.conversation_id);
    return this.db.getPendingPrompt(pending.id)!;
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
        JOIN pending_prompts owner ON owner.id=a.pending_id AND owner.steer_continuation=0
        WHERE a.ready AND a.steer_state='requested' AND c.deleted_at IS NULL AND c.archived_at IS NULL
          AND (? IS NULL OR a.action_id=?) AND a.pending_id NOT IN (SELECT value FROM json_each(?))
          -- An unconfirmed external delivery or retryable ASR failure still
          -- owns its original slot. An expired target is retained for review.
          AND NOT EXISTS (SELECT 1 FROM pending_delivery_actions earlier JOIN pending_prompts p ON p.id=earlier.pending_id
            WHERE earlier.conversation_id=a.conversation_id AND NOT (p.steer_expired=1 AND earlier.steer_state='failed')
            AND (earlier.slot_at,earlier.action_id)<(a.slot_at,a.action_id))
        ORDER BY a.slot_at,a.action_id LIMIT 1`).get(onlyId, onlyId, JSON.stringify([...this.waiting])) as {pending_id:string} | undefined;
      if (!row) return;
      const pending = this.db.getPendingPrompt(row.pending_id)!;
      const targetId = pending.target_job_id ?? pending.voiceSubmission?.target_job_id;
      const destination = pending.target_pending_id && pending.target_slot_at
        ? pendingSteerDestination(this.db, this.db.getConversation(pending.conversation_id)!.user_id,
          pending.conversation_id, pending.target_pending_id, pending.target_slot_at) : undefined;
      const target = targetId ? this.db.getJob(targetId) : undefined;
      const own = pendingOwnerMatches(this.db, pending.conversation_id, pending.id);
      const sameTask = own && !!target && target.conversation_id === pending.conversation_id
        && this.db.workflows.ownsJob(pending.conversation_id, target.id)
        && (!pending.target_pending_id || destination?.job?.id === target.id);
      if ((own && destination && !destination.job && !targetId)
          || (sameTask && target!.status !== "running")) {
        // This action is still 'requested'. Only an input known never to have
        // reached the engine may cross the end of a turn. Keep its exact
        // target and FIFO reservation until the same workflow can resume.
        if (sameTask && target!.status !== "queued" && target!.status !== "delivering" && canContinueGuide(this.db, pending)) {
          const deferred = this.db.sqlite.prepare(`UPDATE pending_prompts SET steer_continuation=1,status='queued',updated_at=?
            WHERE id=? AND steer_continuation=0 AND steer_version=? AND EXISTS (
              SELECT 1 FROM pending_delivery_actions WHERE pending_id=? AND steer_state='requested' AND ready)`)
            .run(nextDraftRevision(pending.updated_at), pending.id, pending.steer_version ?? 0, pending.id);
          if (deferred.changes) { this.changed(pending.conversation_id); this.ready(); }
        } else this.waitForTarget(pending.id);
        continue;
      }
      const table = pending.voiceSubmission ? "voice_submissions" : "pending_prompts";
      const id = pending.voiceSubmission?.id ?? pending.id;
      const claimed = this.db.sqlite.prepare(`UPDATE ${table} SET steer_state='sending',updated_at=? WHERE id=? AND steer_state='requested'`)
        .run(new Date().toISOString(), id);
      if (!claimed.changes) continue;
      try {
        if (!own || (pending.target_pending_id && (!targetId || destination?.job?.id !== targetId))
            || (target && !sameTask) || pending.voiceSubmission?.steer_action === "insert") throw new ExpiredSteerTarget();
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
        if (error instanceof ExpiredSteerTarget)
          this.db.sqlite.prepare("UPDATE pending_prompts SET steer_expired=1 WHERE id=?").run(pending.id);
        if (onlyId) throw error;
      } finally {
        if (!this.waiting.has(pending.id)) { this.changed(pending.conversation_id); this.ready(); }
      }
    }
  }
  retry(userId: string, pendingId: string, provider?: TranscriptionProvider, expectedSubmissionId?: string, expectedRetryVersion?: number): boolean {
    if (this.stopped || (provider !== undefined && !validVoiceProvider(provider))) return false;
    const row = this.db.sqlite.prepare(`SELECT v.* FROM voice_submissions v
      JOIN pending_prompts p ON p.id=v.pending_prompt_id AND p.conversation_id=v.conversation_id
      JOIN conversations c ON c.id=v.conversation_id AND c.user_id=v.user_id
      WHERE v.user_id=? AND v.pending_prompt_id=? AND v.state='failed' AND c.deleted_at IS NULL AND c.archived_at IS NULL`)
      .get(userId, pendingId) as Submission | undefined;
    if (!row || (expectedSubmissionId !== undefined && expectedSubmissionId !== row.id)
        || (expectedRetryVersion !== undefined && expectedRetryVersion !== row.retry_version)) return false;
    const previous = row.provider ?? this.db.getTranscriptionProvider(userId, this.config.transcriptionProvider);
    const switching = !!provider && provider !== previous;
    if (switching && !row.can_switch) return false;
    const queued = this.db.sqlite.prepare(`UPDATE voice_submissions SET state='queued',error=NULL,updated_at=?,
        provider=?,isolated_switch=?,retry_json=NULL,retry_version=retry_version+1,draft_attempt=NULL
      WHERE id=? AND user_id=? AND pending_prompt_id=? AND retry_version=? AND state='failed'`)
      .run(new Date().toISOString(), provider ?? previous, Number(switching || !!row.isolated_switch),
        row.id, userId, pendingId, row.retry_version);
    if (!queued.changes) return false;
    this.changed(row.conversation_id); return true;
  }
  cancel(pendingId: string): void {
    const rows = this.db.sqlite.prepare(`SELECT * FROM voice_submissions WHERE
      (pending_prompt_id=? OR id IN (SELECT submission_id FROM voice_edit_clips WHERE pending_id=?))
      AND state NOT IN ('completed','cancelled')`).all(pendingId,pendingId) as Submission[];
    this.db.sqlite.prepare(`UPDATE voice_submissions SET state='cancelled',retry_json=NULL,updated_at=?
      WHERE id IN (SELECT value FROM json_each(?))`).run(new Date().toISOString(),JSON.stringify(rows.map(row=>row.id)));
    for (const row of rows) this.discard(row);
    if (rows.length) this.changed(rows[0].conversation_id);
  }
  private discard(row: Submission): void {
    this.controllers.get(row.id)?.abort();
    const active = this.linkedDraft(row)?.state === "processing";
    if (this.finishDraft(row, { error: "已取消语音转写。" }) && active)
      this.cancelDraft?.(row.user_id, row.client_recording_id);
    removePersistedVoiceRecording(this.config.dataRoot, (JSON.parse(row.audio_json) as PersistedVoiceRecording).relativePath);
  }
  stop(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    for (const controller of this.controllers.values()) controller.abort();
  }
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
    if (this.stopped) return;
    this.track(this.dispatchRequested());
    // Claim synchronously up to three recordings. Further uploads can start
    // recognition while an older provider request or delivery is in flight.
    while (!this.stopped && this.controllers.size < 3) {
      const row = this.db.sqlite.prepare(`SELECT voice.* FROM voice_submissions voice JOIN conversations c ON c.id=voice.conversation_id
        WHERE voice.state='queued' AND c.user_id=voice.user_id AND c.deleted_at IS NULL AND c.archived_at IS NULL ORDER BY voice.created_at,voice.id LIMIT 1`).get() as Submission | undefined;
      if (!row) break;
      const pending = row.pending_prompt_id ? this.db.getPendingPromptForUser(row.pending_prompt_id, row.user_id) : undefined;
      if (!pending || pending.conversation_id !== row.conversation_id) {
        const cancelled = this.db.sqlite.prepare("UPDATE voice_submissions SET state='cancelled',retry_json=NULL,updated_at=? WHERE id=? AND state='queued'")
          .run(new Date().toISOString(), row.id);
        if (cancelled.changes) this.discard(row);
        this.changed(row.conversation_id);
        continue;
      }
      const provider = row.provider ?? this.db.getTranscriptionProvider(row.user_id, this.config.transcriptionProvider);
      const claimed = this.db.sqlite.prepare(`UPDATE voice_submissions SET state='processing',error=NULL,updated_at=?,
        provider=?,run_epoch=run_epoch+1 WHERE id=? AND state='queued' AND pending_prompt_id=? RETURNING *`)
        .get(new Date().toISOString(), provider, row.id, pending.id) as Submission | undefined;
      if (claimed) this.track(this.recognize(claimed, pending).then(() => { if (!this.stopped) this.startAvailable(); }));
    }
  }
  private async recognize(row: Submission, pending: PendingPromptWithFiles): Promise<void> {
    const audio = JSON.parse(row.audio_json) as PersistedVoiceRecording;
    const temporary = path.join(this.transcription.audioRoot, crypto.randomUUID() + path.extname(audio.relativePath));
    console.info("[voice-timing]", JSON.stringify({ at: new Date().toISOString(), stage: "recognition_started", submissionId: row.id, audioId: path.basename(temporary).split(".")[0], acceptedAgeMs: Math.max(0, Date.now() - Date.parse(row.created_at)) }));
    const controller = new AbortController();
    this.controllers.set(row.id, controller);
    this.changed(row.conversation_id);
    try {
      const conversation = this.db.getConversationForUser(row.conversation_id, row.user_id)!;
      const followsDraft = row.draft_attempt !== null;
      const receipt = followsDraft ? this.linkedDraft(row) : this.db.getVoiceTranscriptionReceipt(row.user_id, row.client_recording_id);
      if (followsDraft && !receipt) throw new VoiceSubmissionError("原录音回执已变化，请核对后重试。");
      // A completed direct attempt may have left the in-memory map while
      // this clip waited for another clip or one of the three worker slots.
      const inFlight = (followsDraft || (!receipt && !row.retry_version))
        ? this.draftInFlight?.(row.user_id, row.client_recording_id) : undefined;
      if (inFlight) {
        const { signal } = controller;
        await new Promise<void>((resolve, reject) => {
          const cancel = () => reject(signal.reason);
          signal.throwIfAborted();
          signal.addEventListener("abort", cancel, { once: true });
          void inFlight.then(() => resolve(), reject).finally(() => signal.removeEventListener("abort", cancel));
        });
      }
      if (controller.signal.aborted) return;
      const recognized = this.db.getVoiceTranscriptionByClientRecordingId(row.user_id, row.client_recording_id);
      if (recognized && (recognized.submitted_at || (recognized.conversation_id && recognized.conversation_id !== row.conversation_id)
          || (recognized.project_id && recognized.project_id !== conversation.project_id)))
        throw new VoiceSubmissionError("该录音已经发送或属于其他会话。");
      if (recognized && (recognized.audio_sha256 !== audio.sha256 || recognized.audio_bytes !== audio.bytes))
        throw new VoiceSubmissionError("录音与原转写音频不一致。");
      if (!recognized && (followsDraft || inFlight)) {
        if (!receipt || receipt.attempts !== row.draft_attempt || inFlight || receipt.state === "succeeded")
          throw new VoiceSubmissionError("未能确认原录音的转写结果，请手动重试。");
        if (receipt.state === "failed" && !receipt.interrupted)
          throw new VoiceSubmissionError(receipt.last_error || "语音识别失败，请手动重试。");
      }
      const retryFrom = readVoiceRetry(row.retry_json);
      if (row.retry_json && !retryFrom) throw new VoiceSubmissionError("重试进度异常，请手动重试。");
      if (!recognized) {
        fs.copyFileSync(resolveVoiceRecordingPath(this.config.dataRoot, audio.relativePath), temporary);
        if (fs.statSync(temporary).size !== audio.bytes || sha256File(temporary) !== audio.sha256)
          throw new VoiceSubmissionError("留存录音已变化，未发送给转写服务。");
      }
      // Switched requests carry the original audio only. Skip context
      // lookup as well as forwarding, including names and custom terms.
      const isolatedSwitch = !!row.isolated_switch;
      const selection = isolatedSwitch ? undefined : this.db.selectVoiceLexiconTerms(row.user_id, conversation.project_id, this.config.voiceLexiconMaxTerms);
      const lexicon = selection ? formatVoiceLexiconTerms(selection.terms) : { lines: [], ids: [] };
      const audit = createTranscriptionAudit(this.config, row.provider!, row.user_id, "composer", lexicon);
      const options = { ...audit.options, signal: controller.signal, isolatedSwitch, retryFrom,
        onRetry: (progress: VoiceRetryProgress) => this.queueRetry(row, progress) };
      const workspace = path.join(this.config.tenantRoot, row.user_id, "conversations", row.conversation_id);
      const text = recognized?.raw_text ?? await this.transcription.transcribe(path.basename(temporary), isolatedSwitch ? { purpose: "composer" } : {
        purpose: "composer", draftText: [pending.content, pending.quote_excerpt].filter(Boolean).join("\n"), attachmentNames: pending.files.map(f => f.original_name),
        attachments: pending.files.map(f => ({ name: f.original_name, filePath: resolveInside(workspace, f.relative_path), mimeType: f.mime_type, size: f.size })),
        recentMessages: this.db.listMessages(row.conversation_id).filter(m => m.created_at <= row.created_at).slice(-10).map(m => ({ role: m.role, content: m.content })),
        projectTitle: conversation.project_id ? this.db.getActiveProjectForUser(conversation.project_id, row.user_id)?.name : undefined,
        keywordSelection: selection?.diagnostics,
        excludedTerms: this.db.suppressedVoiceLexiconTerms(row.user_id, conversation.project_id),
        personalizedTerms: ["Codex Web", ...lexicon.lines],
      }, options);
      if (controller.signal.aborted) return;
      if (!text.trim()) throw new Error("没有识别到清晰语音，请重试。");
      const current = this.get(row.user_id, row.client_recording_id);
      if (current?.state !== "processing" || current.run_epoch !== row.run_epoch || current.pending_prompt_id !== pending.id
          || !this.db.getPendingPromptForUser(pending.id, row.user_id) || !this.db.getConversationForUser(row.conversation_id, row.user_id)) return;
      const combined = pending.content ? `${pending.content}\n${text}` : text;
      const acceptedContext = this.db.sqlite.prepare("SELECT snapshot FROM para_pending_context WHERE pending_id=?").get(pending.id) as { snapshot: string } | undefined;
      this.db.sqlite.exec("BEGIN IMMEDIATE");
      try {
        if (!recognized) this.db.createVoiceTranscription({ id: row.id, userId: row.user_id, clientRecordingId: row.client_recording_id, conversationId: row.conversation_id,
          projectId: conversation.project_id, rawText: text, ...audit.record(), audio });
        // Move the original transcript onto the queue's durable audio. Keep
        // its provider, usage and ID; do not bill or link a second recognition.
        if (recognized) this.db.sqlite.prepare("UPDATE voice_transcriptions SET conversation_id=?,project_id=?,audio_relative_path=?,audio_mime_type=?,audio_bytes=?,audio_sha256=?,audio_storage_state='local' WHERE id=?")
          .run(row.conversation_id, conversation.project_id, audio.relativePath, audio.mimeType, audio.bytes, audio.sha256, recognized.id);
        this.db.sqlite.prepare("UPDATE voice_transcriptions SET pending_prompt_id=?,submitted_at=? WHERE id=?").run(pending.id, new Date().toISOString(), recognized?.id ?? row.id);
        if (!completeVoiceClip(this.db.sqlite,pending.id,row.id,recognized?.id ?? row.id))
          this.db.sqlite.prepare("UPDATE pending_prompts SET content=?,status='queued',updated_at=? WHERE id=?").run(combined, nextDraftRevision(pending.updated_at), pending.id);
        // Adding recognition text is not a new user edit of project context.
        this.db.sqlite.prepare("DELETE FROM para_pending_context WHERE pending_id=?").run(pending.id);
        if (acceptedContext) this.db.sqlite.prepare("INSERT INTO para_pending_context(pending_id,snapshot) VALUES(?,?)").run(pending.id, acceptedContext.snapshot);
        const committed = this.db.sqlite.prepare(`UPDATE voice_submissions SET state='completed',error=NULL,retry_json=NULL,
          provider=?,updated_at=? WHERE id=? AND state='processing' AND run_epoch=?`)
          .run(recognized?.provider ?? row.provider, new Date().toISOString(), row.id, row.run_epoch);
        if (!committed.changes) throw new Error("录音状态已变化。");
        this.finishDraft(row, { transcriptionId: recognized?.id ?? row.id });
        this.db.sqlite.exec("COMMIT");
      } catch (error) { this.db.sqlite.exec("ROLLBACK"); throw error; }
      if (recognized?.audio_relative_path && recognized.audio_relative_path !== audio.relativePath) removePersistedVoiceRecording(this.config.dataRoot, recognized.audio_relative_path);
      this.changed(row.conversation_id); this.ready();
    } catch (error) {
      if (controller.signal.aborted) return;
      const policy = error instanceof Error && "canSwitch" in error && error.canSwitch === false;
      const receipt = this.linkedDraft(row);
      const message = error instanceof Error ? error.message.slice(0, 500) : "语音识别失败";
      const failed = this.db.sqlite.prepare(`UPDATE voice_submissions SET state='failed',error=?,retry_json=NULL,updated_at=?,
        can_switch=CASE WHEN ? THEN 0 ELSE can_switch END WHERE id=? AND state='processing' AND run_epoch=?`)
        .run(message, new Date().toISOString(),
          Number(policy || receipt?.can_switch === 0), row.id, row.run_epoch);
      if (failed.changes) {
        this.finishDraft(row, { error: message, denied: policy });
        this.changed(row.conversation_id);
      }
    } finally { this.controllers.delete(row.id); fs.rmSync(temporary, { force: true }); }
  }
}
