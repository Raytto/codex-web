# Gemini ACP execution and live steering

Worker 1.22.8 / managed Antigravity CLI 1.5.20 uses official ACP JSON-RPC over
stdio for task execution. Tool-free title tasks retain the existing headless
adapter. Each Job owns one native process and session. New sessions use
`session/new`; recovery uses `session/resume` without replaying history. The
client checks protocol 1 and the exact pinned CLI version, verifies the selected
native model slug against that session catalog, and calls `session/set_model`.
No engine/model/effort fallback is allowed. Profile isolation, native lifecycle
locks, cold-native existence guards, MCP configuration, workspace roots and
existing sandbox/deny boundaries remain in force.

A running `session/prompt` receives an additional `session/prompt` for guidance.
The official server resolves the previous prompt as part of the handoff while
the current tool/run continues. The adapter confirms that handoff, gives each
input a session/request receipt, and keeps the platform Job running until the
latest outstanding prompt completes. It does not kill/restart/replay to steer.
Cancellation sends `session/cancel`, then bounds process cleanup. Explicit deny
requests remain denied; unimplemented client methods are never auto-approved.
Only public assistant text and selected tool metadata reach user progress.

Normal Gemini pending messages are claimed as editing before dispatch, so a
transport ambiguity never becomes an automatic next-round send. A durable
`gemini_steer_deliveries` receipt binds pending ID, conversation, Job and message;
repeated HTTP requests return the same delivered receipt. Concurrent edit,
delete, restore and send are blocked while in flight. Uncertain messages and
attachments remain drafts; creating a new retry is an explicit user action.
Completed voice transcripts use the same receipt. Guidance requested while recognition
is running retains its separate durable voice delivery state. Quotes and
attachments go through the existing prompt builder; images use file paths,
not an unsupported silently dropped preload.

Remote nodes advertise `geminiSteering` and `geminiUsageCached`; old nodes keep
the queue interface and the server refuses live guidance until the node updates.
Existing logged-in nodes install the checksum-pinned runtime after a managed
Host/Worker restart. Empty nodes install through explicit login as before.

Verified official references (2026-11-30):
- https://antigravity.google/docs/cli/acp/
- https://antigravity.google/docs/ide/extensions/acp
- https://antigravity.google/docs/changelog (1.5.0 introduces live prompt steering)

Synthetic integration tests exercise steering during a native tool, receipt handoff,
resume identity and usage caching. A deployment must separately verify its configured
vendor account, runtime, browser and remote nodes. Repository tests do not establish
that any particular installation has live vendor access.
