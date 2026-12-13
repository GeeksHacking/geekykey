# GeekyKey Web

`apps/geekykey-web` is the GeekyKey screens app. It is deployed separately from the Event app at `https://key.geekshacking.com` and runs at `http://localhost:5174` during development.

## Sources of truth

- Before writing or reviewing code, read the shared [frontend conventions](../event-web/CODING_STANDARDS.md).
- API contract: `apps/API-AGREEMENT.md`
- This app's planned screens: section 13 of the API agreement

Read those files before adding screens. They are references, not documents to copy into this file.
[README.md](README.md) is the short guide for people new to this app; this file wins where the two
differ.

## App rules

- Screens obtain data only through `src/api/`.
- API types follow the agreement; the mock is the default test and demo data source.
- Do not introduce a shared component package between the two web apps.
- Copy a shadcn component from `apps/event-web/src/components/ui/` only when a GeekyKey screen needs it.
- Toasts render from the `Toaster` in `routes/__root.tsx`, above the route tree, so a message
  survives the redirect to `/login`.
- Forms use react-hook-form and zod through the shadcn `Form`, in `src/components/ui/form.tsx` and
  `src/components/ui/input.tsx`. Import `zod/mini`, as the Event screens do; lint refuses `zod`
  (see [dependency conventions](../event-web/CODING_STANDARDS.md#dependencies-and-generated-assets)).
- `src/components/ui/form.tsx`, `src/components/ui/input.tsx` and `src/lib/form-errors.ts` are
  copies of the Event screens' files, with the same tests. Change them together.
- `src/test/location.ts` is a copy of the Event screens' file. Change them together.
- `src/features/auth/session-loading-shell.tsx` copies `SessionFrame`'s skip link, header and
  main, and `TokenHeader`'s two rows, so the frame does not jump when the page replaces it.
  Change them together (FRO-163).
- `src/components/layout/page-title.tsx` and `section-title.tsx` draw the same yellow underline
  and marker as the Event screens' `page-header.tsx` and `section-heading.tsx` (FRO-159). Change
  their classes together.
- `src/components/ui/native-select.tsx` is this app's own, with no Event screens' copy: the
  browser's `<select>` drawn like `input.tsx`, with room for its arrow (FRO-145). Token kinds'
  ownership filter is native radios drawn as one segmented control, rather than a copy of the
  Event screens' Radix `radio-group.tsx`, whose round dots don't read as a filter.
- `src/components/ui/textarea.tsx` is the Event screens' copy, with `input.tsx`'s background and
  no shadow, so the two fields match.
- `src/styles/globals.css` is identical to the Event screens'. Change both together (see `apps/event-web/docs/tailwind-4.md`).
- Sign-in and deployment changes use [Portal sign-in setup](../../docs/portal-sign-in.md).
- The Vite dev server proxies `/api` and `/auth` to the GeekyKey Service on port 8000.

## Current scope

The app is a routed shell with `/login`, a pathless signed-in layout, My tokens as the home
page, listing the user's tokens with Release (FRO-27), the data layer in `src/api/`, and sign-in and sign-out
(FRO-19), and claiming a token from the token page (FRO-22). My tokens also claims a token by
typing its UID, for the tokens a phone cannot read (FRO-30). The page lists the tokens, then
the event buttons, then the form behind "Claim a token manually", closed on load
(`src/features/home/manual-claim.tsx`, FRO-155). Each token's row has "Show QR code", which
draws the token's address for a phone that can't read the token (`src/features/home/token-qr.tsx`,
FRO-166). `qrcode.react` draws it and loads only when a code is shown. The form is in
`src/features/home/claim-by-code-form.tsx`, and the claim it makes goes through the hook in
`src/lib/use-claim-token.ts`, which the token page uses too.
Sign-in starts at `/auth/login`. My tokens and the place menu open the event's
`/auth/login` on its registered screen origin. Owned-token buttons and the meeting's
`no_group` button submit a form to GeekyKey first. The service then opens the same
Event sign-in route (API agreement sections 7.4 and 8.6).

Token pages have a My tokens back link. Users allowed to view Token kinds also get persistent
My tokens and Token kinds page links, with the current page marked.
A token someone else holds sends half a connection by itself once the lookup answers
`someone_else`, except for a GeekyKey admin, or when the browser says the page load is a reload
or a move back or forward, which isn't a tap (BAC-149). The page words the Event Service's answer
with section 13's sentences (agreement 8.8, FRO-110). With `waiting`, `connected`,
`already_connected`, `answers_needed` or `no_group`, the event's button opens the dashboard through
event sign-in. The other person can accept a request and see the reveal (BAC-149),
where setup is finished, or, on `no_group`, where the participant joins a group and a latecomer is
placed (FRO-146). The mock answers it for now: BAC-120 builds 8.8 in the service. The hook is
`src/features/token/use-meeting.ts`, and the sentences are in
`src/features/token/meeting-notice.tsx`.
When the answer gives the owner's name, the page names them and asks whoever is carrying the token
to swap it back, so people notice swapped tokens (BAC-143, agreement 0.14). When it
gives the owner's bio, the page shows it under the name (BAC-151, agreement 0.14). The mock
gives no name unless a test calls `setMeetingOwnerName`, and no bio unless a test calls `setMeetingOwnerBio`.
The one GeekyKey admin screen is Token kinds, at `/admin/token-kinds` (BAC-139), in
`src/features/token-kinds/`. A GeekyKey admin pastes the token writer's log there, and the browser
reads it by `db:token-kinds`' rules (`read-writer-log.ts`) before anything is written. An organizer
on `TOKEN_KIND_VIEWERS`, in the service's settings, sees the totals and no paste box. The header
links to it for whoever `/me` says can see it. Its calls are ahead of the agreement's next
version, so BAC-139's pull request lists them. A GeekyKey admin also releases a claimed token
from the list there (agreement 8.3, FRO-145), and finds tokens by ownership and sorts them by
UID or kind. The filtering and sorting are in `kind-token-view.ts`, and the release in
`release-kind-token-dialog.tsx`. FRO-21, an admin console, stays canceled.

`src/api/create-client.ts` decides which client the app runs on. A live build sends every
method to the GeekyKey Service: the session, the token lookup, claiming and releasing
(agreement 8.2, 8.3 and 8.5). A mock build answers every method
from `src/api/mock`, and the token page says so in section 13's "Demo data" notice
(`src/components/layout/data-source-notice.tsx`). A live build shows no notice.

`pnpm dev` runs the app on the mock. `pnpm dev:live` sends every call to the service, and
`mise run dev` starts it that way with the rest of the stack. To release someone else's
token locally, sign in as `dev-organizer-1`, whom the service's `dev.env` lists in
`GEEKYKEY_ADMINS`.
