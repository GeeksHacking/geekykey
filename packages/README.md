# Shared packages

Code that both services use, so the two sides can't disagree. Each package is TypeScript source
with no build step: the services bundle it. Each has the same four checks, which CI's Event Service
job runs: `lint`, `format:check`, `typecheck` and `test`, for example
`mise exec -- pnpm --filter @geekykey/handoff test`.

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
