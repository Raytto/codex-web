#!/usr/bin/env python3
"""Prepare a private host environment. No database changes, uploads or timers."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

TEMPLATE = Path(__file__).with_name("storage-lifecycle.env.example")
PATHS = ("STATE_ROOT DATA_ROOT TENANT_ROOT HOST_CODEX_HOME DATABASE_PATH "
         "MAINTENANCE_GATE MAINTENANCE_LOCK LIFECYCLE_ROOT TRANSFER_ROOT "
         "ALIYUN_COMMAND ALIYUN_CONFIG AGE_RECIPIENT AGE_IDENTITY AGE_COMMAND").split()


def require(ok, field):
    if not ok:
        raise ValueError("Check " + field)


def settings(source):
    require(source.is_file() and not source.is_symlink() and
            source.stat().st_uid == os.geteuid() and not source.stat().st_mode & 0o077,
            "private input ownership and mode (0600)")
    allowed = set(re.findall(r"^(STORAGE_\w+)=", TEMPLATE.read_text(), re.M))
    values = {}
    for line in source.read_text(encoding="utf-8").splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        key, sep, value = line.partition("=")
        require(sep and key in allowed and key not in values, "template keys")
        # A common unquoted subset of Node --env-file and systemd EnvironmentFile.
        require(not re.search(r"""[\s#$"'\\`\x00-\x1f]""", value), key)
        values[key] = value
    return values


def validate(values):
    def get(key):
        value = values.get("STORAGE_" + key, "")
        require(value, "STORAGE_" + key)
        return value

    require(re.fullmatch("[a-z0-9][a-z0-9_-]{0,63}", get("INSTANCE_ID")), "INSTANCE_ID")
    require(re.fullmatch("[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}", get("HOST_USER_ID")), "HOST_USER_ID")
    require(re.fullmatch("[a-zA-Z0-9][a-zA-Z0-9_-]*", get("DRIVE_ID")), "DRIVE_ID")
    root = get("REMOTE_ROOT")
    require(root.startswith("/") and all(re.fullmatch(r"[\w.-]+", part) and part not in (".", "..")
            for part in root.split("/")[1:]), "dedicated absolute REMOTE_ROOT")
    for name in ("TRANSFER_UID", "TRANSFER_GID"):
        require(get(name).isascii() and get(name).isdigit() and 0 < int(get(name)) < 4294967295, name)
    paths = {key: Path(get(key)) for key in PATHS}
    for key, p in paths.items():
        require(p.is_absolute() and p != Path("/") and p.resolve() == p, key)
    for key in ("STATE_ROOT", "DATA_ROOT", "TENANT_ROOT", "HOST_CODEX_HOME"):
        require(paths[key].is_dir(), key)
    for key in ("ALIYUN_COMMAND", "AGE_COMMAND"):
        require(paths[key].is_file() and os.access(paths[key], os.X_OK), key)
    require(paths["DATABASE_PATH"].is_file(), "DATABASE_PATH")
    excluded = [TEMPLATE.resolve().parents[1], paths["TENANT_ROOT"], paths["DATA_ROOT"],
                paths["HOST_CODEX_HOME"], paths["LIFECYCLE_ROOT"], paths["TRANSFER_ROOT"]]
    for key in ("ALIYUN_CONFIG", "AGE_IDENTITY", "AGE_RECIPIENT"):
        p = paths[key]
        require(p.is_file() and p.stat().st_size and p.stat().st_uid == os.geteuid(), key)
        require(all(root != p and root not in p.parents for root in excluded), key + " outside managed roots")
        if key != "AGE_RECIPIENT":
            require(not p.stat().st_mode & 0o077, key + " mode (0600)")
    account = json.loads(paths["ALIYUN_CONFIG"].read_bytes())
    require(isinstance(account, dict) and account.get("activeUID") and
            isinstance(account.get("userList"), list), "active CLI login")
    user = next((u for u in account["userList"] if isinstance(u, dict)
                 and u.get("userId") == account["activeUID"]), {})
    token = user.get("openapiToken")
    require(isinstance(token, dict) and isinstance(token.get("accessToken"), str)
            and token["accessToken"].strip(), "active CLI authorization")
    scratch = paths["TRANSFER_ROOT"]
    require(not scratch.exists() or (scratch.is_dir() and not any(scratch.iterdir())),
            "dedicated empty transfer directory")
    for key, p in paths.items():
        if key != "TRANSFER_ROOT":
            require(p != scratch and scratch not in p.parents, "separate transfer directory")
    require(all(paths[key] not in scratch.parents for key in ("TENANT_ROOT", "DATA_ROOT", "HOST_CODEX_HOME")),
            "transfer directory outside managed content")
    # Local proof with random data only. Never send identity material to the drive.
    plain = os.urandom(128)
    def run(args, data):
        return subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              check=True, timeout=15).stdout
    recipient = run(["age-keygen", "-y", paths["AGE_IDENTITY"]], b"").strip()
    require(recipient and recipient == paths["AGE_RECIPIENT"].read_bytes().strip(), "matching recipient")
    cipher = run([paths["AGE_COMMAND"], "-R", paths["AGE_RECIPIENT"]], plain)
    require(cipher != plain and run([paths["AGE_COMMAND"], "-d", "-i", paths["AGE_IDENTITY"]], cipher) == plain,
            "age round trip")
    return excluded


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=("local", "aliyunpan"), default="local")
    parser.add_argument("--config", type=Path, help="completed private copy of the host template")
    parser.add_argument("--drive-id")
    parser.add_argument("--remote-root")
    parser.add_argument("--output", type=Path, help="new host file in a private directory outside the checkout")
    args = parser.parse_args()
    if args.mode == "local":
        if any(v is not None for v in (args.config, args.drive_id, args.remote_root, args.output)):
            parser.error("Use --mode aliyunpan for cloud options")
        print("Local storage. No changes made to existing settings or schedules.")
        return
    if not args.config or not args.output or not args.drive_id or not args.remote_root:
        parser.error("Supply --config, --drive-id, --remote-root and --output")
    values = settings(args.config)
    for key, value in (("STORAGE_DRIVE_ID", args.drive_id), ("STORAGE_REMOTE_ROOT", args.remote_root)):
        require(not values.get(key) or values[key] == value, "existing destination (migration required)")
        values[key] = value
    require(values.get("STORAGE_LIFECYCLE_ENABLED") == "0" and
            values.get("STORAGE_MAINTENANCE_MODE") == "conservative", "disabled conservative template")
    out = args.output
    parent = out.parent.resolve()
    require(parent.is_dir() and parent.stat().st_uid == os.geteuid() and not parent.stat().st_mode & 0o077,
            "private output directory (0700)")
    excluded = validate(values)
    for directory in (parent, args.config.resolve().parent):
        require(all(root != directory and root not in directory.parents for root in excluded),
                "keep host settings outside checkout and managed roots")

    values["STORAGE_LIFECYCLE_ENABLED"] = "1"
    with tempfile.NamedTemporaryFile(mode="w", dir=parent, encoding="utf-8", delete=False) as tmp:
        name = tmp.name
        try:
            for key, value in values.items():
                if value:
                    tmp.write(f"{key}={value}\n")
            tmp.flush()
            os.fsync(tmp.fileno())
            os.link(name, parent / out.name)
        finally:
            os.unlink(name)
    print("Host environment prepared. Local age test passed. No cloud access or service activation.")
    print("Verify an isolated upload and restore before connecting the host bridge or scheduling maintenance.")


if __name__ == "__main__":
    try:
        main()
    except FileExistsError:
        sys.exit("Destination exists. Keep your environment on upgrades.")
    except ValueError as exc:
        sys.exit(str(exc) if str(exc).startswith("Check ") else "Invalid host configuration")
    except (OSError, subprocess.SubprocessError):
        sys.exit("Host path, permissions or local encryption check failed")
