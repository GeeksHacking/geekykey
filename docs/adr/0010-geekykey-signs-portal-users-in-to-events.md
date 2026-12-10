# GeekyKey signs Portal users in to GeeksHacking events

GeekyKey is the Portal's only human OpenID Connect client for GeeksHacking-run events. Adam and
Julian chose this so a user can open several events with one GeekyKey sign-in and the event
starter needs no Portal client registration. This supersedes [ADR 0002](0002-each-service-logs-in-through-the-portal.md)
for those events.

An Event Service starts the browser's login and stores its local return path. GeekyKey reuses its
session or completes Portal sign-in, then issues a short-lived login link bound to that event and
browser transaction. The Event Service redeems it once and issues its own session. Login uses the
same Portal user UUID as a station tap. The Event Service owns event membership and permissions.

New event sign-ins depend on GeekyKey being available. A user with an Event session can keep using
that event while the session lasts. My tokens opens GeekyKey directly. The Firebase and reverse
login-link flows in [ADR 0004](0004-the-showcase-logs-in-through-firebase.md) and
[ADR 0007](0007-an-event-service-logs-a-user-in-on-the-geekykey-screens.md) belong to the deployed
showcase revision. Keep that revision available until the Portal client is registered and the
cutover is approved. The claims migration is tracked separately.
