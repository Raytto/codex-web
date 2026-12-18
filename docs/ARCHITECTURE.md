# Architecture

Current capability/configuration walkthrough: [中文](SETUP_GUIDE.zh-CN.md) · [English](SETUP_GUIDE.en.md). New Dot/Live/memory/storage boundaries and migration checks: [full update](UPGRADE_20261108.md).

Codex Web is a single-owner self-hosted application. Express serves the API and built React assets. SQLite stores users, sessions, conversations, messages, job events, settings, and server-side queue state.

The web process runs as UID 10001. A local supervisor launches Codex work as UID 11001 with a tenant-specific `HOME`, `CODEX_HOME`, conversation workspace, and library. The worker has no access to the application database. Files shared between the web process and worker use explicit filesystem ACLs.

The default durable layout keeps each tenant's conversation files below `tenants/<user-id>/conversations/`; host/root and remote-worker paths are separate, explicitly configured roots.

Each conversation has an `uploads`, `outputs`, and temporary runtime area. Generated deliverables, including thread-scoped images emitted by Codex, are copied to durable application storage. Large browser uploads use resumable TUS records and partial files inside the owning tenant; completed image cards request bounded WebP thumbnails instead of transferring originals. Archiving only hides an idle conversation and keeps its complete history and files available for restoration. Deleting is separate: it cancels queued/running jobs, removes the workspace and deliverables, and soft-deletes the database row so messages and events remain available for administrative diagnosis.

Finished Markdown and HTML deliverables remain private by default. An authenticated owner may enable a stable public reader URL. The public API exposes only a minimal file snapshot and an allowlist of same-message output images; it rejects remote, absolute, or traversing references, rewrites approved assets to scoped endpoints, records deduplicated access events in SQLite, and stops serving content when sharing is disabled or its server-checked 30-day expiry is reached.

The reader keeps HTML/Markdown in a vertical flow and uses bounded nearby-page rendering for PDF/EPUB. Browser `Range` objects are treated as transient view state: selections and annotations also store validated document-text offsets, so page turns, text-layer remounts, and Safari/WebKit layout changes can recreate the same passage without trusting stale DOM nodes or geometry.

The `html-report` skill is a managed platform asset, alongside the local spreadsheet skill. Its single seed lives under `account-resources/common/skills/html-report/` and includes the instructions, style guide, static template, and validator. Account initialization seeds the account skill library; skill synchronization installs the enabled bundle into the tenant's `CODEX_HOME/skills/`. Existing libraries receive versioned seed migrations without removing unrelated custom skills. The skill does not grant extra filesystem or network access: it only guides the low-privilege worker to produce a static, self-contained HTML deliverable.

Queued prompts and their attachments are stored by the server. The browser is only a view of that state. A queued prompt can be reordered, edited, deleted, or converted into a live steering instruction for the currently running Codex turn. Running and queued states are derived independently so an idle-but-queued conversation is not presented as actively executing.

On graceful shutdown, dispatch stops first and the process waits for active Codex executions to finish; queued work remains durable. If the process disappears while a job is running, startup marks that job interrupted and appends a visible message/event. It does not automatically retry a possibly side-effecting turn.

Whole-turn retries are also side-effect aware. Transient connection failures are retried only before the server observes that execution started. A model-capacity rejection has a narrower exception: it may retry indefinitely only when the attempt produced no meaningful command, file, tool, or stage progress. Capacity delays ramp from seconds to five minutes, then switch to thirty minutes after one hour; every error, wait, and retry start is persisted in the live journal and remains cancellable by the user.

Durable waits store their target conversation and model/reasoning selection in SQLite. A fresh-conversation wait creates its target while the plan is armed, so the browser can select it immediately and service restarts cannot create duplicate targets.

Conversation detail checks the current Codex rollout file size without loading the file. The UI warns at 500 MiB and points the user toward archiving the completed conversation and starting a fresh task.

Optional voice transcription receives a bounded context envelope. The budget is shared across the current draft, attachment names, small heads of text attachments, recent messages, technical terms, and at most a few validated images. Before upload, the browser stores the complete recording in an account/conversation-scoped IndexedDB draft for 24 hours. A client recording UUID and a server-side receipt keyed by that UUID plus audio size/hash make retries safe when the original response is lost; processing receipts recover to a retryable state after restart. Temporary audio remains HMAC-signed and short-lived.

The repository includes optional host-root execution, project routing, Remote Worker, account-management, personal-context, and cold-storage modules. They are fail-closed: without explicit sockets, tokens, provider endpoints, or key files they remain inert. The default Compose profile still excludes Docker socket access, host filesystem mounts, private network routing, and pre-provisioned user data.

## Durable attempt and device state

`job_attempt_state` separates logical Job ownership from individual execution
attempts and persists retry eligibility, accepted context and original artifact
baselines. Device enrollment and pending rotation use separate hash-only tables;
server-authorized runtime release and rollout lifecycle reconciliation travel
on the authenticated outbound Worker channel. See the invariants in
[durable retries and device credentials](JOB_RETRY_AND_DEVICE_CREDENTIALS.md).
Reader/chat selections retain native DOM identity and restored text anchors;
Agent streams preserve literal commands as described in
[content fidelity](AGENT_CONTENT_FIDELITY.md).


## Project boards, task handoffs and reader updates

The [project-board module](features/PERSONAL_KANBAN.md), using the compatible PARA storage/API names, keeps boards, areas, projects, resource versions and conversation relations in additive SQLite tables. Tenant-owned resource files are independent of the source conversation. Triggers capture a primary-project snapshot for Jobs and pending inputs; queue promotion carries the accepted snapshot forward. Reference associations do not inject context or change executor authorization. Revision checks and idempotency keys guard writes, while generation checks discard stale browser reads.

[Recovery checkpoints](TASK_RECOVERY.md) are captured before terminal cleanup and retrieved only across the same conversation/thread with valid job ordering. Successful completion closes prior recovery context. Writer shutdown forms an exit barrier before a new task takes ownership. Raw answer stream events remain durable but no longer consume the visible progress snapshot window.

Worker 1.19.7 carries sanitized reset-credit summaries and optional single-thread rollout byte counts. Reads are bounded and coalesced; account redemption remains on the selected machine with durable receipts. The reader adds paged/continuous PDF and EPUB modes without removing bounded rendering, and memoizes HTML/Markdown document insertion so UI updates preserve native ranges.

## Account preferences, project lifecycle and progressive reading

Account feature preferences use versioned compare-and-set writes and account-scoped SSE reconciliation. The UI preference is separate from server authorization and `CWW_PARA_ENABLED`. Additive board migrations preserve old IDs, resources and accepted input snapshots; the new workflow state has a four-state compatibility mirror for older code. Project completion and Agent Job completion remain separate events.

Share expiry is checked for every document/image request and when listing active shares. Sharing and cold-storage transitions serialize their writes. A cold conversation with expired local leftovers restores and verifies its prior generation under the same conversation lock before producing a new archive; a failed upload retains the previous verified generation.

The reader extracts embedded images into revision-bound, owner-checked endpoints and caches only text plus byte offsets. Parsing is bounded to four concurrent documents, 100 MiB per document and an 8 MiB / 16-entry text cache. The browser paints text first, then loads images in order with bounded failure continuation. Anonymous image endpoints recheck the active share after reading. See [reader behavior](READER_PROGRESSIVE_LOADING.md).

## Reader navigation

The shared `src/reader/navigation.tsx` handler keeps reader anchors in the current tab, preserves native modified clicks, and supplies an explicit Alt-click shortcut. Both authenticated and public readers render the return control. History traversal requires a distinct same-origin referrer whose path belongs to the configured application base; direct entries and other applications fall back to `/codex-web`. Remote file buttons reserve a new tab during the Alt-click and detach its opener before awaiting transfer. See [navigation behavior](READER_NAVIGATION.md).

## Durable schedules and transfer coordination

`recurring_tasks` and `recurring_runs` hold project schedules, revisioned edits, bounded history and unique scheduled occurrences. The existing timer scans due tasks; `BEGIN IMMEDIATE` commits the new conversation, pending input and next occurrence atomically. One outstanding execution per schedule includes queued/offline and one-shot-waiting conversations. Daily/weekly/monthly rules use IANA wall time; fixed intervals retain their schedule anchor. The UI exposes schedules at the start of project content, with a fixed account footer.

`node_transfers` stores coordinator metadata separately from conversation attachments. Worker 1.20.0 and the optional host bridge execute scoped endpoint commands; the server owns retry, epoch changes, route selection and cleanup state. The data path uses authenticated WebRTC or encrypted WSS memory relay under the configured application base path. Endpoint confirmation, final SHA-256, atomic publication and separate source/target cleanup receipts determine completion. Normal tenants cannot use the host transfer path as an alternative execution boundary.

Composer writes use a 45-second ordinary-write budget and a 10-minute new-file form budget; durable confirmation releases input before background refresh. Remote byte streams use independent 30-minute limits, up to 2 GiB per file and a bounded aggregate result budget.


## Base image and October updates

The [build and capacity guide](BUILD_AND_STORAGE.md) defines the base/document profiles, isolated build cleanup, direct bundled Codex runtime and upgrade migration. Default Compose retains read-only application layers, separate web/tenant UIDs, no Docker socket and empty optional host/Worker/model configuration. `documents` only adds office tools; it grants no host capability. Runtime state is created after installation under the configured state root and is excluded from build context.

[Voice submissions](VOICE_SEND.md) add durable accepted/processing/failed states and restart recovery; [opportunity cards](OPPORTUNITY_CARDS.md) start empty and disabled, enforce account/project ownership, CSRF on browser writes and scoped live-Job authorization on automation writes. These changes do not introduce phone/SMS login or production provider defaults. Migrations `2026101401` and `2026101402` require the usual pre-upgrade state backup. Worker 1.20.2 permits 256 automatic results per batch without raising byte/time limits.

## Complete workflows

The queue also tracks durable complete-task ownership, independent of individual Jobs. Epoch-bound claims survive waits and transport uncertainty; verified completion releases a slot after execution exits. Instance policy defaults to unlimited complete workflows (`MAX_ACTIVE_WORKFLOWS=-1`) while the existing resource guards remain active. See [complete task ownership](COMPLETE_WORKFLOWS.md).

Conversation lists now page IDs before hydration. Ordered attachment grouping is shared across history readers; voice history is projected once. Status subscribers share one read snapshot, recurring task workspaces load lazily, and dispatch caches owner counts within a single decision. These change read paths while preserving ownership and persisted history.

Conversation creation now uses account/project/request-scoped receipts; draft recordings bind to the acknowledged conversation without changing the original browser draft scope. Final choices persist on their matching reply. Verification waits retain workflow ownership while releasing finite admission only after execution exit. Optional cold-storage proof/queue tables do not activate the 24-hour policy. See [release and migration checks](UPGRADE_20261213.md).

## Selection, receipts and release (2026-12-18)

Model/reasoning selection uses a per-scope queue with generation-aware reads and serial writes; late catalogue responses cannot replace newer local input. Remote reconciliation uses message lookup indexes. Each conversation retains its task across follow-ups and execution generations while voice reservations maintain click order and delivery receipts. Auxiliary title arguments are shared with the standalone Worker; an empty explicit model disables naming. Optional committed storage publication binds the portable metadata chain to exact object receipts before scoped reclamation. See [upgrade](UPGRADE_20261218.md).

## Recovery boundaries

Tab-local drafts use account and conversation scope. Revision conflicts keep local edits for explicit resolution. Upload leases protect active transfers during bounded storage maintenance. A remote result can remain in delivery after execution ends. The server grants individual file transfers, checks each receipt and exposes retry or stop separately from job execution. See [Worker recovery](../remote-worker/README.md) and [storage](STORAGE_LIFECYCLE.md#destination).
