import { enabled } from "@/lib/event-modules";
import { useMe } from "@/lib/session";
import { createFileRoute, Navigate } from "@tanstack/react-router";

import { GroupsScreen } from "@/features/groups/groups-screen";

export const Route = createFileRoute("/admin/groups")({
  component: function EventRoute() {
    const { me } = useMe();
    if (!enabled(me, "groups")) return <Navigate to="/admin/stations" replace />;
    return <GroupsScreen modules={me.modules} />;
  },
});
