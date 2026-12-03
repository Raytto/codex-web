# Context and workflow receipt budget

The automation workflow endpoint projects successful replies at the server boundary
(`server/workflow-receipt.ts`). Both existing CLI transports and Remote Worker
dynamic tools receive the same projection without a protocol handshake.

- Every reply retains workflow ID, revision, epoch, state, phase and capacity.
  Nonempty reasons and a non-null closing Job are retained.
- `status` always returns the completion schema and release rule. It is the
  stateless recovery entry after compaction, reconnect or restart; no per-process
  or per-conversation "already shown" flag suppresses the contract.
- Progress/block/release-tracking success does not repeat the completion schema.
  A closing reply still explains that execution must exit before capacity is released.
- Authentication errors, stale revisions and other failures keep their existing
  status and error text. Completion validation and ownership are unchanged.
- Full workflow rows, submitted evidence, release records and audit events remain
  persisted. The authenticated `/api/workflows` view and local operator status
  interface retain full records; the projection is not a database migration.

Fixed host/tenant/Worker instructions use shorter equivalent delivery wording.
The HTML contract is duplicated only for the Worker's standalone sparse build;
`tests/context-contract.test.ts` checks equality across all four prompt entry
points and the security/delivery limits. Worker 1.22.5 carries that wording;
server-generated task instructions and receipts also benefit older compatible
Workers. New/resumed managed turns acquire the current instructions through the
existing launch path. Historical conversation messages are not rewritten.

Personal context retrieval, tool order, workflow state transitions, capacity,
durable waits, permissions and release verification are unchanged. No dynamic
tool loader or extra model round trip was added. `status` may be called again
whenever the completion contract is needed, including just before `complete`.

Validation covers HTTP status/block/phase/close, stale revisions, repeatable
contract recovery, retained closing identity, persistent evidence and audit,
plus existing wait/restart/authorization tests. Text token counts are estimates;
they do not establish billing, cache, latency or paired task-quality improvements.

## Scoped native context acknowledgements

A context receipt binds the conversation, native thread and engine fingerprint. An accepted unchanged revision can skip repeated rendering only for that same native scope. Thread or engine changes require fresh context; failed delivery does not acknowledge input. This stores protocol metadata, never a copied account profile.
