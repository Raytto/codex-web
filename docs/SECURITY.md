# Security

Current capability/configuration walkthrough: [中文](SETUP_GUIDE.zh-CN.md) · [English](SETUP_GUIDE.en.md). New Dot/Live/memory/storage boundaries and migration checks: [full update](UPGRADE_20261108.md).

- Keep `.env` private and use a unique password plus a random session secret.
- The default tenant identities are generic `owner`, `member-a`, and `member-b`
  examples only; replace their UID/GID mapping during provisioning and never
  commit real account names or credentials.
- The web process runs as UID/GID 10001; tenant workers use distinct UID/GID values
  (the bundled examples start at 11001) and do not access the application database.
- The supervisor is the only component that launches tenant worker processes.
- Bind the application to loopback and expose it only through an HTTPS reverse proxy.
- Codex can execute code and modify files inside its tenant workspace. Only upload files you trust and review generated changes.
- The bundled `html-report` skill is static guidance and templates only. It adds no permissions; reports still run under the low-privilege tenant worker and are subject to the same output, preview, and public-share controls.
- The container is not a complete security boundary for hostile workloads. Its Codex sandbox requires relaxed seccomp/AppArmor settings for user namespaces.
- The default profile contains no host-root bridge, Docker socket, or host filesystem mount. Optional bridge and Remote Worker modules are present for operators who make an explicit trust decision and supply their own paths and credentials. A host-root bridge is a separate root process, not a harmless container toggle; obtain explicit consent, limit its absolute paths, and verify the socket ACL before starting it.
- Voice recordings and their bounded spelling/topic context are sent to the DashScope endpoint configured by the operator. Context can include the draft, attachment names, text attachment heads, recent messages, and a small number of images. Disable voice by leaving `DASHSCOPE_API_KEY` empty.
- A complete recording is kept only in the signing browser's account/conversation-scoped IndexedDB for 24 hours when recognition fails. The retry card offers explicit retry or deletion. Server receipts retain only the bounded result, audio size/hash, and status for the same 24-hour window; they are keyed by a validated client UUID and reject a changed payload under the same UUID.
- Archiving is not deletion: archived conversations retain messages, files, and Codex thread references until explicitly deleted.
- Public report sharing is opt-in. Anyone holding an enabled, unexpired link can read that report and its approved images without logging in. Links expire after 30 days; explicit renewal restarts that period. Disable the share immediately when access should end earlier.
- Set storage ceilings and a free-disk watermark. Resumable partial uploads expire automatically, while ordinary multipart uploads are rejected when the same limits would be exceeded.
- Interrupted jobs are never automatically retried because the previous turn may already have produced side effects.
- Back up state volumes and test restore procedures before upgrades.
- Cold-storage code is inert without all provider/`age` settings and an operator-managed provider CLI/scheduler. Do not treat an environment variable as proof that an encrypted archive was uploaded or can be restored; require a dry-run, hash check, and isolated restore rehearsal.

Please report vulnerabilities privately through GitHub's security advisory feature instead of opening a public issue.

## Independent Worker credentials

Normal Worker connections require a device-bound hash credential, not the
server-wide enrollment setting. Installation grants cannot take over existing
IDs; rotation requires saved-state acknowledgement or a verified reconnect.
Revocation affects one device and forbids fallback to shared authentication.
Administrative credential APIs require the reserved host-root session and CSRF
protection. Tokens stay in protected device configuration and one-time TLS
messages, never the outbox or status API. Existing installations must follow the
explicit, expiring [migration procedure](JOB_RETRY_AND_DEVICE_CREDENTIALS.md).
Clearing the bootstrap setting alone does not revoke issued device credentials.
Cold-storage [maintenance](CONVERSATION_COLD_STORAGE.md) keeps upload verification
and local grace periods even when processing all eligible candidates.


## PARA and recovery data

PARA routes share authenticated username/password sessions, same-origin checks and CSRF protection. Every board, resource and conversation relation is checked against the current account; a board link grants no executor or filesystem permission. Uploads are bounded to 64 MiB and existing account/disk quotas. Independent copies survive deletion or cold storage of the source conversation, so deleting a source is not erasure of a collected resource. Nothing is preseeded from an operator account. Set `CWW_PARA_ENABLED=false` to reject PARA operations while retaining storage.

Project background is snapshotted when an input is accepted. It is reference data, not an instruction override. Files are delivered only when explicitly selected, copied through the ordinary tenant attachment path, and hash-checked. Resource access rejects symlink escapes and preserves tenant ACL separation.

Recovery checkpoints are bounded, account-scoped operational data, not proof that an external action completed. They never authorize repeating side effects. Reset-credit APIs require the reserved host-administrator identity and CSRF protection. Queries do not consume credits; redemption requires explicit confirmation and a durable idempotency key. Credit IDs and credentials remain on the owning machine. See [reset-credit handling](CODEX_RESET_CREDITS.md).

Optional deployment progress accepts only known step fields. Ordinary accounts receive counts; only the host administrator sees blocking task titles. This repository includes no production backup configuration or privileged browser-session minting script.

## Feature visibility and expiring reader resources

Project-board visibility is an account preference, not an access-control boundary. Its API retains authentication, CSRF and owner checks even when the UI is hidden. A stale revision cannot overwrite a newer device choice. Existing board context is retained for linked conversations; hiding the feature does not revoke previously selected inputs.

Expiry checks apply to anonymous document, approved asset and extracted embedded-image requests, including HEAD. Embedded-image URLs are minted only for the authorized source document and validated against a content revision; replacing a file invalidates old image revisions. Reader files must be regular files, symlinks are rejected, and size/cache/concurrency bounds limit parsing. Raw document download remains a separate authenticated route. See [sharing](PUBLIC_FILE_SHARING.md) and [reader limits](READER_PROGRESSIVE_LOADING.md).

## Reader navigation boundary

Reader return controls only traverse a distinct same-origin referrer within the application's base path. Other origins and other applications on the same origin fall back to `/codex-web`. Explicit Alt-click tabs use `noopener,noreferrer`; remote-transfer tabs detach their opener before awaiting the transfer and close on failure. Navigation changes do not grant file or anonymous-share access; existing ownership, session and share-expiry checks still apply.

## Transfer and recurring-task boundaries

Node transfer management requires the configured host-administrator identity. Ordinary tenant accounts receive 403; automation requires a live job token belonging to that administrator. Empty host-socket configuration reports no host transfer capability. Each transfer connection uses a short-lived role token and a fenced epoch, with strict server origin **and application subpath** validation. The coordinator persists metadata, never file bodies or ephemeral encryption keys. Direct ICE UDP sockets are short-lived; there is no general file server, UPnP or router port-forwarding requirement. The trusted coordinator distributes peer keys; encryption does not protect against a malicious coordinator. See [full lifecycle and limits](NODE_TRANSFERS.md).

Recurring routes retain session, CSRF, account/project ownership checks and revision conflicts. One SQLite transaction creates a conversation, queued prompt and unique run record and advances the schedule. The queue retains its existing execution isolation and capacity checks. Active schedules block project archival; pausing/deleting a schedule does not cancel a previously created conversation. Host skill operations resolve project roots from their own read-only database, not a browser-supplied filesystem path.

Dependency locks include fixes for shell-quote, proxy-addr, sharp, source-map-js and KaTeX. KaTeX 0.18.2 is shared by direct rendering and Markdown math dependencies through an explicit override; render trust remains disabled. Operators should rerun the complete application and Worker audits when building, since advisory results change over time.


## Base image and October updates

The [build and capacity guide](BUILD_AND_STORAGE.md) defines the base/document profiles, isolated build cleanup, direct bundled Codex runtime and upgrade migration. Default Compose retains read-only application layers, separate web/tenant UIDs, no Docker socket and empty optional host/Worker/model configuration. `documents` only adds office tools; it grants no host capability. Runtime state is created after installation under the configured state root and is excluded from build context.

[Voice submissions](VOICE_SEND.md) add durable accepted/processing/failed states and restart recovery; [opportunity cards](OPPORTUNITY_CARDS.md) start empty and disabled, enforce account/project ownership, CSRF on browser writes and scoped live-Job authorization on automation writes. These changes do not introduce phone/SMS login or production provider defaults. Migrations `2026101401` and `2026101402` require the usual pre-upgrade state backup. Worker 1.20.2 permits 256 automatic results per batch without raising byte/time limits.

The one-shot `init-state` container has CHOWN/DAC_OVERRIDE/FOWNER only to initialize the two application state mounts; it has no network, host root mount or Docker socket. Existing tenant data, including any operator-created Codex login state, remains in those mounted state directories; the initializer changes permissions and does not bake their contents into an image. Its successful exit is a dependency of `app`. The long-running app retains only SETUID/SETGID/KILL and delegates work to the tenant UID; initialization capabilities are not granted to it.

Complete-workflow mutations require account/project ownership, the current revision and execution epoch. Lost remote transport is an uncertain execution, not permission to dispatch a duplicate task. Completion evidence never bypasses normal file/project authorization or the deployment operator's own release verification.

The public instance endpoint and embedded HTML config expose only seven brand/base-path fields. Paths, provider keys, session secrets and capacity policy are not serialized. The optional host process now also requires an explicit HOME and database path; inherited legacy host authority does not enable a public bridge.

Reader cleanup locks use the instance-owned persistent cold-state mount. The initializer rejects symlinked cold-state/lock roots and sets only those directory owners/modes; the application root remains read-only and existing archives are not recursively reassigned.


Optional host Claude uses an independently installed root-owned boundary and empty-default settings; see [its prerequisites and limits](CLAUDE_CODE.md). Website authentication remains username/password. Ordinary sessions default to 720 hours unless overridden; existing rows retain their expiry.

Project text-tool opt-in binds the exact owner, node and root. It exposes already installed tools only, without installing plugins, transferring credentials or granting write permissions. Explicit opt-out wins; inventory changes remain queued rather than replaying an accepted turn. See [project text tools](WORK_TEXT_TOOLS.md).

Per-account transcription preferences are authenticated and CSRF protected. They select an already operator-configured provider, never a client-supplied endpoint or key. The optional 24-hour storage policy requires explicit exact-instance activation and verified cloud readback before releasing protected local replicas. Workflow verification suspension retains its original wake and deployment identity; it cannot accept a release. See [upgrade checks](UPGRADE_20261213.md).

## Auxiliary naming and committed storage (2026-12-18)

`CWW_CONVERSATION_TITLE_MODEL` is empty by default. Auxiliary naming fails closed without an explicit model and existing user authentication. Scoped retry requires host authorization, original failed audit identity and unchanged first-message/file bindings; it cannot import a thread or accept an operator prompt. The shared CLI profile is ephemeral/read-only with tools/history disabled. Committed storage release is a separately activated exact-instance policy; changed/unknown/active owners, restore activity or incomplete portable/cloud proof block deletion. Password authentication and base Compose privilege/mount boundaries are unchanged. See [upgrade](UPGRADE_20261218.md).

## Archive and result ownership

Use a private host-only file for the [optional archive](STORAGE_LIFECYCLE.md#destination). Keep the cloud session and age identity out of Git, the Web container and tenant mounts. Local verification of a key pair cannot prove cloud durability. Rehearse recovery on an independent copy. Remote result grants bind the original worker, job and delivery. A retry is scoped to the stored result and does not authorize another run.

## Voice routing and ownership

Check the private `.env` before upgrading. Remove the obsolete `OPENAI_TRANSCRIPTION_PROXY=direct` line or change it to `codex` to avoid startup rejection. Leave keys and models empty for text-only use. OpenAI transcription requires an HTTP(S) proxy origin or, in `codex` mode, both `CODEX_PRIMARY_HTTP_PROXY` and `CODEX_BACKUP_HTTP_PROXY` (HTTP origins with explicit non-default ports). Live accepts its own `CODEX_WEB_LIVE_PROXY_URL` and otherwise needs that pair. Vocabulary review requires the pair in its execution environment. These routes never fall back to a direct connection.

Provider changes require an eligible failed recording belonging to the signed-in user. A change is scoped to the recording and excludes private context. Guidance whose target has expired stays available for review. See [speech settings](VOICE_TRANSCRIPTION_PROVIDERS.md).
