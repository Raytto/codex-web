# Antigravity usage display

## Current cache and refresh contract (2026-11-30, Worker 1.22.8)

Ordinary usage requests are snapshot-only, including expired/empty snapshots:
no CLI launch and no upstream wait. Each node/account manager saves only
validated quota DTOs in `usage-cache.json`; restart can immediately read the
previous successful values and original individual timestamps. A server-side
user/node/account mirror in user_settings supplies prior values with an explicit
unavailable warning when a node is offline; it never borrows another node login.
Account mutations invalidate mirror aliases, and late replies cannot repopulate them.

Collection runs one second after manager startup, on active-runtime acquisition
(task start), and every five minutes independently of panels. Task triggers have
a one-minute age threshold; manual refresh has a five-second throttle. Per-account
requests coalesce and at most two accounts collect concurrently. A failed refresh
retains previous values and their original successful timestamps. The UI retains
its snapshot during manual refresh and across menu remounts, reads cached data once
a minute while visible, and explicitly marks data older than ten minutes.

Worker 1.22.8 advertises `geminiUsageCached`; ordinary reads are refused for old
nodes so an old CLI collection cannot reintroduce a blocking view. The pinned adapter expects native CLI 1.5.20. Live usage/credits need a separately authorized account.

## Historical 2026-10-24 baseline

The following describes the earlier implementation; its refresh and restart
behavior is superseded by the current contract above.

Account management and the active-conversation capacity panel display the connected Google account's supported model quota groups, refresh times and remaining credits. These values are distinct from Codex context-window and rollout size. Missing or unavailable metrics remain explicit; refresh failures do not replace them with invented numbers. Account credentials remain on the selected execution node. See [multi-engine setup](MULTI_ENGINE.md).
