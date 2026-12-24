"""Authenticate a stack operator's selected migration run before registration."""

import json
import time
from typing import Literal

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from pydantic import Field, PositiveInt

from catalog import Catalog, Event, Inputs


class Approval(Inputs):
    nonce: str = Field(pattern=r"^[a-f0-9]{64}$")
    run_id: PositiveInt
    run_attempt: PositiveInt
    purpose: Literal["release", "rollback", "maintain"]


class Receipt(Inputs):
    completed_at: PositiveInt
    issued_at: PositiveInt
    signature: str = Field(pattern=r"^[a-f0-9]{128}$")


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


def verify(
    config: Catalog, event: Event, public_key: str, approval: Approval, receipt: Receipt
):
    now = int(time.time())
    if not receipt.completed_at <= receipt.issued_at <= now < receipt.issued_at + 1800:
        raise ValueError("Expired or inconsistent migration evidence")
    if approval.purpose == "release" and now >= receipt.completed_at + 1800:
        raise ValueError("Stale migration run")
    key = Ed25519PublicKey.from_public_bytes(bytes.fromhex(public_key))
    try:
        key.verify(
            bytes.fromhex(receipt.signature),
            statement(config, event, approval, receipt),
        )
    except InvalidSignature as exc:
        raise ValueError(
            "Migration evidence does not match the approved release"
        ) from exc
