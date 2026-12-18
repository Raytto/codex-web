# Voice messages accepted before transcription

The main task composer sends a recording immediately when its Send button is
pressed. Recording audio, typed text, quote and already-uploaded draft attachments
are durably accepted before ASR runs. Only after HTTP 202 does the composer clear;
the pending-task queue shows “正在进行语音识别…”. Uploading still requires the
page and connection. A failed upload keeps the existing IndexedDB recording for retry.

`POST /conversations/:id/voice-messages` accepts one audio file and consumes that
conversation's server draft attachments in the same SQLite transaction as its
pending prompt and `voice_submissions` receipt. Identity, audio SHA and input
fingerprint prevent duplicate sends after lost responses. A reused recording ID
with different audio/text is rejected. Files still uploading cannot be accepted.
The latest text at Send is captured, including edits made during recording.

`VoiceSubmissionService` processes persisted audio independently of the request.
On startup it resumes interrupted recognition. Provider failures remain visible
and retain audio/files for an explicit “重试识别”; recognition does not silently
retry the whole Codex task. Deleting the pending item cancels its submission and
removes its unregistered audio; late ASR results cannot recreate the task.

The existing queue ordering, model choice, quotes, files, prior voice references
and accepted project context are preserved. The unrecognized item and later items
in its queue cannot dispatch. Completion atomically stores the transcript and
releases the pending item to the usual queue; registered audio follows existing
voice recording retention. SSE updates the queue, with a bounded 3-second fallback
refresh while recognition is pending. Closing or switching the page after
acceptance does not stop recognition or later execution.

Migration `2026101401` is additive. Unrecognized prompts use the pre-existing
non-dispatchable `editing` database state and are distinguished by their receipt;
the UI presents them only in the pending-task queue. This also prevents an older
binary from automatically running incomplete text after rollback. Upgrade again
to resume recognition; do not manually convert these rows to queued. Files live
in the existing protected `voice-recordings` namespace, not a temporary ASR cache.

Stopping a recording for proofreading still transcribes into the input. Editing
an existing pending task, reader dialogs, search and other voice fields retain
their existing proofreading workflow. The ASR provider/model and microphone
permissions are unchanged. Browser automation uses a synthetic microphone fixture;
real iOS audio capture and background-tab upload suspension still need device tests.

## One queue item until execution

An accepted recording appears only in the pending-task queue. Recognition shows
its spinner/status there; editing and immediate insertion remain disabled until
recognition completes. The result replaces the text of the same queue item, which
can then be edited normally. A failure shows its error and explicit retry action
in that item, preserving the recording and attachments. Retrying updates the same
item rather than creating another task.

Refreshing the page preserves the pending status or recognized text without a
chat placeholder. Only when the scheduler materializes the pending prompt for
execution does it become one ordinary user message in the chat. Queue and chat
must not both display the same pending recording. This presentation update adds
no migration, provider setting, dependency or Worker protocol change.

After building, run `node tests/browser/voice-queue.mjs` with an installed
Playwright Chromium. The runner accepts the same optional environment variables
as the composer regression below. It uses an isolated app/database, public
username/password login and `/codex-web` routing. It covers recognizing and
completed states across refresh, editing, mobile failure/retry, deletion, and one
chat message after the real scheduler enters the running state. It also checks
that pumping the queue again cannot dispatch the same item twice. Transcription,
microphone input and the model runner are controlled fixtures: this is not real
ASR, cloud model execution or physical-device microphone acceptance.

## Concurrent composers and latency diagnostics

Client composer text, quotes, files, uploads, pending edits and send/steer locks are
scoped to their conversation (and to the project for an uncreated conversation).
Switching tasks restores that task's own draft; an empty task starts empty. Active
voice sessions remain mounted offscreen until processing settles, so another task
can record while the first uploads or transcribes. Background callbacks address
their original task. Draft save queues are also independent per conversation.

A blue upload arrow inside a spinner is shown in the sending task's sidebar row.
Client upload/submission takes precedence over execution, cold-storage and waiting
icons; after acceptance the normal server state becomes visible again. Paused or
failed file transfers do not pretend to be actively uploading. The transfer state
is local to the browser doing the upload, and does not imply the server already
has the bytes. Leaving the entire page before acknowledgement can interrupt it.

Structured `[voice-timing]` events report multipart receipt/acceptance, audio
preparation, optional image context, each provider attempt/headers, completion,
and the provider's signed audio download. Original and prepared audio IDs are
linked without logging transcript, prompt, signed query, cookies or credentials.
Nginx's dedicated `codex-web-voice.log` adds request length, total duration and
upstream timing with query strings omitted. The same request ID joins proxy/app
records. Proxy total minus upstream time is only an approximate client/proxy
phase; it is not a direct measurement of mobile network throughput.

Run `node tests/browser/composer-isolation.mjs` after build with an installed
Playwright Chromium (optional `PLAYWRIGHT_MODULE_PATH`, `PLAYWRIGHT_BROWSERS_PATH`,
`CWW_BROWSER_TEST_OUTPUT`). The isolated server uses controlled transcription and
held requests to cover parallel text, voice and files, stale completion, retry,
proofreading, sidebar priority and mobile layout. Production ASR/model validation
is a separate authenticated acceptance step. Real iOS microphone behavior remains
a device-test boundary.


## Long recording recovery

Explicit voice retry retains the original submission, pending prompt, audio and task
selection. It uses the duration-aware waiting and request-level backup policy described
in [transcription providers](VOICE_TRANSCRIPTION_PROVIDERS.md#duration-aware-waiting-and-request-level-egress-recovery).
A successful upstream diagnostic alone is not task recovery: verify the original receipt
is completed, the original pending prompt materializes once, its transcript links to one
real user message/job, and processing actually starts. Never rewrite queue/database state
or send the same recording as a new user message to work around a failed receipt.

## Send during recognition

After stopping a recording, Send and Enter can hand the existing recognition
request to the durable pending queue. The editor becomes available for the next
draft. Refresh, cancellation and explicit retry retain one recording and one
queue item; late results cannot overwrite the next draft. Attachments and the
original model selection remain linked. This does not start a second ASR call.


## Stable voice slots and ordered guidance

A direct recording occupies one durable user-message slot while recognition runs. The transcript updates that same slot; attached images, links and message identity stay stable. A queued recording waits for dispatch. Guidance to a specific target reserves its slot at click time. During a scheduled wait, follow-ups remain queued until the task wakes.

Guidance binds to the original queued/running job until it can accept input. Text and voice actions share click order; a faster later recognition cannot overtake its predecessor. Finishing or replacing the target never silently redirects input to another job. Failed content stays available for explicit editing/retry. Refresh resumes durable state without billing a second recognition. Callbacks remain scoped to their originating conversation.

Draft image chips offer a separate preview dialog, keyboard Escape and touch controls. Closing it does not remove the attachment. Controlled browser checks are `node tests/browser/voice-queue.mjs` and `node tests/browser/voice-promote.mjs` after build with Playwright. See [migration and verification](UPGRADE_20261208.md) for provider/device boundaries.

## Draft recovery and voice edits

A recording can be edited while queued. An edit that finishes late cannot redirect speech to another running job. Reopening a browser tab can recover unsent text when session storage is available. If the server changed independently, review both drafts before keeping or discarding a conflict. An update waits for protected local work before reloading.

语音排队期间可修改内容。修改完成前原任务若已结束，系统会保留输入，避免误投。浏览器允许会话存储时，同一标签页可恢复未发送的草稿。与服务端版本冲突时先核对两份内容。关闭回复中的某个选项只会隐藏它，不会代替你回答。

## Editing and retrying one recording

同一会话的追问、待发消息和语音引导归入同一个任务。想独立排队请新建会话。回复可显示实际使用的模型与推理深度。排队内容可追加多段录音，临时转写错误最多自动重试五次。若界面提供单条切换，可只为这段录音改用另一服务。

一次编辑最多包含 12 段录音，按插入位置保留文字和音频顺序。自动重试通常间隔 10 秒，服务端指定的等待可能更长。手动切换会把该段音频发给所选服务，不附带会话、草稿、个人词库和图片，不改变账号偏好。内容拒绝不触发自动切换。参见[服务配置](VOICE_TRANSCRIPTION_PROVIDERS.md)。

Follow-ups, pending messages and voice guidance stay with the same task. Open a new conversation for independent work. Replies can show the model and reasoning effort actually used. Edit a queued message with multiple recordings. Transient recognition failures get up to five automatic retries. Where offered, switch providers for just one recording.

An edit accepts up to 12 clips. Recognition may finish out of order. Check the retained text and insertion points before sending. Retries normally wait ten seconds and respect longer provider delays. Switching sends that clip without conversation context, drafts, personal vocabulary or pictures and leaves the account preference unchanged. There is no automatic cross-provider replay.
