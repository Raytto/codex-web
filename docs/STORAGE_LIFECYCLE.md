# Optional storage lifecycle, backup and recovery

[配置总览](SETUP_GUIDE.zh-CN.md#7-存储备份与恢复) · [English setup](SETUP_GUIDE.en.md#storage-upgrade-and-acceptance)

This is an **opt-in host integration**, not a service enabled by base Compose. It keeps metadata local, encrypts immutable chunks, verifies remote bytes before isolation, and restores originals before use. Native Codex thread lineage, registered files, reader resources, voice, events and recovery dependencies have separate state. Unknown files are retained conservatively. No cloud identity, age key, backup data or production paths ship with it.

## 1. Prepare independent configuration

Use a separately installed host release with Node.js ≥22.13, compiled `dist-server`, production dependencies and `deploy/storage-*` helpers. Build it from the reviewed public commit; do not run the app with a private source checkout. Record its revision in `<host-release>/release-commit` using `git rev-parse HEAD`. The host may install optional dependencies; the base container remains small.

Install `age`, Python 3, `flock`/util-linux, GNU tar and the supported `aliyunpan` CLI. Obtain the tools from [age's project](https://github.com/FiloSottile/age) and [the CLI maintainer](https://github.com/tickstep/aliyunpan). The CLI is a third-party client, not an official cloud API credential service. Complete your own cloud-drive login; inspect its help/account output locally for your drive ID, config location and authorized directory. Never paste refresh tokens into a report.

Generate your own age identity with `age-keygen -o <private-identity-file>` and derive its recipient with `age-keygen -y <private-identity-file> > <recipient-file>`. Protect the identity with mode 0600 and retain an independent recovery copy. Existing installations must keep their existing identity and matching recipient; losing it can make encrypted objects unrecoverable. The cloud login token and age identity serve different purposes.

Copy `deploy/storage-lifecycle.env.example` to an instance-owned 0600 environment file outside Git. It starts disabled. Fill in every path/identity needed by the selected operations:

| Settings | Meaning and source |
| --- | --- |
| `STORAGE_INSTANCE_ID` | Your short stable installation identifier; letters/digits/hyphen/underscore |
| `STORAGE_STATE_ROOT`, `STORAGE_DATA_ROOT`, `STORAGE_TENANT_ROOT`, `STORAGE_DATABASE_PATH` | Actual host paths of this installation, including `codex-web.sqlite`; do not use container paths in a host process |
| `STORAGE_HOST_CODEX_HOME`, `STORAGE_HOST_USER_ID` | Explicit host administrator's Codex Home and the public reserved identity from your installation; ordinary tenants remain mapped to their own homes |
| `STORAGE_LIFECYCLE_ROOT`, `STORAGE_TRANSFER_ROOT` | Private catalogue/locks and bounded scratch directories with sufficient disk space |
| `STORAGE_ALIYUN_COMMAND`, `STORAGE_ALIYUN_CONFIG`, `STORAGE_DRIVE_ID` | Absolute CLI path, private CLI config path and your own drive ID |
| `STORAGE_REMOTE_ROOT` | A dedicated absolute directory on your drive, never `/`; no other installation shares it |
| `STORAGE_AGE_COMMAND`, `STORAGE_AGE_IDENTITY`, `STORAGE_AGE_RECIPIENT` | Executable and **file paths**, not key contents |
| `STORAGE_MAINTENANCE_GATE`, `STORAGE_MAINTENANCE_LOCK` | Your deployment/maintenance gate and lock; publisher and archive operations must agree |
| `STORAGE_BACKUP_PLAN`, `STORAGE_ENGINE_VERSION` | Private backup-plan JSON and selected engine version |
| `STORAGE_LEGACY_*` | Only when migrating an existing archive: original roots/isolation and cloud roots; leave unused roots empty |
| `STORAGE_SHARED_MEASURE_ROOTS` | Optional comma-separated extra roots to measure separately |
| `STORAGE_BUILD_CLEANER` | Optional operator-reviewed command; omit to avoid unrelated build cleanup |

Use an environment loader or `EnvironmentFile=` in your own host service. The maintenance CLI does not read the app's `.env` implicitly. The Web app only needs `STORAGE_LIFECYCLE_ENABLED=1`, the host bridge and `STORAGE_HOST_DATA_ROOT` mapping; keep cloud config and encryption identity on the host. Use the same declared state roots in bridge and storage processes. Do not put host secrets in browser configuration or the tenant filesystem.

## 2. Test before enabling a schedule

Take a consistent backup first. Use isolated copies, a dedicated cloud test directory and a private empty recovery destination. Set `STORAGE_LIFECYCLE_ENABLED=1` only in that test environment, then run from the installed host release:

```bash
node dist-server/server/storage-maintenance-cli.js inventory
node dist-server/server/storage-maintenance-cli.js measure
node dist-server/server/storage-maintenance-cli.js backfill
```

`inventory` creates metadata entries; it is not a read of the original contents and must not count as user activity. `backfill` is a bounded maintenance pass and can upload/isolate eligible data. Review its receipt and blocked reasons. The default batch is one item, 120 seconds and conservative mode. Active jobs, open files, conflicting paths and unknown native history prevent unsafe eviction.

For interactive reads, enable the host bridge using the same roots, open a known cold item in Codex Web, and verify the restored byte hash and ownership. Exercise cross-account rejection, interrupted download/retry, a real resumed native thread and browser restore progress. A `.pp-storage-index.json` file is an index, not the original file. Never recreate a missing original from the index.

When this passes, install your own service/timer for:

```bash
node dist-server/server/storage-maintenance-cli.js tick
node dist-server/server/storage-maintenance-cli.js monitor
```

`monitor` is a long-running access observer with `deploy/storage-access-monitor.py`; it must run with the host permissions needed to inspect usage. `tick` is a finite batch; a five-minute timer is a possible starting cadence, not an installed default. Use a single instance per installation and the shared maintenance gates. Set memory/CPU/time budgets on your service. Do not install another application's production timers.

## 3. Build a private backup plan

Create a mode-0600 JSON file at `STORAGE_BACKUP_PLAN`. A minimal shape is:

```json
{
  "format": "pp-storage-backup-plan-v1",
  "codeSha": "<your-reviewed-40-character-public-commit>",
  "keyRecovery": {"mode": "external", "reference": "<your-offline-key-recovery-location>"},
  "localRecoveryRoot": "/var/lib/codex-web-recovery",
  "extraSources": [],
  "excludeData": [],
  "excludeTenant": [],
  "excludeNative": []
}
```

Replace placeholders. `reference` describes where you keep an independent key copy; never place key contents there. Add explicit source/target entries for configuration, optional host service files or other required restore material. Symlinks require an explicit reviewed target and overlapping paths are rejected. The normal account data/native homes and registered metadata are collected by the engine; the encryption identity itself is excluded.

Run `storage-maintenance-cli.js backup` only after active runtimes have drained and your publisher/maintenance gate is held consistently. It uses bounded consistent SQLite snapshots, verified immutable chunks and a complete recovery manifest. It does not make a full staging tarball. `local-recovery` compacts the local point; it is not proof of a remote restore. `deploy/storage-publish-recovery-catalog.mjs` can publish encrypted recovery metadata and a portable helper after a verified backup. Its cloud receipt validates ciphertext and decrypted metadata; retain successful state to avoid rereading archived originals.

## 4. Restore into an empty destination

Keep the descriptor's path and your keys/config outside the failed installation. Supply the documented `STORAGE_*` identity/drive/root settings and run:

```bash
node dist-server/server/storage-recovery-cli.js \
  --descriptor /your-cloud-root/recovery/your-point.json \
  --destination /var/lib/codex-web-restore-test \
  --scratch /var/lib/codex-web-restore-scratch
```

Use your actual descriptor path. The destination must be an empty private directory; do not restore over live data. Validate file SHA-256 values, SQLite `integrity_check`, expected account/project counts, permissions and a separately started restored instance. Only then record an audited drill with `--record-drill-db <explicit-database-path>`. A CLI process exiting successfully or an upload existing alone is not a recovery proof.

For a portable single-file recovery without the app, see [the cloud recovery note](../deploy/STORAGE_CLOUD_RECOVERY.md) and `storage-recover-file.py --help`. The external helper does not need your original live database; it still needs your own authorization and encryption identity.

## 5. Disable and retain recovery

Stop the observer and archive/backup timers first. Setting `STORAGE_LIFECYCLE_ENABLED=0` stops new maintenance, but cold originals still require a working recovery path. Restore required objects before disabling the application's recovery integration. Keep verified remote objects, keys, descriptors and prior recovery points until their retention requirements and a real restore drill permit deletion. Do not run global Docker/cache pruning or delete another installation's archives.

Legacy conversation v1/v2 remains readable; v3 includes descendant/native lineage and file ownership. The new lifecycle engine is a distinct opt-in migration. It does not automatically upload a different engine's unmanaged account directory or assert complete third-party history coverage. When the old source is missing, retain an explicit unavailable boundary instead of inventing recovered contents.

## Object-only archival and local reclamation

Whole-site backup and object recovery are separate verification scopes. The catalogue publisher can publish verified object metadata without claiming a whole-site restore drill. Its successful descriptor readback records `descriptorProof` with the catalogue hash, descriptor identity and byte/hash evidence. If an older state has the same catalogue hash but lacks this proof, republish and verify the descriptor before treating that state as usable recovery evidence.

For an explicitly reviewed normal-mode service, set `STORAGE_MAINTENANCE_MODE=normal` in its own private host environment only after an independent object restore and key-recovery check. Retain the configured isolation grace plus version, reference, lease and active-process protections. This does not authorize deleting the cloud recovery chain, turning on whole-site backup/compaction or installing another instance's production timers. The public distribution keeps host scheduling opt-in; no private deployment installer or identity manifest is included.

仅启用对象归档与本地回收时，仍须先验证独立对象恢复、密钥保管、目录发布回读和descriptorProof。后台保持既定隔离期及所有保护；不因此开启整站大备份、数据库压缩或删除云端索引。


## Managed AGY native units

The optional host lifecycle can inventory only registered local AGY accounts and native IDs established by engine/job bindings. SQLite native units are checked against their supported schema and identity before archive or restore. Account/runtime locks prevent launching or deleting the same profile during lifecycle operations. Active jobs, open files, references, leases, verified cloud presence and the real quarantine duration continue to block unsafe release. Restoring keeps the same account and native conversation identity; missing cold originals cannot silently start an empty conversation. Unmanaged or unsupported records fail closed. This code capability and its synthetic tests do not establish real cloud restoration or natural three-day physical reclamation for a fresh installation.


## Legacy retries and native coverage (2026-11-23)

Legacy conversion keeps the existing global one-object cap and foreground yield.
Unresolved failures older than a day receive a retry ahead of never-attempted
backlog; a failed retry records its actual attempt time and lets fresh backlog
proceed. Transport/SQLite failures during streaming conversion retain their safe
diagnostic instead of being reported as archive corruption. The old package is
not verified until every member and the complete ciphertext pass validation.

Missing registered files can convert their own verified conversation package in
the same bounded slot. A conversion without an exact verified file mapping remains
blocked. Native families use actual parent/child metadata, account ownership and
exact indexed paths to already verified cloud members. A missing unrelated old
session cannot block a healthy family. Older v1/v2 packages do not contain lineage
snapshots: real surviving index rows may be reused, but absent rows are never
invented. An entirely dormant, already converted original stays covered without
an empty synthetic unit. Restoring an indexless legacy rollout validates its real
session identity and parent metadata before reporting resume success.

Native scans enroll real rollout paths before unit archival, so historical
unregistered files enter coverage and access observation. Unknown access starts
at actual enrollment; scans preserve existing usage times. Registration, pending
protection, verified cloud coverage, isolation and physical release remain
different outcomes. Preserve a fixed historical cohort and report unmatched or
changed files explicitly; do not turn unknowns into zero remaining bytes.

## Observer contention and retained legacy generations (2026-11-26)

The observer's refresh cursor advances in materialized 128-row pages and retries
only the current item, page or final watch configuration. Completed filesystem
checks and issue writes are not replayed from the beginning after a later BUSY.
The event loop drains helper output between pages. Usage remains FIFO, including
separate readers of the same item, with the existing 8 MiB pending limit and
fsynced helper markers.

A 45-second retry window now reports `storage_monitor_writer_blocked` with the
operation, elapsed wait and pending bytes, then yields before continuing that
same step. Recovery reports `storage_monitor_writer_recovered`. A contended
application writer does not become free when the observer restarts, so BUSY
alone no longer terminates an otherwise observing helper. The heartbeat and
ready acknowledgement stay behind pending usage; they must not claim current
coverage while persistence is blocked. Actual helper failure, queue overflow,
non-BUSY failure and process handoff still fail closed and retain real gap
protection. These queues are bounded memory, not a new durable task scheduler;
forced process loss still requires marker reconciliation and a genuine gap.

Conversation conversion also considers immutable `storage_legacy_generations`
when the current row was reset by an explicitly scoped historical restoration.
Selection and final commit recheck the live account owner, exact generation,
manifest/cipher hashes, path and size. The entire archive is still verified.
Conversion preserves current conversation state and newer local originals;
a historical native member cannot prove coverage of a later, larger missing
rollout or restore an intentionally cleared native session binding.

A previously downloaded ciphertext may be staged under the private lifecycle
root at `legacy-cipher-cache/<userId>/<archiveSha256>.age`. Conversion resolves a
safe non-symlink member, opens it without following links, and still runs the
entire cipher/manifest/member validation. Invalid cached input remains an
explicit failure; it is never trusted by filename or silently downloaded again.
Successful reuse records `legacy_ciphertext_cache_verified`. Cache entries are
rebuildable maintenance inputs; operators remove only their own exact staged
copy after accepted conversion, retaining the original recovery material.

## Interrupted conversion and reclamation retries (2026-12-01)

Legacy tar/raw-age conversion uses a five-minute **inactivity** watchdog, not a
maximum object age. Actual download, encryption, upload and verification work
refreshes it, including nested work while the archive reader is backpressured.
Range requests bound header/read waits individually; time spent yielding bytes
to a healthy consumer is not network inactivity. Cancellation reaches fetch,
chunk crypto and pending `flock` children. Error cleanup closes owned pipes,
terminates/reaps children and bounds joining an uncooperative source iterator.
Pending immutable upload identities remain reusable; after cancellation a
conversion cannot commit another verified chunk or import. Every member and full ciphertext still
must pass validation. The two-minute between-object budget remains unchanged.

`maintenance-progress.json` records the active phase and subject before work;
the durable phase cursor advances before entering an operation. The next
lock-owning pass audits an unfinished predecessor as `maintenance_interrupted`.
Transfer diagnostics report only stage, elapsed/idle duration and byte counts,
never provider URLs, tokens or member contents. The six-hour systemd limit is
still a final process boundary, not the ordinary recovery mechanism.

Legacy and replica reclamation failures last attempted more than one day ago
receive priority over untouched candidates. A new failure returns behind fresh
work, within the same one-object cap and foreground checks. Missing legacy
isolation is not by itself proof of release: reconciliation needs the exact
kind/subject/generation's historical purge audit (after real grace) and no
surviving renamed trash, or the current ledger's validated removal intent.
Existing ownership, immutable cloud/portable proof and path checks remain.
`legacy_release_reconciled` records zero newly released bytes at the actual
reconciliation time; only actual removal records physical release.

## Tick contention and identity-check diagnostics

Unchanged, exact owned item links are read before requesting SQLite's writer
lock. A tick does not label SQLite contention as a bad file. Individual safe
metadata steps (schema precheck, inventory receipt, final audit) use bounded
retries; whole phases and external operations are never replayed. A remaining
BUSY produces `outcome: deferred`, `retryable: true`, `failurePhase` and
`storage_database_busy`, to be resumed by the existing natural timer. Completed
side effects remain counted. Only completed rounds emit `maintenance_pass`;
failed/deferred progress and an `auditPending` flag survive in atomic local
receipts even when SQLite cannot record the final audit. The next lock holder
records that prior outcome. Foreground checks, phase rotation, object limits,
real usage times and recovery validation are unchanged.

Identity validation still requires the exact private single-identity file,
permissions and derived-recipient match. `age-keygen -y` execution errors are
classified separately as timeout, resource, interrupted, unavailable or failed;
they do not establish key corruption. Only transient timeout/resource/signal
failures get one bounded retry with the same ten-second timeout. No child
output, key/recipient data or raw subprocess exception is logged. Invalid
format, permissions, recipient mismatch and unresolved process failures remain
fail-closed. Never rotate keys or weaken checks to resolve these errors.

已有未解决的 native-purge、replica-purge、legacy-purge 失败在新最终验证队列首次登记时按精确账号/对象映射继承真实 last_seen_at，并记录 final_queue_retry_inherited；后续实际 attempt 优先，不能反复用旧 issue 刷新优先级。

## Instance opt-in: cloud-readback-24h-v1 (2026-12-11)

This policy is **disabled by default**, for every new instance. The additive schema does not activate it. After deploying and verifying a tested release, an authorized operator runs the installed `storage-maintenance-cli activate-local-24h <exact STORAGE_INSTANCE_ID> <authorization-reference>` with that instance's existing environment and maintenance lock. The database records the policy version, instance, authorization and real activation time. Use `migrate-local-24h` for another bounded page; normal ticks also continue migration. Do not run the full installer or restart the healthy independent observer for this policy change. A monitor still running older code is supported: exact gap audits are translated incrementally, not discarded. An unknown larger protection deadline remains blocked. Never copy another instance’s activation record.

For an activated instance, the following overrides the historical three-day/cache-pressure descriptions below:

- **Initial cold classification remains 15/30/60 idle days.** An observation gap closes at its recorded real time and protects affected objects for 24 hours. Migration preserves the old audits, actual use and retention classes, and records the exact old/new deadline and source audit.
- **Local deletion hold is 24 hours** from the exact version's verified upload (or, for legacy isolation, its real isolation/verification evidence). Real later use, restoration and gap deadlines run in parallel. No extra isolation period starts after final validation. Warm restored copies use 24 hours since the latest real use; changed data acquires a new version and a new verified-upload hold. A changed inode or mtime alone is not new content: full SHA permits reuse of the exact immutable version without PUT. Recent actual write evidence still postpones deletion.
- **Each configured maintenance tick rotates fairly between final verification and ordinary phases**, under the same maintenance flock, foreground admission and resource limits. A persistent queue covers files, events, native families and legacy copies. Attempts are recorded before work, failures back off, and overdue failures get a fair turn. A healthy in-flight object is not killed by the 120-second between-object budget; the existing progress/idle watchdog applies. The persisted phase cursor advances before an attempt; final verification cannot starve ordinary uploads or preparation.
- **Final verification means actual cloud readback**, exact ciphertext SHA/length, age/gzip plaintext SHA/length and complete ordered-file SHA, plus independent portable/backup mapping. Plaintext is streamed, not retained as another full-size file. The owned ciphertext temp is removed before recording proof. Proof binds owner/version/manifest, usage/window and exact local replica fingerprints. A short release lock can reuse it; new use, a changed replica, another version or a cloud check failure invalidates it.
- **The same successful pass releases the target local copies** and any consistent native history rows, after fresh guards. Files belonging to another account, unrelated versions, active reads/writes, family dependencies, unknown schema/ownership and unexpired protection remain untouched. Native/AGY unchanged rewarm families retain their original unit; changed history creates a new unit. Events retain source rows until the final proof passes. SQLite internal free pages are not physical bytes released. Cloud archives are not deleted by this queue.

Changed warm contents can be uploaded early while the protected source remains local, so usage and upload holds run in parallel where possible. A later index/history change supersedes a prepared native unit and requires a new complete unit. Generated event partitions are immutable history projections: unexpected local edits remain local with `storage_event_local_content_changed`; they cannot silently replace the original batch hash or its cloud binding.

`storage_final_queue`, `storage_final_proofs`, `storage_observation_windows`, `local_protection_policy_activated`, `observation_policy_migrated`, `final_cloud_readback_verified`, `final_queue_processed` / `final_verification_deferred` and existing physical-release audits provide recovery/diagnostics. A receipt saying attempted/deferred is not verification or release. Show pending uploads, protected local copies, eligible final readbacks, failed/unknown targets and physical releases separately; these stages overlap and must not be summed. Activation and tests are not production acceptance: retain before/after evidence, a natural due-object final readback/release, and real 24-hour unchanged/changed rewarm controls under managed continuation.
