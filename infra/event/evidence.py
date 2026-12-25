"""Authenticate a stack operator's selected migration run before registration."""

import hashlib
import json
import subprocess
import time
from datetime import datetime
from pathlib import Path
from typing import Literal

from pydantic import Field, PositiveInt

from catalog import Catalog, Event, Inputs

SUBJECT = "migration-receipt.json"
PREDICATE = "https://github.com/GeeksHacking/event-template/attestations/migration/v1"
REF = "refs/heads/main"
WORKFLOW = ".github/workflows/release.yml"


class Trust(Inputs):
    repository: str = Field(
        pattern=r"^[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9_-][A-Za-z0-9_.-]*$"
    )


class Approval(Inputs):
    nonce: str = Field(pattern=r"^[a-f0-9]{64}$")
    run_id: PositiveInt
    run_attempt: PositiveInt = Field(le=1)
    purpose: Literal["release"]


class Receipt(Inputs):
    completed_at: PositiveInt
    issued_at: PositiveInt


def statement(config: Catalog, event: Event, approval: Approval, receipt: Receipt):
    release = event.release
    if release is None or release.commit is None:
        raise ValueError("Selected release requires a reviewed commit")
    claims = {
        "type": "geekykey.event.migration.v1",
        "project": config.project,
        "region": config.region,
        "stack": event.stack,
        "environment": event.environment,
        "owner_id": str(event.owner_id),
        "repository_id": str(event.repository_id),
        "workflow": ".github/workflows/release.yml",
        "ref": "refs/heads/main",
        "trigger": "workflow_dispatch",
        "phase": "migrate",
        "conclusion": "success",
        "commit": release.commit,
        "digest": release.digest,
        "app_version": str(release.app_version),
        "migration_version": str(release.migration_version),
        "nonce": approval.nonce,
        "purpose": approval.purpose,
        "run_id": str(approval.run_id),
        "run_attempt": str(approval.run_attempt),
        "completed_at": str(receipt.completed_at),
        "issued_at": str(receipt.issued_at),
    }
    return json.dumps(claims, sort_keys=True, separators=(",", ":")).encode("ascii")


def github(*args):
    # Diagnostics and responses may include private metadata. Never echo them.
    try:
        result = subprocess.run(
            ["gh", *args], capture_output=True, check=True, timeout=60
        )
        return json.loads(result.stdout)
    except (OSError, subprocess.SubprocessError, ValueError):
        raise ValueError("GitHub verification unavailable") from None


def check_attestation(path, payload, repo, event, approval):
    sha = event.release.commit
    uri = f"https://github.com/{repo}"
    signer = f"{uri}/{WORKFLOW}@{REF}"
    results = github(
        "attestation",
        "verify",
        str(path),
        "--hostname",
        "github.com",
        "--repo",
        repo,
        "--cert-identity",
        signer,
        "--signer-digest",
        sha,
        "--source-ref",
        REF,
        "--source-digest",
        sha,
        "--deny-self-hosted-runners",
        "--predicate-type",
        PREDICATE,
        "--format",
        "json",
    )
    if not isinstance(results, list) or len(results) != 1:
        raise ValueError("Expected one verified migration attestation")
    verified = results[0]["verificationResult"]
    certificate = verified["signature"]["certificate"]
    expected = {
        "issuer": "https://token.actions.githubusercontent.com",
        "subjectAlternativeName": signer,
        "buildSignerURI": signer,
        "buildSignerDigest": sha,
        "sourceRepositoryURI": uri,
        "sourceRepositoryVisibilityAtSigning": "public",
        "sourceRepositoryIdentifier": str(event.repository_id),
        "sourceRepositoryOwnerIdentifier": str(event.owner_id),
        "sourceRepositoryRef": REF,
        "sourceRepositoryDigest": sha,
        "runnerEnvironment": "github-hosted",
        "buildTrigger": "workflow_dispatch",
        "runInvocationURI": (
            f"{uri}/actions/runs/{approval.run_id}/attempts/{approval.run_attempt}"
        ),
    }
    if any(certificate[key] != value for key, value in expected.items()):
        raise ValueError("Unexpected migration workflow identity")
    claim = verified["statement"]
    digest = hashlib.sha256(payload).hexdigest()
    if (
        claim["_type"] != "https://in-toto.io/Statement/v1"
        or claim["subject"] != [{"name": SUBJECT, "digest": {"sha256": digest}}]
        or claim["predicateType"] != PREDICATE
        or claim["predicate"] != {"version": 1}
        or type(claim["predicate"]["version"]) is not int
    ):
        raise ValueError("Unexpected migration subject or predicate")


def check_current_run(repo, event, approval, receipt):
    api = ("api", "--hostname", "github.com")
    reviews = github(*api, f"repos/{repo}/actions/runs/{approval.run_id}/approvals")
    approved = {
        environment["name"]
        for review in reviews
        if review["state"] == "approved" and review["user"]["login"] == event.approver
        for environment in review["environments"]
    }
    if approved != {event.environment, f"{event.environment}-evidence"}:
        raise ValueError("Missing required environment approval")
    jobs = github(
        *api,
        f"repos/{repo}/actions/runs/{approval.run_id}/attempts/{approval.run_attempt}/jobs",
    )
    (release,) = [job for job in jobs["jobs"] if job["name"] == "release"]
    (attest,) = [job for job in jobs["jobs"] if job["name"] == "attest"]
    (migration,) = [
        step
        for step in release["steps"]
        if step["name"] == "Push image, migrate or verify Cloud Run"
    ]
    if (
        any(job["conclusion"] != "success" for job in (release, attest, migration))
        or int(datetime.fromisoformat(release["completed_at"]).timestamp())
        != receipt.completed_at
    ):
        raise ValueError("Missing successful migration job")
    branch = github(*api, f"repos/{repo}/branches/main")
    run = github(*api, f"repos/{repo}/actions/runs/{approval.run_id}")
    if (
        branch["protected"] is not True
        or branch["commit"]["sha"] != event.release.commit
        or run["id"] != approval.run_id
        or run["run_attempt"] != approval.run_attempt
        or run["path"] != WORKFLOW
        or run["event"] != "workflow_dispatch"
        or run["head_branch"] != "main"
        or run["head_sha"] != event.release.commit
        or run["status"] != "completed"
        or run["conclusion"] != "success"
        or run["head_repository"]["id"] != event.repository_id
        or run["repository"]["id"] != event.repository_id
        or run["repository"]["owner"]["id"] != event.owner_id
        or run["repository"]["full_name"] != repo
        or run["repository"]["fork"] is not False
        or run["repository"]["private"] is not False
    ):
        raise ValueError("Unapproved or superseded migration run")


def operator_directory(stack):
    return Path.home() / ".local/state/geekykey" / stack


def verify(config: Catalog, event: Event, trust: Trust, *, preview: bool):
    if event.release is None or event.release.commit is None:
        raise ValueError("Selected release requires a reviewed commit")
    if trust.repository.lower() == "geekshacking/event-template":
        raise ValueError("The template cannot release an event")
    directory = operator_directory(event.stack)
    try:
        record = directory / "approval.json"
        active = record.read_bytes()
        approval = Approval.model_validate_json(active)
        path = directory / SUBJECT
        payload = path.read_bytes()
        claims = json.loads(payload)
        receipt = Receipt(
            completed_at=int(claims["completed_at"]), issued_at=int(claims["issued_at"])
        )
    except (OSError, ValueError, KeyError, TypeError, OverflowError):
        raise ValueError("Missing or invalid private migration evidence") from None
    if payload != statement(config, event, approval, receipt):
        raise ValueError("Receipt does not match the approved release")
    used = directory / f"used-{approval.run_id}"
    challenge = directory / (
        "nonce-" + hashlib.sha256(approval.nonce.encode()).hexdigest()
    )
    if used.exists() or challenge.exists():
        raise ValueError("Migration run already consumed")
    try:
        check_attestation(path, payload, trust.repository, event, approval)
        check_current_run(trust.repository, event, approval, receipt)
        if record.read_bytes() != active:
            raise ValueError("Approval changed during verification")
    except (KeyError, TypeError, IndexError, ValueError, OSError, OverflowError):
        raise ValueError("Invalid GitHub verification response") from None
    now = int(time.time())
    if not now - 1800 < receipt.completed_at <= receipt.issued_at <= now:
        raise ValueError("Expired or inconsistent migration evidence")
    # Reserve before registration, even if the subsequent provider update fails.
    if not preview:
        try:
            used.touch(mode=0o600, exist_ok=False)
            challenge.touch(mode=0o600, exist_ok=False)
        except OSError:
            raise ValueError("Cannot reserve migration run") from None
