# Current-feedback choice buttons

This is a presentation shortcut within the existing running process journal.
Completed commentary can carry optional nonblocking `questions[{title,options}]`
from Codex on host or Worker. Older versions fall back to a deliberately narrow
explicit-choice plus flat-list recognizer. Reasoning, tools,
partial lists, code, quotes, nested lists and checklists stay ordinary text.
No event body, order, trimming rule, count or retention policy is changed.

Native `request_user_input_async` uses `phase: final_answer` together with
`delivery: async` and structured questions while the turn continues. That exact
nonblocking shape remains eligible; the phase alone must not hide its options.
Final replies use the separate completed-result rules below.
The text fallback also accepts direct Chinese alternative questions addressed
to the user ("你…还是…？") followed by a complete flat option list.

A click sends the exact option through the existing current-job `steer` transport,
with no composer drafts, attachments, pending prompts or selected-model changes.
Only an acknowledged send becomes the ordinary user message and existing native
steer receipt. That receipt's deterministic message identity decorates the still
visible list with `（已选择）` after a reload. There is no persisted question state.

The server rechecks job ownership, running status, source visibility and exact
option membership. It never inserts a Job or falls back to next-turn queueing.
Concurrent clicks share one in-memory send; ambiguous errors retain that result
for the running job instead of retrying. A server restart disables shortcuts for
pre-existing running executions, avoiding ambiguous redelivery across a restart.
Normal manual reply remains available. AGY does not expose these buttons while
its current transport has no live steering support.

When the existing journal drops the source, its component and buttons unmount.
When the job completes, unanswered process questions never block completion,
create reminders or restart execution. Separate footer rules below may present
an explicit question from the latest completed result.


## Reply choices above the composer

The latest published Codex result may expose a complete, explicit question above the composer. The footer accepts literal final alternatives or a corroborated restatement of the same unanswered native question. Original option labels are retained. Examples, quotes, code, checklists, a different proposal, missing evidence and stale results stay ordinary text.

The server validates the account, conversation, source job/result and exact option in one transaction. A click sends the entire label as one ordinary next-turn message/job without unsent draft text or files. Repeated clicks return the same durable receipt. Other answers, new pending input or a changed latest result invalidate the source. This is a manual action, not automatic continuation or an approval bypass. Running-process choices retain their existing live-steer semantics.
