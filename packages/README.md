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

Keep both packages private here. Confirmation of the npm scope, release owner and publication is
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

## Rehearse a release (BAC-222)

After merging [Release shared package](../.github/workflows/release-package.yml),
run it manually from `main`. Choose `dry-run`, one package and the exact stable
version in its manifest. Inspect the commit, file list, version and SHA-256 in
the run. Download the tested archive within three days. A dry run does not
contact npm to publish or test registry permissions.

Only the verify job runs repository code. It has read access and packs both
packages for the isolated consumer tests. The publish job uses a fresh runner,
no checkout, no package lifecycle scripts and only the selected archive from
that run. It requests an OIDC token after environment approval. The digest
detects a changed archive in transit. It cannot detect malicious source or a
compromised build. Review the actual archive before approving.

### Before enabling publication

1. Confirm the npm organisation with Julian. The workflow currently accepts
   only `@geekykey/handoff` and `@geekykey/login-link`. If the organisation uses a
   different scope, change package names, imports, pins, exporter, tests and
   workflow together before the first release.
2. Protect `main`. Require independent review for workflow, build script,
   dependency and package changes. Limit who can change rules or environment
   settings. Create [npm-production](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)
   with a required release reviewer, self-review disabled, administrator bypass
   disabled and deployment restricted to the main branch. Store no npm token.
3. Julian approved Apache 2.0 for these packages. In a reviewed release PR,
   include the licence and required notices in each archive, check file lists,
   set `private` explicitly to `false`, set `license` to `Apache-2.0` and set
   `repository.url` to `git+https://github.com/GeeksHacking/geekykey.git`.
   Confirm the packed manifests retain those fields. Set the repository
   directory for each package. Keep the rest of the workspace private.
4. Have an npm organisation owner establish each package. If npm requires a
   first publication before configuration, the owner can publish the reviewed
   archive interactively with 2FA. That consumes the version. Never put the
   owner's credentials in CI. Configure [trusted publishing](https://docs.npmjs.com/trusted-publishers/)
   separately for each package with owner `GeeksHacking`, repository `geekykey`,
   workflow `release-package.yml` and required environment `npm-production`.
   Restrict token publishing on npm. Test the setup on a disposable package
   before relying on it for production.
5. Set the repository variable `ENABLE_NPM_PUBLISH=true` last. A skipped
   publish job means nothing was released. For a new version choose `publish`.
   Review the new run's archive, commit and diff against the previous release,
   including workflow changes, before approving. Verify the resulting npm
   version, integrity and provenance before upgrading consumers.

If compromise is suspected, remove the npm trusted publisher immediately,
cancel pending jobs and disable the variable. The variable alone cannot
protect against a workflow edit. Audit package releases and restore the
last reviewed consumer pins while investigating.
