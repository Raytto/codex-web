# Complete task ownership

A complete task retains ownership across model Jobs, waiting, deployment and repair. Job exit alone does not release its slot. `MAX_ACTIVE_WORKFLOWS=-1` is the shared code and template default: it removes only the count of complete workflows. Set an integer from 1 through 10000 to serialize or bound complete tasks; zero, other negatives, fractions and invalid text reject startup. Restart/recreate the application after changing this private environment setting. Never edit the derived `workflow_settings.capacity` database row as another policy source.

Single-conversation serialization, global/per-user Job limits, executor availability, memory and disk protections remain independent. A capacity of 1 keeps an active workflow's slot during waits and failed attempts until verified completion; changing the capacity does not cancel already running work.

`pp_agent_workflow` is the compatible agent tool name. Start with `status`, then update `phase` or `block`. `complete` requires the current revision, actual functional/cleanup evidence and no remaining background work. It requests closure; the server releases ownership only after its linked execution exits and there are no owned continuations/retries or in-flight guidance. Pending sends, accepted recordings, guidance and outstanding result transfers block settlement. Unsent drafts do not. Follow-ups after completion reuse the conversation’s task at the normal FIFO tail with a new generation. Migration 2026121903 keeps historical job links. The prior result and release history remain available, while only outstanding or re-registered releases require verification. Open a new conversation for independent work. Delivered steering and newly armed continuations invalidate a completion proposal. A wait/repair reuses its workflow identity. Epoch-bound authority rejects stale or forged updates. Remote transport disconnects retain uncertain execution ownership until reconciled rather than silently starting duplicate work.

Users, projects, conversations, files, preferences and workflow ownership stay in the deployment's database/state. Additive migrations `2026110802` and `2026110803` create the workflow tables and bindings. Existing conversations are not silently reclassified as complete tasks; an authorized administrator may create an operator task with `node dist-server/server/workflow-cli.js enqueue --database /path/to/app.sqlite --key unique-key --title task-title --user USER_ID`. Bind only an empty acceptance conversation after verifying active ownership. The `bootstrap` compatibility command is only for a database without an installed workflow ledger; normal upgraded databases must not use it. Stop dispatch and back up state before an operator migration. Restoring a prior database would lose subsequent work and is separate from code rollback.

The public password login and tenant isolation are unchanged. Optional trusted host and Remote Worker transports use the same ownership protocol only when configured; the default installation does not enable a host root bridge.

Recovery details: [SQLite contention and interrupted execution](SQLITE_CONTENTION_RECOVERY.md). Owner explanations distinguish execution, exit verification, release acceptance and continuation waits; a stopped Job never releases ownership by itself.

## Durable external-owner continuation

`enqueue` is idempotent for the same stable source key. Only active admission
authorizes execution; read-only status does not admit a task. The scheduler now
admits eligible external queue heads and sends a persisted notification to their
original owner's existing event wait. No replacement agent is created.

The deployed workflow CLI supports `resume-bind --id <workflow> --receipt <private-receipt>
--owner <label> --conversation-url <original-HTTPS-conversation-URL> --database <database>`.
The source receipt must contain its workflow/conversation identities and match the
target source key. Credentials remain private. Network errors retry with bounded
backoff; cancelled/invalid waits require the original owner to bind a new wait.
Only the original owner may assert admission, execute, verify and complete.

Waiting details show the actual owner, phase, last progress, continuation state
and original conversation link. Retrying a failed notification never releases
business ownership. A missing binding is shown as requiring owner recovery.
`external-phase` records real milestones with fresh revision protection.


### Waiting for verification

When verification depends on a future condition, register a same-conversation wake first. Read the latest workflow revision and submit `suspend` with its `wakePlanId`, the original verification target and remaining checks in `checkpoint`, and `exclusiveWorkFinished: true`. Older tool schemas can send the same JSON through the job's workflow CLI. The server checks registered deployment receipts. A successful, settled execution releases capacity while retaining the original workflow. An armed ordinary continuation still follows its existing ownership rules.

A triggered verification re-enters its priority class behind work already ready. The resumed execution reads its checkpoint and compares the original deployment identity to production. Duplicate notifications share the original wake. Startup can adopt an older verification only with an identifiable final verification reply, original settled execution, a matching persisted wake, and no competing work. External supervisors continue to own acceptance and completion of their releases.
