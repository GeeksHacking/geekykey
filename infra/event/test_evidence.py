import json
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from catalog import Catalog
from evidence import Approval, Receipt, verify


def signed_config(data, stack, /, **overrides):
    # Construct the producer's wire format independently of the verifier.
    event = Catalog.model_validate(data).select(stack).model_dump()
    pins = event["release"]
    now = int(time.time())
    approval = {
        "nonce": "a" * 64,
        "run_id": 123,
        "run_attempt": 2,
        "purpose": "release",
    }
    receipt = {"completed_at": now - 60, "issued_at": now - 10}
    claims = dict(
        type="geekykey.event.migration.v1",
        project=data["project"],
        region=data["region"],
        stack=stack,
        environment=event["environment"],
        owner_id=event["owner_id"],
        repository_id=event["repository_id"],
        workflow=".github/workflows/release.yml",
        ref="refs/heads/main",
        trigger="workflow_dispatch",
        phase="migrate",
        conclusion="success",
        commit=pins["commit"],
        digest=pins["digest"],
        app_version=pins["app_version"],
        migration_version=pins["migration_version"],
        **approval,
        **receipt,
    )
    claims.update(overrides)
    payload = json.dumps(
        {k: str(v) for k, v in claims.items()}, sort_keys=True, separators=(",", ":")
    )
    key = Ed25519PrivateKey.generate()
    receipt["signature"] = key.sign(payload.encode()).hex()
    return {
        "migrationPublicKey": key.public_key().public_bytes_raw().hex(),
        "migrationApproval": approval,
        "migrationReceipt": receipt,
    }


class EvidenceTests(unittest.TestCase):
    def setUp(self):
        self.data = json.loads(Path("catalog.example.json").read_text())
        self.catalog = Catalog.model_validate(self.data)
        self.event = self.catalog.select("ev-alpha-prod")
        self.enterContext(patch("time.time", return_value=2000000000))

    def check(self, config):
        verify(
            self.catalog,
            self.event,
            config["migrationPublicKey"],
            Approval.model_validate(config["migrationApproval"]),
            Receipt.model_validate(config["migrationReceipt"]),
        )

    def test_wrong_signed_claims(self):
        for field, value in {
            "type": "other",
            "project": "other-project",
            "region": "us-east1",
            "stack": "ev-beta-prod",
            "environment": "staging",
            "owner_id": 999,
            "repository_id": 102,
            "workflow": "ci.yml",
            "ref": "refs/heads/dev",
            "trigger": "push",
            "phase": "publish",
            "conclusion": "failure",
            "commit": "c" * 40,
            "digest": "sha256:" + "f" * 64,
            "app_version": 3,
            "migration_version": 2,
            "nonce": "b" * 64,
            "purpose": "rollback",
            "run_id": 124,
            "run_attempt": 1,
            "issued_at": 1999999980,
            "completed_at": 1999999900,
        }.items():
            with (
                self.subTest(field=field),
                self.assertRaisesRegex(ValueError, "does not match"),
            ):
                self.check(signed_config(self.data, self.event.stack, **{field: value}))

    def test_time_and_reauthorization(self):
        now = int(time.time())
        for completed, issued, purpose, valid in [
            (now - 1800, now, "release", False),
            (now, now + 1, "release", False),
            (now, now - 1, "release", False),
            (1, now - 1800, "rollback", False),
            (1, now, "rollback", True),
            (1, now, "maintain", True),
        ]:
            with self.subTest(completed=completed, issued=issued, purpose=purpose):
                config = signed_config(
                    self.data,
                    self.event.stack,
                    completed_at=completed,
                    issued_at=issued,
                    purpose=purpose,
                )
                config["migrationApproval"]["purpose"] = purpose
                config["migrationReceipt"].update(
                    completed_at=completed, issued_at=issued
                )
                if valid:
                    self.check(config)
                else:
                    with self.assertRaises(ValueError):
                        self.check(config)

    def test_untrusted_key_and_invalid_receipts(self):
        config = signed_config(self.data, self.event.stack)
        wrong = signed_config(self.data, self.event.stack)
        with self.assertRaises(ValueError):
            self.check({**config, "migrationPublicKey": wrong["migrationPublicKey"]})
        for receipt in [
            None,
            True,
            {"success": True},
            {**config["migrationReceipt"], "signature": "00" * 64},
        ]:
            with self.assertRaises(ValueError):
                self.check({**config, "migrationReceipt": receipt})
