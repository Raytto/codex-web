import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "deploy/configure-storage.py"


class Setup(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = root = Path(temp.name).resolve()
        self.output = root / "host.env"
        self.config = root / "draft.env"
        self.key = root / "key"
        subprocess.run(["age-keygen", "-o", self.key], check=True, stderr=subprocess.DEVNULL)
        (root / "recipient").write_bytes(subprocess.check_output(["age-keygen", "-y", self.key]))
        for name in ("data", "tenants", "home"):
            (root / name).mkdir()
        (root / "data/codex-web.sqlite").touch()
        (root / "config").write_text(json.dumps({"activeUID": "fixture", "userList": [
            {"userId": "fixture", "openapiToken": {"accessToken": "test-only-cloud-data"}}]}))
        (root / "config").chmod(0o600)
        keys = dict(INSTANCE_ID="demo", STATE_ROOT=root, DATA_ROOT=root / "data",
                    TENANT_ROOT=root / "tenants", HOST_CODEX_HOME=root / "home",
                    DATABASE_PATH=root / "data/codex-web.sqlite", TRANSFER_ROOT=root / "transfer",
                    MAINTENANCE_LOCK=root / "lock", MAINTENANCE_GATE=root / "gate",
                    LIFECYCLE_ROOT=root / "catalog", TRANSFER_UID=10001, TRANSFER_GID=10001,
                    HOST_USER_ID="00000000-0000-4000-8000-000000000010",
                    ALIYUN_COMMAND=Path("/bin/false").resolve(), ALIYUN_CONFIG=root / "config",
                    AGE_IDENTITY=self.key, AGE_RECIPIENT=root / "recipient")
        text = (ROOT / "deploy/storage-lifecycle.env.example").read_text()
        for key, value in keys.items():
            text = text.replace("STORAGE_" + key + "=\n", f"STORAGE_{key}={value}\n")
        self.config.write_text(text)
        self.config.chmod(0o600)

    def invoke(self, *args):
        return subprocess.run([sys.executable, SCRIPT, *args], capture_output=True, cwd=self.root)

    def cloud(self, remote="/archive/demo"):
        return self.invoke("--mode", "aliyunpan", "--config", self.config, "--output", self.output,
                           "--drive-id", "test-drive", "--remote-root", remote)

    def test_local_needs_no_files(self):
        self.config.unlink()
        self.assertEqual(self.invoke().returncode, 0)
        self.assertFalse(self.output.exists())

    def test_private_destination_and_upgrade(self):
        result = self.cloud()
        self.assertEqual(result.returncode, 0, result.stderr)
        before = self.output.read_bytes()
        self.assertIn(b"STORAGE_REMOTE_ROOT=/archive/demo\n", before)
        self.assertIn(b"STORAGE_DRIVE_ID=test-drive\n", before)
        self.assertIn(b"STORAGE_LIFECYCLE_ENABLED=1\n", before)
        self.assertNotIn(b"AGE-SECRET-KEY-", before + result.stdout + result.stderr)
        self.assertNotIn(b"test-only-cloud-data", before + result.stdout + result.stderr)
        self.assertEqual(self.output.stat().st_mode & 0o777, 0o600)
        self.assertNotEqual(self.cloud("/different").returncode, 0)
        self.assertEqual(self.invoke().returncode, 0)
        self.assertEqual(self.output.read_bytes(), before)

    def test_bad_paths_permissions_and_key_mismatch(self):
        for dest in ("", "/", "/../bad", "/prefix//child", "relative", "/a\nb", "/test/$USER"):
            self.assertNotEqual(self.cloud(dest).returncode, 0)
        self.key.chmod(0o644)
        self.assertNotEqual(self.cloud().returncode, 0)
        self.key.chmod(0o600)
        (self.root / "recipient").write_text("mismatch")
        self.assertNotEqual(self.cloud().returncode, 0)
        self.assertFalse(self.output.exists())

    def test_missing_cloud_authorization(self):
        (self.root / "config").write_text("{}")
        self.assertNotEqual(self.cloud().returncode, 0)
        self.assertFalse(self.output.exists())

    def test_host_secrets_outside_managed_files(self):
        for name in ("data", "tenants", "home", "catalog"):
            folder = self.root / name
            folder.mkdir(exist_ok=True)
            original = self.root / "key"
            misplaced = folder / "key"
            original.rename(misplaced)
            template = self.config.read_text()
            self.config.write_text(template.replace(str(original), str(misplaced)))
            self.assertNotEqual(self.cloud().returncode, 0)
            self.assertFalse(self.output.exists())
            misplaced.rename(original)
            self.config.write_text(template)

    def test_incomplete(self):
        self.config.write_text("STORAGE_LIFECYCLE_ENABLED=0\nSTORAGE_MAINTENANCE_MODE=conservative\n")
        self.assertNotEqual(self.cloud().returncode, 0)
        self.assertFalse(self.output.exists())
