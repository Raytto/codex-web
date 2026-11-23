# Reusable voice continuity

Ordinary server-project calls preload project knowledge before opening the Live
session. This fixes the gap between the original Agent's filesystem access and
the voice model's startup history. Dot retains its independent coordinator
checkpoint; remote projects retain conversation history and original-Agent
delegation (this change does not add a remote filesystem protocol).

## Startup

The host bridge resolves the active conversation and project from its own
read-only database, checks account/executor ownership, and reads:

1. `.pp-agent/voice/<conversationId>.md`: this conversation's continuity note.
2. Project `README.md` and `AGENTS.md`, if present.
3. Documents explicitly selected for this conversation in
   `.pp-agent/voice-context.json`, if configured.
4. The voice checkpoint also includes bounded recent messages, original user
   anchors, current jobs, pending requests and attachment references. Internal
   execution prompts are excluded. File excerpts are actual contents, while
   attachment filenames remain metadata only.

Example (use actual conversation IDs, not display titles):

```json
{
  "version": 1,
  "conversations": {
    "conversation-id": {
      "label": "English conversation coach; English by default",
      "sources": [
        {"path": "English/plan.md", "maxTokens": 1200},
        {"path": "English/sessions", "latest": true, "suffix": ".md", "maxTokens": 1000}
      ]
    }
  }
}
```

`latest` selects the lexicographically latest filename starting YYYY-MM-DD and
ending in `suffix`. Empty review directories are allowed. No recursive crawl or
automatic following of imported document links occurs. Paths are project relative;
symlinks, traversal, hidden selected sources, non-Markdown sources, special files
and files over 64 KiB are rejected. The built-in private continuity note is an
explicit exception to hidden selected sources, including when the Agent lists
that same note in `sources`. Other conversations' hidden notes remain forbidden.
Repeated selections of built-ins or the same resolved file produce one source;
the last explicit token budget applies. `sources` may be empty when the built-ins
are sufficient; otherwise it allows up to 12 items with integer `maxTokens`
between 100 and 3000. Configured missing documents fail
the call visibly instead of being represented as successfully read. Cold files
must be restored through the existing storage workflow, never recreated from an
index.

Sources retain paths, modification dates, hashes and truncation flags. Excerpts
retain both the beginning and end; their combined serialized budget is 4800
tokens. A prepared checkpoint stays below 7800 tokens, leaving room under Live's
8192-token startup input cap. This is a relevant working context, not a claim that
the voice model has the original Agent's entire native context or tools.
Each connection/physical recovery reads fresh sources; no permanent stale cache.

The stored checkpoint remains JSON. For Live startup, the conversation brief and
selected documents are rendered as readable text before the state/history data,
with source paths, dates and truncation flags. This makes already-read content
explicit instead of presenting it as an escaped file inventory. All source text
stays reference data. The full latest corrections and execution state remain;
if formatting would exceed 8000 input tokens, the bounded original JSON is used.
The coordinator's existing startup format and media/recovery controls are unchanged.

The voice model directly conducts coaching, teaching, recall and analysis when
loaded sources/history suffice. Mentioning previous notes or asking to continue
is not itself a backend lookup. Delegation is reserved for actual execution,
explicit persistence, changes to ongoing work, or facts missing from the prepared
context. An explicit request to re-check a file still invokes the original Agent.
Ordinary speech onsets use the existing media fence. Their interruption cue also
retains the prepared-context and delegation boundaries, so clearing an earlier
answer does not suggest that the model must fetch its notes again. The Dot cue,
stop-playback cue, media marker, microphone buffering and recovery controls keep
their existing behavior. Actual coaching and tool-use trials remain necessary;
instruction tests alone cannot prove the model chooses the right action.

## Maintenance

On call closure, a substantive call (at least 120 non-whitespace characters of
user transcript) queues one idempotent continuity task for the original Agent,
with source message IDs and dates. Greetings and microphone checks do not queue
work. It updates the small note and may refine **only that conversation's** source
mapping. Instructions preserve role, language, goals, confirmed facts and
corrections, open questions, actual task states and a next opening. Suggestions,
preparations and assistant transcripts are not user-confirmed outcomes.

The task is explicitly document maintenance, not permission to replay prior
business instructions, create reminders or scan unrelated histories. Existing
project recordkeeping rules still apply. Internal maintenance prompts stay hidden
from ordinary chat and subsequent startup history. If the backend is busy, the
update remains durable in the normal queue; a new call can still use the previous
note, current project files and recent messages. Future-date plans do not block
this maintenance task.

## Timely delegation

Current voice requests are identified by durable `conversation_voice_operations`
with positive source sequence numbers. They precede ordinary pending and queued
jobs, preserving FIFO among voice requests. Eligible running Codex work receives
the existing steer path; unsupported steering waits for the next turn. Running
work is never killed or overlapped to obtain priority. Existing workflow,
maintenance, memory, executor and account gates remain in force.

An armed future wake does not block voice delegation or continuity maintenance.
It is not cancelled, rescheduled or fired by these requests. Ordinary text queue
semantics are unchanged. A receipt distinguishes queue acceptance, actual
delivery and completed results; no queue receipt constitutes completed lookup.

For an ordinary conversation, a finalized result from the current voice request
uses `session.commentary.append` so the caller actually hears it. Progress and
other background data use the silent `session.thinking.append`. Delivery checks
the exact job/message association and current request revision again; old
results, typed work, automatic note maintenance, unconfirmed steering and
cancellation receipts cannot become a spoken completion. The original client
delegation ID remains attached even when another upstream delegation has no new
input. After physical reconnection, an ID from the old Live session is not reused.

The existing speech, buffered-input, output-stop, media-fixture and quiet-period
guards apply before either append, and the event watermark sends a result once.
Append text stays below 500 tokens. An API acknowledgment proves delivery, not
audible playback; real microphone/PCM acceptance must verify the returned answer.

Official protocol: [Live history and context](https://developers.openai.com/api/docs/guides/live-conversations),
[client delegation](https://developers.openai.com/api/docs/guides/live-delegation).
