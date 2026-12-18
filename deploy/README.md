# Deployment templates

The files in this directory are generic, opt-in templates. They do not contain
the maintainer's hosts, domains, credentials, database, tenants, or current
login state.

Install the base Compose profile and complete its backup/restore rehearsal
before installing any template. The host/root bridge, Remote Worker, cloud
cold-storage scheduler, shared Codex auth, and self-publish coordinator are
separate decisions; none is enabled just because its files are present. See
[`docs/DEPLOYMENT_OPTIONS.md`](../docs/DEPLOYMENT_OPTIONS.md) for the
questionnaire, prerequisites, acceptance checks, and disable paths.

## Storage location / 存储位置

Local storage requires no changes. To save disk space with encrypted cold
storage, follow the [host setup](../docs/STORAGE_LIFECYCLE.md#destination)
and run `python3 deploy/configure-storage.py --help` to choose your own
Aliyun Drive ID and a dedicated folder. Keep the generated host file out of
Compose. Confirm a restore before enabling maintenance.

本地存储无需设置，断网也能读取原件。需要节省磁盘空间时，按[配置指南](../docs/STORAGE_LIFECYCLE.md#destination)选择自己的阿里云盘和专用目录。
密钥与登录配置仅留在宿主。恢复依赖网络和密钥，请在启用维护前验证恢复，升级时保留原配置。

`codex-web-request-rebuild` records a clean Git commit in a durable queue;
`codex-web-rebuild-coordinator` consumes that queue one request at a time;
`codex-web-rebuild` builds, verifies, starts Compose, and checks health. Set
`CODEX_WEB_*` variables for a different checkout, state root, health URL,
Compose file, or service integration. Install the systemd units only after
reviewing those paths for your machine.
