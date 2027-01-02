# GeekyKey

## Agent skills

### Issue tracker

Tickets live in Linear (workspace `geekykey`, through the Linear MCP). Specs and wayfinder maps live as markdown under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Event template

Before extracting the event template, backporting event fixes or planning sponsor rewards, read [the split notes](docs/agents/event-template.md).

### Triage labels

Five state labels, each named after its role, plus two category labels (`Bug` and `Improvement`). A ticket labelled `ready-for-human` is not implemented without asking first. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `CONTEXT.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

Personal guidance lives outside this file, in `~/.config/opencode/AGENTS.md` and in the
gitignored `.agents/personal/`. It belongs there because this file is shared with the whole team
and reaches GitHub, and one person's working notes are not a team rule. Skills that are useful to
everyone belong in the tracked `.agents/skills/`.

### Multi-event and split guidance

Before changing event isolation, login/ownership boundaries, shared packages, standalone exports, Pulumi stacks, or onboarding docs, read [docs/architecture.md](docs/architecture.md) for current vs planned state (and BAC-225 publication scope).

- **Event modules or event-local token kinds:** read [apps/event-service/EVENT-MODULES.md](apps/event-service/EVENT-MODULES.md) and [ADR 0011](docs/adr/0011-event-token-kinds.md).
- **Portal sign-in or OIDC fixtures:** read [docs/portal-sign-in.md](docs/portal-sign-in.md) and [ADR 0010](docs/adr/0010-geekykey-signs-portal-users-in-to-events.md).
- **Portal ownership (BAC-219):** read [apps/geekykey-service/README.md](apps/geekykey-service/README.md#portal-ownership-bac-219). Portal organiser roles remain an open draft in PR #387 (BAC-217).
- **Shared package pins or wire compatibility:** initialise `packages/` with `git submodule update --init --recursive` before installation. Read [packages/README.md](packages/README.md). Change source in `GeeksHacking/geekykey-shared`. Pin a reviewed, reachable commit here and in each event separately. Run `pnpm test:packages` and the split trials.
- **Standalone starter export, blank-event checks, or cross-revision CI:** read [.scratch/repo-split/trial/README.md](.scratch/repo-split/trial/README.md), [.scratch/repo-split/deploy/README.md](.scratch/repo-split/deploy/README.md), and [.scratch/repo-split/trial/integration.md](.scratch/repo-split/trial/integration.md).
- **Pulumi stack isolation and ownership boundaries:** read [infra/event/README.md](infra/event/README.md), [.scratch/repo-split/boundaries.md](.scratch/repo-split/boundaries.md), and [.scratch/repo-split/inventory.md](.scratch/repo-split/inventory.md).
- **Prototype template backport workflow:** open PR #391 (`docs/bac-220-template-notes`) holds the unmerged `docs/agents/event-template.md` and `.scratch/repo-split/backport-template.yml`. Read it with `git show docs/bac-220-template-notes:docs/agents/event-template.md` rather than duplicating those files.

### Source of truth

In order: the API agreement, then the spec, then `CONTEXT.md` and the ADRs, with Linear and our own notes below all of them. Code and tests rank last.

- The API agreement: [apps/API-AGREEMENT.md](apps/API-AGREEMENT.md). **Highest.** On `main`, version `0.15 (draft)` includes the modular-events and event-local `token_kinds` draft amendment. Section 1 says of itself: *"The screens and the stations build against the shapes here, not against either service's source. If a service differs from this file, the file wins and the service is fixed. This file also wins over every other document, including the migration spec."* Field names, status codes, error codes and the screen wording in section 13 all live here.
- The spec: [.scratch/db-hosting/spec.md](.scratch/db-hosting/spec.md). Decides what gets built and what is removed. It makes no claim of precedence over the agreement, and defers to it for shapes: *"Field names and status codes live in apps/API-AGREEMENT.md."* Section 11 marks what's provisional, section 12 what's still to confirm. Adam reviews it before any code changes.
- `CONTEXT.md` and `docs/adr/`: vocabulary and architecture decisions. ADR 0004 narrowed ADR 0002 for the showcase's Firebase login; ADR 0010 supersedes ADR 0002 for GeeksHacking-run events using Portal sign-in; ADR 0011 supersedes ADR 0006 for modular events.
- The showcase and testing plan: [the Linear document](https://linear.app/geekykey/document/showcase-and-testing-plan-53253683443c). Read it before work on the booth demo, the test sessions, the poster or the report, and update it there, since it's the one copy. It ranks with Linear, and it lives there because this repo is public.

Where a lower source contradicts a higher one, the higher one wins, and the difference is raised as an issue rather than settled in the code.

A ticket may build draft shapes ahead of the agreement's next version. The draft is on its open PR's branch, so read it with `git show origin/<branch>:apps/API-AGREEMENT.md`; `main` still has the version before it. The PR then lists the additions that version still needs, so a reviewer checks the list rather than raising the difference again. Give a reviewer the same draft, or it reports the draft's fields as violations.

These documents change often, so re-read them at the start of a task and before any claim about the contract, and check for new commits on them rather than working from what was true earlier in the session.

### Writing style

Before finishing a PR description, a report, user-facing text, an updates-site entry, a doc, or a Linear ticket or comment meant for people, read [.agents/skills/unslop/SKILL.md](.agents/skills/unslop/SKILL.md) and apply it. Tickets and comments written for an agent don't need it. Screen wording set in section 13 of the API agreement is used exactly as written. The skill also lists the dash replacements and the check for dashes in a file.

### PR titles

A PR title has the same shape as a commit subject, because a squash merge makes the title the commit on `main`:

```
type(scope): what is true after the change (TICKET)
```

- `type` is lowercase: `feat`, `fix`, `refactor`, `docs`, `test`, `build`, `chore` or `revert`.
- `scope` names the area: `event-web`, `geekykey-web`, `updates`, `backend`, `infra`, `firmware`, `spec`, `agents` or `report`. Several areas are joined with commas (`event-web,geekykey-web`).
- The summary starts lowercase and states the result, for example `a failed status call shows "Status unknown"`.
- The Linear ticket goes in brackets at the end. A `chore` with no ticket leaves it out. Any other type without a ticket gets one filed in Linear before the PR opens.
- The whole title fits in about 72 characters, so GitHub's PR list shows it in full.

Example: `feat(backend): tap owners come from the claims stand-in (BAC-31)`

### Escalation

Any conflict or problem between the sources above, and anything important or likely to affect the project, becomes an issue for Adam. That covers other lanes too: something for the backend or the infrastructure is raised there rather than fixed from the frontend.

### Lanes

This section binds agents working for Ethan's frontend team. It doesn't bind agents working for Adam, who owns the backend and the infrastructure (Adam, 12 Oct 2026).

The frontend is ours: `apps/event-web`, `apps/geekykey-web`, `apps/updates`, and this file.

`apps/event-service`, `apps/geekykey-service`, `infra/`, `firmware/` and `compose.yaml` are **not ours and are not to be edited.** Not to fix a bug, not to tidy a type, not to add a test. A problem there is raised as a Linear issue for Adam, with the evidence, and left there. Read them freely to answer questions about the contract; changing them needs Ethan's explicit permission for that specific change.
