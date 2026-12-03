# Task callback persistence

Worker progress, thread identity, context usage and quota callbacks are processed
by a per-Job ordered `SqliteJobEventQueue` in the Runner. This applies to the host
bridge, isolated tenant Worker, Remote Worker and direct execution paths.

- Successful callbacks apply synchronously in an atomic transaction. Thread
  claims and controlled-turn metadata use nested savepoints. BUSY/LOCKED attempts
  set the SQLite busy timeout to zero and retry outside the event loop.
- On the first contention, serialized callback inputs commit to a separate FULL
  synchronous SQLite journal in `data/job-event-spool` (directory 0700, files
  0600). No personal-context echoes, executable callbacks or commands are stored.
  Once a journal exists, subsequent callbacks are journaled before being queued.
- Each queue is limited to 4,096 callbacks and 16 MiB payload. Each journal has a
  32 MiB physical page cap, and at most 16 journals may exist per instance,
  including retained failures. A disk failure or capacity limit stops this
  execution explicitly. No unbounded memory/disk buffering is permitted.
- The original 30-second memory-only limit remains for callers without a journal.
  A durably buffered queue may wait up to ten minutes per pending callback;
  expiry still stops the affected execution. This is a persistence grace period,
  not permission to hold an operational write transaction for ten minutes.
- Callback effects and a main-DB high-water receipt commit atomically. Journal
  acknowledgement follows that commit, so a crash between the two cannot
  duplicate events. Completion waits for the journal to drain.
- Cancellation, overflow or a write failure keeps already journaled progress.
  Startup and a bounded periodic inactive-job pass replay only DB persistence,
  with owner/session checks. Deleted owners are not recreated; older jobs cannot
  overwrite a newer conversation's current session/context. Failed or interrupted
  jobs gain refreshed recovery checkpoints. No journal can dispatch a model,
  execute a tool, create a wake, or claim successful final delivery.
- Extended outages still fail closed; terminal persistence and execution-exit
  fencing retain their existing bounded retry/recovery behavior. Corrupt/unusable
  journals are retained with body-free diagnostics, not silently discarded.
- `appendEvent` still atomically allocates sequence, inserts the event and updates
  Job metadata. The live SSE notification is observable after the synchronous
  callback returns; restart replay is available through normal persisted history.

Use supported application APIs for online data changes. When a scoped maintenance
transaction is unavoidable, perform full-database scans and file operations
outside the write transaction. Inside the transaction, validate only the intended
rows, write the bounded changes and commit promptly. Keep a scoped before-image
and compare current values on recovery; do not restore an old full database over
new user activity or replay an interrupted migration blindly.

Regression coverage includes a real SQLite writer held for more than five seconds,
non-blocking callback delivery, ordering/no duplicates, finalization draining,
bounded failure, memory limits, cancellation, atomic rollback and Runner integration.

## Final result persistence and publication

Finalization status, staging journal, files-ready journal, result transaction and
completion publication use the same bounded asynchronous SQLite write retry.
Only the failed persistence operation is retried; file preparation, model turns
and executed tools are not replayed. The personal-context revision travels in the
optional recovery payload field and commits in the result transaction, so there
is no separate metadata write after the answer has been committed.

Once `finalizeJob` commits the answer and files, late notification or cleanup
errors cannot change its completed status into failed/cancelled or reset the
conversation while a newer turn is running. A publication error preserves the
`db_committed` journal and records `finalization_error` for diagnostics. The Web
process retries only inactive, completed, database-committed publications every
30 seconds and waits for any in-flight recovery during shutdown. It never resumes
model execution or changes historical failed jobs in that background pass.
Startup recovery retains the existing handling of pre-commit journals.

Completion events are checked before retry, and publishing the journal is
idempotent. Errors before a durable result exists, including actual file integrity
or storage failures, retain the failure path. A prolonged database outage is not
reported as successful delivery before the result transaction commits.

The finalization regression uses a second real SQLite connection to contend at
each phase, including a writer held for over five seconds. It verifies event-loop
responsiveness, one execution/message/file/completion event, deferred publication,
newer-turn preservation and atomic context revision rollback.

## Scoped terminal-history restoration

`deploy/restore-conversation.py` restores only an explicitly selected owner and
conversation from a read-only snapshot. Prepare original-file inventory and the
recovery notice first; preview by default, `--apply` is required to write. It
checks targeted references outside the transaction, preserves completed jobs,
clears obsolete native bindings, imports no live queue/wake/workflow, and uses a
MAX upsert for trigger-maintained event sequence watermarks. A deadline aborts
SQL work (default 1.5 seconds; maximum 2 seconds), with a separate bounded lock
acquisition budget. Filesystem/fsync latency cannot be given a hard SQLite
transaction-duration guarantee; after interruption consult the in-DB receipt.

The base rows are staged with `deleted_at` set and `deletion_state=restoring`;
APIs, normal deletion GC and event pruning exclude them. Event batches contain
at most 128 rows and yield between commits. The in-DB plan hash and offset
advance with each batch, so a killed client can resume precisely. All target-row
comparisons happen outside write transactions. Only the final short transaction
clears the staging state and marks the receipt complete; independent-connection
verification follows. Matching retry verifies the same data without re-importing. Mismatched IDs/plans fail closed. No whole-table foreign-key scan,
file copy, archive extraction or checksum runs under the write lock. The tool
removes only fresh empty workflow bookkeeping created by historical job INSERT
triggers inside the still-uncommitted import; it does not release live workflows.

## Scoped reversible stream checkpoints

New stream dictionaries, shadow counts and a compatibility read view are additive migrations. Defaults keep full events. An operator may enable shadow mode for a single authorized conversation, then delta mode only after matching shadow evidence. Disable writes and expand bounded pages before a downgrade; see [upgrade instructions](UPGRADE_20261203.md). No global compression switch or private conversation is preconfigured.
