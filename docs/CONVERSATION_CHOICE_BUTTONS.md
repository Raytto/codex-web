# Current-feedback choice buttons

This is a presentation shortcut within the existing running process journal.
Completed commentary can carry optional nonblocking `questions[{title,options}]`
from Codex on host or Worker. Older versions fall back to a deliberately narrow
explicit-choice plus flat-list recognizer. Final answers, reasoning, tools,
partial lists, code, quotes, nested lists and checklists stay ordinary text.
No event body, order, trimming rule, count or retention policy is changed.

Native `request_user_input_async` uses `phase: final_answer` together with
`delivery: async` and structured questions while the turn continues. That exact
nonblocking shape remains eligible; the phase alone must not hide its options.
Final replies without valid structured async questions remain plain text.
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
When the job completes, no unanswered question can block completion, request a
reply, create a reminder, restart execution or become active in a later job.
