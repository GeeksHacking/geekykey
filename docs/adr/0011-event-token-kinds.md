# Each event decides whether its tokens have kinds

This supersedes ADR 0006 for modular events. A participant can reuse a physical
token at two events. Only the event knows what category, if any, it assigns.

GeekyKey verifies ownership. For an event with a catalogue, it sends a stable
reference derived from the event ID, event key and normalized UID. The same token
has a different reference elsewhere. The Event Service receives no raw UID.
An event with kinds off needs neither a reference nor a writer upload.

The Event Service keeps its catalogue in deployment configuration. An organiser
can enable it under Stations. The first mapped kind stays in the event database
until participant reset. Do not reuse an old event database for a new event.
Disabling the module hides saved kinds and preserves them for later use.

Keep the old writer and shared list available for existing showcase installations.
Retire them once all legacy consumers have moved. See the
[event setup guide](../../apps/event-service/EVENT-MODULES.md).
