# GeekyKey keeps friendships across events and checks access for each visit

Adam approved the BAC-244 design for implementation on 2 January 2027.
Approval does not authorise deployment. The [API agreement](../../apps/API-AGREEMENT.md)
defines the owner contract in section 11.15. The companion draft in section
11.16 covers social access. Keep hosted access off pending review.

Two people who meet at a booth may want to stay in touch after the organiser
retires the event. Accepting an event connection lets the event apply its
own rules. It tells GeekyKey neither whether the pair want to stay friends
nor whether either wants to share a room.

## How two people become friends

GeekyKey can offer an introduction after a verified NFC meeting. Bind the
meeting to both Portal users at the time it happened. Keep NFC disabled
until a reader can prove that binding and the Worker can verify freshness.
A static card link or a lookup of today's cardholder cannot establish who met. Outside that flow,
one user can share a single-use QR code or private link. It expires after
five minutes. Keep the secret in the URL fragment until the browser
removes it and submits it in the request body. Store only its digest.
Only one person can redeem it, even if two scan it together.

The person who previews the offer sends the request. The code creator or
NFC offerer accepts it within 24 hours. Show each person the other's
chosen name before they agree. Explain that the friendship
lasts across events. Both must explicitly agree. Scanning, tapping and
crossed requests never complete a friendship on their own. Never import
event connections, contact details or meeting histories. Either person can
decline without changing the event's records or points.

Use [Portal sign-in](0010-geekykey-signs-portal-users-in-to-events.md).
Keep one friendship per pair of stable Portal subjects within the same
environment and exact issuer. Neither person needs a collection. Replacing
a key leaves friends intact. Reassigning it transfers nothing. A friendship
survives event retirement until either person removes it, blocks the other
or deletes their account.

## Who can enter Our Space

The owner hosts a visit to their saved personal layout. Rooms start as
invite only. The host can invite a friend, who chooses whether to join.
A friend can also ring the doorbell while the host is online. The host
accepts or declines each request. Ringing reveals no room contents.
Either person can end the visit and remain friends.

The host can opt in to visits from friends while away. A friend can then
explore the last saved room read-only. Multiplayer play requires both
people online. End the offline visit when the host returns or turns off offline
access. Joining the host requires a fresh invitation or an accepted
doorbell request.

Online and offline guests can wave, leave a heart or water an eligible
decoration on display once per reaction or decoration per visit. These
actions leave a note without changing the layout or inventory. Keep only
the latest 12 entries per room across both kinds. The host can clear them.
There is no free text.

## What a guest can see

Use the same guest view for the host's preview and the visit. Show the
host what friends will see before they share. Only the owner can decorate.
After each successful save, rebuild the view and show the change live to
admitted guests. A preview does not freeze a room.

GeekyKey checks ownership and release compatibility before selecting
approved guest artwork for the displayed theme, avatar and decorations.
Use a neutral substitute when valid artwork lacks guest approval. Hide
the source event of each item unless the host opts in. Explain that recognisable artwork
can still identify an event and guests can keep screenshots.

Keep the owner reads and edits in [ADR 0012](0012-account-memories.md)
private. Build the guest view on the server. Never send the inventory,
private asset URLs, account identifiers or other memories to a guest.
If GeekyKey cannot verify the layout, withhold the view. Deleting a
collection used by the layout clears it and ends affected visits.

## Who can end access

Removal and blocking immediately invalidate the friendship and its pending
requests, invitations and visits in both directions. Notify the affected
sockets at once so they close and clients clear the view. A block also
prevents new contact in either direction. Only the person who placed it
can lift it. Unblocking restores nothing. A new friendship needs mutual
consent and cannot reopen old invitations. These controls cannot undo
information already shared by an event.

The Worker checks the browser origin and authenticates the GeekyKey
session on requests, socket upgrades and reconnects. It assigns each
seat. End access when the participating session expires or the user
signs out. Recheck current authority for sensitive actions, including admission,
access to a new room view, guestbook writes and reward decisions. Check
the accounts, friendship, blocks, room policy and visit against durable
state. Deny access when a check fails or gives no answer.

If a socket misses a notification, a permission lease bounds continued
live activity to at most 30 seconds after the last successful check.
Check the deadline on use even if an alarm runs late. Stop on denial,
failed renewal or expiry. A disconnect pauses shared play and reserves
the seat for up to 30 seconds. Reconnecting requires fresh permission.
The grace period never extends a lease, session or visit, and revocation
always wins.

## Storage and recovery

Verify NFC encounters on the server within five minutes and require mutual
consent. Keep reusable game rewards in a permanent GeekyKey collection
available without event attendance. Keep operational receipts for 30 days
and reject older retries. Purge deletion records only once all affected
backups and retries expire.

This proposal would extend the exception to [ADR 0003](0003-event-service-on-cloud-run-geekykey-service-without-a-database.md)
beyond account memories. The GeekyKey Worker owns social permissions and
records in D1 alongside the layout revisions it checks. Private R2 holds
release assets. Separate Durable Objects coordinate temporary presence,
sockets and game state. They cannot grant access or issue rewards on
their own. The [station relay](0009-the-geekykey-service-carries-station-messages-in-a-durable-object.md)
and each Event Service's game rules stay unchanged.

When the server verifies a greenhouse solution, both authenticated
players must still have permission at commit. Revocation before commit
means neither earns a reward. Later revocation leaves earned awards
intact. Each account earns one flowering basil for this puzzle across
all rounds and partners, with no event points. Commit the result and
both award decisions together. Retry delivery by stable operation ID
without duplicating awards or recreating deleted data.

Expired introductions, requests and visits stop working immediately.
Purge them within 24 hours. Keep blocks until the author lifts them or
either account is deleted. Delete a guestbook when its owner deletes
their account and remove the author's marks elsewhere. Expire social
backups within 30 days. Section 11.15's collection policy stays open.

On restore, discard outstanding introductions, requests and visits. Reapply removals,
blocks, clears and deletions before reopening access. If the recovery
history is incomplete, keep access closed. The [hosting spec](../../.scratch/db-hosting/spec.md)
lists the checks for rollout.
