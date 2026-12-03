# Project text tools

A remote project can opt into already installed, already authorized lg-text tools.
The policy is stored in `project_text_tool_policies` and binds the exact project,
owner, executor and root. A matching name such as `work` is never authorization.
An authenticated host owner can set `PUT /api/projects/:id/text-tools` with
`{"enabled":true}` (or false). Normal CSRF, ownership and active-project checks
apply. This does not install plugins, enable a disabled individual plugin, copy
credentials or grant platform permissions. Other projects retain their defaults.

For each admitted turn the runner resolves the project default against explicit
user choices in the conversation. Legacy inferred `apps=false,remotePlugin=false`
therefore no longer suppresses tools in an opted-in project. A deliberate
`关闭 lg-text` / `不用插件` still wins until the user explicitly enables it again.
Queries and `补英文` need no capability name. Disabling the project policy also
removes its inferred capability on the next turn.

The original conversation, native thread, job/workflow, recovery checkpoint and
messages remain intact. Start and resume receive the same feature configuration.
Ordinary steering uses the already loaded tools on the same turn. If a steering
message would change the inventory, it is rejected before delivery and remains
pending for the next turn; an accepted turn is never interrupted or replayed to
reload tools. Capability resolution does not itself submit a platform write.

Worker 1.22.7 probes `mcpServerStatus/list` for the thread's `lg-text` registration,
with `toolsAndAuthOnly`, before user input delivery. The probe is bounded to 12
seconds and never runs `plugin/list`. Catalog presence is distinct from a real
successful describe/query. Missing registration is a loading problem, not proof
of missing installation or expired OAuth. Only actual local installation evidence
can establish missing installation. Explicit authentication status, platform permission denial (including the upstream
`401 / no permission` response), and business validation (including duplicate deleted keys) have separate
instructions/status labels. Timeout remains unknown. No raw endpoint, credential
or upstream error is copied into diagnostic progress.

The short diagnostic execution wrapper is excluded from remote user-message
matching; it does not create a second user turn. Write results are never retried
on a loading failure. Preview, authorized commit, receipt/current-state lookup
and readback remain the platform workflow. A business restore endpoint is not
invented if the platform does not expose one.

Validation: project policy persistence and exact-scope tests, authenticated API
and CSRF tests, explicit opt-out, steering/no replay, original message matching,
new/resumed native requests, real bounded timeout, and distinct failure classes.
Production acceptance additionally requires real new/legacy Work queries and an
authorized write/readback; package enabled/auth flags alone do not pass it.

Production acceptance found that native app-server results can omit MCP `isError`
and that lg-text write denial uses `web api error: status=401 message=no permission`.
The Worker now checks the native failed-item status and this explicit platform
error envelope, giving permission semantics precedence over the HTTP status.
Successful documentation mentioning error codes is not a failed call. A successful
read with a denied preview must preserve the write blocker, not request OAuth.
