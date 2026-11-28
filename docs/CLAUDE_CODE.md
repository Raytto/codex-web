# Optional host-only Claude Code

The base installation remains Codex with username/password website login. Claude is an optional execution account, separate from website authentication. No Claude package, vendor credentials, model catalog, proxy topology or privileged host mount is included by default. Remote Workers and ordinary tenants cannot execute Claude through this adapter.

An operator must independently review and install a root-owned launcher based on `deploy/claude-code/sandbox.py`. The application refuses a missing, relative, symlinked or writable-by-others launcher. Configure these settings in the optional host executor environment; leave all empty for the base installation:

- `CODEX_WEB_CLAUDE_LAUNCHER`: absolute path to the root-owned Python boundary.
- `CODEX_WEB_CLAUDE_POLICY`: absolute root-owned mode-0600 policy file.
- `CODEX_WEB_CLAUDE_VERSION`: explicitly verified numeric CLI version. Install that official native package under the node's private `agent-accounts/claude/runtime/<version>/package/claude`; verify the registry integrity before installation. No installer downloads an unpinned package implicitly.
- `CODEX_WEB_CLAUDE_MODELS`: comma-separated official aliases authorized for this account (`sonnet`, `opus`, `haiku`). Empty means no catalog.
- `CODEX_WEB_CLAUDE_DEFAULT_EFFORT`: an explicitly chosen supported effort (`low`, `medium`, `high`). Empty means no catalog. These inputs do not grant vendor subscription access.

Policy schema (values below are reserved documentation placeholders and will not provide working egress):

```json
{
  "version": 1,
  "primary": {"host": "192.0.2.10", "port": 8080},
  "backup": {"host": "192.0.2.11", "port": 8080},
  "protectedPaths": ["/opt/example-private-state"],
  "platform": {"host": "127.0.0.1", "port": 3000, "authority": "workstation.example"}
}
```

List all host credential, application-state, backup and infrastructure roots in `protectedPaths`; project roots may not overlap them. `platform` is optional and only needed for job-scoped platform tools. Its destination must be loopback. The broker accepts only fixed job-authorized tool routes with the original scoped token; it is not an arbitrary URL proxy.

The host boundary needs Linux, root supervisor, Python 3 with `os.setns`, bubblewrap, util-linux user/mount namespaces and idmapped bind mounts for private web-owned files. The ordinary Compose supervisor does not grant these extra host privileges. Never enable them merely to silence an unavailable optional capability. Install this boundary outside mutable project roots, using a root-owned deployment location and independent service configuration.

Before a turn or login, the boundary checks each configured proxy over certificate-verified HTTPS and verifies a Japanese exit. It chooses primary then backup, with no direct fallback. The child has no external network interface or DNS route; its only network path is a Unix-socket HTTP broker. Internal addresses, arbitrary host mounts and direct bypass are rejected. Proxies and their host routing remain the operator's responsibility; this repository does not install a private network or firewall topology.

Use Settings → Account management → configured host → Claude Code to begin official authorization. Only vendor OAuth pages on the allowlisted domains are accepted. Paste the one-time code into the existing dialog. Secrets stay in the node-local private profile; do not copy another installation's login state. Missing prerequisites keep the UI unavailable and do not silently route work to Codex or Gemini.

Claude preserves its own native ID and account binding. Mid-turn steering is acknowledged in the existing conversation after transport receipt; ambiguous delivery is not automatically replayed. Public progress is parsed from native events without exposing private reasoning. Background tasks and native cron are disabled: the platform owns durable waits and process cleanup. A result alone does not finish a turn until the process exits and every input is covered.

Run `python3 deploy/claude-code/test_boundary.py` in an accessible checkout on a suitable Linux host to exercise namespace, file-owner, live-upload and proxy-bypass boundaries. Automated transport fixtures do not prove real vendor login, subscription access or a working regional exit. This release does not claim those production checks for a fresh public installation.

## Account usage

The conversation menu can read the selected node's current Claude account usage
and reset windows. This is optional and uses that node's isolated launcher and
existing account authorization, never another node's login. No account means no
network request. Automatic reads cache for five minutes, manual refresh is bounded,
and 429 backs off. Failed reads retain explicitly stale data; absent usage never
becomes 0%. Account switches discard in-flight responses from the previous account.
The default base installation still ships no Claude binary or vendor credentials.

When upgrading an already configured host node, reinstall the reviewed root-owned
launcher using the existing host procedure, retaining its own private policy.
The launcher uses the public `CODEX_WEB_AUTOMATION_*` and task-CLI environment
names (the shared workflow CLI keeps `PPAGENT_WORKFLOW_CLI` for compatibility).
Account usage reads remove task automation identity and never gain task tools.
