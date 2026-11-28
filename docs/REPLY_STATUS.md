# Final reply status

Reply status is a deterministic Markdown rendering protocol. Public accounts
may opt in through their own instructions; no account-specific prompt is injected.

The visible badge is an ordinary Markdown link with an exact fragment target:
`[成功](#pp-status-success)`, `[失败](#pp-status-failure)`, or
`[待你反馈](#pp-status-pending)`. The shared protocol has a bounded label allowlist.
The assistant Markdown renderer replaces these links with fixed styled `strong`
elements. It does not enable HTML. Code blocks remain code. Pending body badges
are orange, while unread pending dots are amber for contrast in the dark sidebar.

Only the leading, unindented top-level label run supplies the overall result.
Later sub-results, quotes, code, attachments and progress never supply it. A
leading conflict resolves failure > pending > success. Partial completion uses
pending; absence or invalid syntax means unknown, displayed as a green unread
dot with an explicit “未识别结果” description, not verified success.

Migration 2026112602 adds nullable latest reply status, message ID and timestamp
columns without scanning, rewriting or restoring history. `finalizeJob` caches
the parse in the message transaction; completed observer imports cache their
canonical final items. Running snapshots never update it. Cached identity and
message ordering reject replays and late older messages. A new untagged final
clears the previous classification. The first unread anchor and seen behavior
are independent and unchanged. Message IDs are logical references so cold
history eviction does not erase the lightweight sidebar state.

The cache and renderer contain no model calls; the visible reply
is the only status report. List APIs return existing conversation metadata and
do not fetch message bodies to classify them.

Regression coverage: `tests/reply-status.test.ts`, existing finalization,
remote-controlled-turn and application suites. Production acceptance must also
exercise real requests, resumed sessions, sidebar clicks/seen state and viewport
rendering; a successful build alone is insufficient.
