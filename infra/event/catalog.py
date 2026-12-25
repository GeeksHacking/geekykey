"""Reviewed operator inputs. Physical names follow the stack, never a free-form override."""

from pathlib import Path
from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    PositiveInt,
    StringConstraints,
    model_validator,
)

Origin = Annotated[
    str,
    StringConstraints(
        max_length=261,
        pattern=r"^https://([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$",
    ),
]
Contact = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
User = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]+$")]


class Inputs(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", hide_input_in_errors=True)


class Release(Inputs):
    commit: str | None = Field(default=None, pattern=r"^[a-f0-9]{40}$")
    digest: str = Field(pattern=r"^sha256:[a-f0-9]{64}$")
    app_version: PositiveInt
    migration_version: PositiveInt
    warm: bool = False


class Event(Inputs):
    id: str = Field(pattern=r"^[a-z][a-z0-9_]{0,11}$")
    name: Contact
    environment: Literal["staging", "production"]
    repository_id: PositiveInt
    owner_id: PositiveInt
    approver: Contact
    credential_contact: Contact
    api: Origin
    web: Origin
    geekykey_service: Origin
    geekykey_public: Origin
    organizers: list[User] = []
    map_screens: list[User] = []
    portal_sign_in: bool = False
    token_kinds: Literal["off", "event"] = "off"
    release: Release | None = None

    @property
    def stack(self):
        suffix = "prod" if self.environment == "production" else "stg"
        return f"ev-{self.id.replace('_', '-')}-{suffix}"

    @property
    def database(self):
        return self.stack.replace("-", "_")


class Catalog(Inputs):
    project: str = Field(pattern=r"^[a-z][a-z0-9-]{4,28}[a-z0-9]$")
    region: str = Field(pattern=r"^[a-z]+-[a-z]+[0-9]+$")
    provider: str = Field(
        pattern=(
            r"^projects/[1-9][0-9]*/locations/global/workloadIdentityPools/"
            r"event-releases/providers/github$"
        )
    )
    events: list[Event]

    @model_validator(mode="after")
    def check_ownership(self):
        origins = {
            "https://event.geekshacking.com",
            "https://event-api.geekshacking.com",
            "https://event-service-staging-468223998400.asia-southeast1.run.app",
            "https://key.geekshacking.com",
            "https://key-api.geekshacking.com",
            "https://hackomania-api.geekshacking.com",
            "https://portal-api.geekshacking.com",
            "https://portal.geekshacking.com",
        }
        for event in self.events:
            origins.update([event.geekykey_service, event.geekykey_public])
        stacks = set()
        repositories = {}
        for event in self.events:
            if event.id == "showcase" or event.stack in stacks:
                raise ValueError(f"Reserved or duplicate stack {event.stack}")
            stacks.add(event.stack)
            owner = (event.owner_id, event.id)
            if repositories.setdefault(event.repository_id, owner) != owner:
                raise ValueError("Repository belongs to another owner or event")
            if set(event.organizers).intersection(event.map_screens):
                raise ValueError("Map screens cannot be organizers")
            for origin in (event.api, event.web):
                if origin in origins:
                    raise ValueError(f"Reserved or duplicate origin {origin}")
                origins.add(origin)
        return self

    def select(self, stack: str):
        for event in self.events:
            if event.stack == stack:
                return event
        raise ValueError(f"No new event for stack {stack}")


class Retirement(Inputs):
    stack: str
    traffic_drained: Literal[True]
    backup_retained: Literal[True]
    registration_removed: Literal[True]
    worker_key_revoked: Literal[True]
    claims_detached: Literal[True]
    kinds_detached: Literal[True]
    survivors_verified: Literal[True]


def read_catalog():
    return Path("catalog.json").read_text()
