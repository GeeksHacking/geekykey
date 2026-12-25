import hashlib
import json
import subprocess
import unittest
from datetime import UTC, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from catalog import Catalog
from evidence import Approval, Receipt, Trust, statement, verify

REPO = "external/alpha"
URI = "https://github.com/" + REPO
WORKFLOW = ".github/workflows/release.yml"
SIGNER = URI + "/" + WORKFLOW + "@refs/heads/main"
SHA = "b" * 40
DIGEST = "c5cfbca6e56bd616f1d3e5a0bcdf5b1ab7b0bc40b60dd01ace3bde8b4ed56099"
PREDICATE = "https://github.com/GeeksHacking/event-template/attestations/migration/v1"


class EvidenceTests(unittest.TestCase):
    def setUp(self):
        self.catalog = Catalog.model_validate_json(
            Path("catalog.example.json").read_bytes()
        )
        self.event = self.catalog.select("ev-alpha-prod")
        self.directory = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(
            patch("evidence.operator_directory", return_value=self.directory)
        )
        self.clock = self.enterContext(patch("time.time", return_value=2000000000))
        self.path = self.directory / "migration-receipt.json"
        self.path.write_bytes(Path("fixtures/migration-v1.json").read_bytes())
        self.approval = Approval(
            nonce="a" * 64, run_id=123, run_attempt=1, purpose="release"
        )
        (self.directory / "approval.json").write_text(self.approval.model_dump_json())
        self.cert = {
            "issuer": "https://token.actions.githubusercontent.com",
            "subjectAlternativeName": SIGNER,
            "buildSignerURI": SIGNER,
            "buildSignerDigest": SHA,
            "runnerEnvironment": "github-hosted",
            "sourceRepositoryURI": URI,
            "sourceRepositoryDigest": SHA,
            "sourceRepositoryRef": "refs/heads/main",
            "sourceRepositoryIdentifier": "101",
            "sourceRepositoryOwnerIdentifier": "100",
            "sourceRepositoryVisibilityAtSigning": "public",
            "buildTrigger": "workflow_dispatch",
            "runInvocationURI": URI + "/actions/runs/123/attempts/1",
        }
        self.claim = {
            "_type": "https://in-toto.io/Statement/v1",
            "subject": [{"name": self.path.name, "digest": {"sha256": DIGEST}}],
            "predicateType": PREDICATE,
            "predicate": {"version": 1},
        }
        self.results = [
            {
                "verificationResult": {
                    "signature": {"certificate": self.cert},
                    "statement": self.claim,
                }
            }
        ]
        self.branch = {"protected": True, "commit": {"sha": SHA}}
        self.run_info = {
            "id": 123,
            "run_attempt": 1,
            "path": WORKFLOW,
            "event": "workflow_dispatch",
            "head_branch": "main",
            "head_sha": SHA,
            "status": "completed",
            "conclusion": "success",
            "head_repository": {"id": 101},
            "repository": {
                "id": 101,
                "owner": {"id": 100},
                "full_name": REPO,
                "private": False,
                "fork": False,
            },
        }
        self.reviews = [
            {
                "state": "approved",
                "user": {"login": "alpha-reviewer"},
                "environments": [{"name": name}],
            }
            for name in ["production", "production-evidence"]
        ]
        self.step = {
            "name": "Push image, migrate or verify Cloud Run",
            "conclusion": "success",
        }
        self.jobs = {
            "jobs": [
                {
                    "name": "release",
                    "conclusion": "success",
                    "steps": [self.step],
                    "completed_at": datetime.fromtimestamp(1999999940, UTC).isoformat(),
                },
                {"name": "attest", "conclusion": "success"},
            ]
        }
        self.command = self.enterContext(
            patch("subprocess.run", side_effect=self.github)
        )

    def github(self, args, **kwargs):
        self.assertTrue(kwargs["check"] and kwargs["capture_output"])
        if args[1] == "attestation":
            self.assertEqual(args[2:4], ["verify", str(self.path)])
            self.assertIn("--deny-self-hosted-runners", args)
            for flag, value in {
                "--repo": REPO,
                "--hostname": "github.com",
                "--source-ref": "refs/heads/main",
                "--source-digest": SHA,
                "--signer-digest": SHA,
                "--cert-identity": SIGNER,
                "--predicate-type": PREDICATE,
                "--format": "json",
            }.items():
                self.assertEqual(args[args.index(flag) + 1], value)
            response = self.results
        else:
            response = {
                f"repos/{REPO}/actions/runs/123/approvals": self.reviews,
                f"repos/{REPO}/branches/main": self.branch,
                f"repos/{REPO}/actions/runs/123": self.run_info,
                f"repos/{REPO}/actions/runs/123/attempts/1/jobs": self.jobs,
            }[args[-1]]
        return subprocess.CompletedProcess(
            args, 0, stdout=json.dumps(response).encode()
        )

    def check(self, preview=True):
        verify(self.catalog, self.event, Trust(repository=REPO), preview=preview)

    def test_shared_fixture_and_single_update(self):
        payload = statement(
            self.catalog,
            self.event,
            self.approval,
            Receipt(completed_at=1999999940, issued_at=1999999990),
        )
        self.assertEqual(payload, self.path.read_bytes())
        self.assertEqual(hashlib.sha256(payload).hexdigest(), DIGEST)
        self.check()
        self.check(preview=False)
        with self.assertRaisesRegex(ValueError, "consumed"):
            self.check(preview=False)

    def test_withdrawn_approval_blocks_reservation(self):
        def withdraw(args, **kwargs):
            if args[-1].endswith("/runs/123"):
                (self.directory / "approval.json").unlink()
            return self.github(args, **kwargs)

        self.command.side_effect = withdraw
        with self.assertRaises(ValueError):
            self.check(preview=False)
        self.assertFalse((self.directory / "used-123").exists())

    def test_approval_is_independent(self):
        for change in [{"nonce": "c" * 64}, {"run_id": 124}]:
            (self.directory / "approval.json").write_text(
                json.dumps({**self.approval.model_dump(), **change})
            )
            with self.assertRaisesRegex(ValueError, "does not match"):
                self.check()
        self.command.assert_not_called()

    def test_every_receipt_field_and_encoding_bound_independently(self):
        original = self.path.read_bytes()
        claims = json.loads(original)
        for key in claims:
            self.path.write_bytes(
                original.replace(
                    json.dumps(key).encode() + b':"', json.dumps(key).encode() + b':"9'
                )
            )
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.check()
        for invalid in [original + b"\n", b"{}", b"bad"]:
            self.path.write_bytes(invalid)
            with self.assertRaises(ValueError):
                self.check()

    def test_verified_identity_statement_and_current_run(self):
        for obj in [
            self.cert,
            self.claim,
            self.branch,
            self.run_info,
            self.run_info["repository"],
            self.reviews[0],
            self.reviews[1]["user"],
            self.step,
            self.jobs["jobs"][1],
        ]:
            for key in obj:
                with (
                    self.subTest(key=key),
                    patch.dict(obj, {key: "wrong"}),
                    self.assertRaises(ValueError),
                ):
                    self.check()
        for predicate in [{"version": True}, {"version": 1, "extra": "data"}]:
            with (
                patch.dict(self.claim, predicate=predicate),
                self.assertRaises(ValueError),
            ):
                self.check()

    def test_cli_failure_or_unverified_output(self):
        for result in [
            [],
            {},
            self.results * 2,
            [{"attestation": self.results[0]["verificationResult"]}],
        ]:
            self.results = result
            with self.assertRaises(ValueError):
                self.check()
        self.command.side_effect = subprocess.CalledProcessError(
            1, ["gh"], stderr=b"private"
        )
        with self.assertRaisesRegex(
            ValueError, "^Invalid GitHub verification response$"
        ):
            self.check()

    def test_stale_future_or_unapproved(self):
        for now in [1999999989, 1999999940 + 1800]:
            self.clock.return_value = now
            with self.assertRaises(ValueError):
                self.check()
        for change in [
            {"purpose": "maintain"},
            {"purpose": "rollback"},
            {"run_attempt": 2},
        ]:
            with self.assertRaises(ValueError):
                Approval.model_validate({**self.approval.model_dump(), **change})
