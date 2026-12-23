# Shared packages

Both services use `workspace:*` and bundle the TypeScript source directly. Local development
and the Event Docker build need no package build step.

## Test the archives

Run `mise exec -- pnpm test:packages` at the repo root. The Event Service CI job runs this
after lint, formatting, type checks and unit tests. It installs both tarballs in a temporary
directory outside the workspace, checks the declarations, runs a Node consumer and compares
the installed JSON schemas with the checked-in files.

To keep the archives for a separate checkout, run these commands at the repo root.

```bash
archives=$(mktemp -d)
mise exec -- pnpm --filter @geekykey/handoff --filter @geekykey/login-link pack --pack-destination "$archives"
```

Use the repo's pinned pnpm. Its `prepack` step builds ESM JavaScript and declarations in
each package's `dist/`. pnpm applies `publishConfig.exports` to the packed manifest so Node
loads JavaScript. Node 24 can also load the same handoff module through `require()` when Drizzle Kit reads the Event schema. Import each package by name. Schema files also have public paths such as
`@geekykey/handoff/json-schema/taps-request.schema.json`.

In a disposable consumer checkout, run `pnpm add "$archives"/*.tgz` in the service directory.
Keep Event Web alongside Event Service and include the staging and production settings
that its tests read. The existing Dockerfile still builds from the GeekyKey workspace.

## Versions and rollback

Keep both packages private here. Registry choice, release ownership and publication are
pending. Each package has its own semantic version in its manifest. Bump only the changed
package. A compatible fix gets a patch, an additive feature a minor, and a breaking change
a major. The protocol version is independent.

Once releases are available, pin exact versions in each Event repository and commit its
lockfile. Test each upgrade in a dependency PR with a frozen install, type checks, the build
and service tests. Check compatibility with the previous service version. Update the Event
template separately so each event can choose when to upgrade.

For a breaking wire change, deploy readers that accept both formats first. Switch writers
one event at a time. Keep the previous image and lockfile for each event. To roll back,
restore writers first, including their old images, dependency pins and lockfiles. Keep
dual-format readers until every writer has reverted and outstanding messages have cleared.

## handoff

Zod schemas for what the GeekyKey Service sends an Event Service and what it answers: taps,
heartbeats, meetings and the registered stations ([the API agreement](../apps/API-AGREEMENT.md),
section 11).

`json-schema/` holds the same shapes as JSON Schema, for teams writing an Event Service in
another language. After changing a schema, regenerate it and commit what it writes:

```bash
mise exec -- pnpm --filter @geekykey/handoff json-schema
```

A test fails while the two differ.

The two services deploy separately, so a change here must work with the other service's previous
version.

## login-link

Signs and checks GeekyKey login links for a registered event and browser transaction
(API agreement 11.9). It also checks the local screen paths used in browser sign-in.
