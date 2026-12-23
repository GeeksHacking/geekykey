import { enabled } from "@/lib/event-modules";
import { useMe } from "@/lib/session";
import { createFileRoute, Navigate } from "@tanstack/react-router";

import { ConnectionsScreen } from "@/features/passport/connections-screen";

export const Route = createFileRoute("/_app/connections")({
  component: function EventRoute() {
    const { me } = useMe();
    if (!enabled(me, "networking")) return <Navigate to="/" replace />;
    return <ConnectionsScreen />;
  },
});
