import { enabled } from "@/lib/event-modules";
import { useMe } from "@/lib/session";
import { createFileRoute, Navigate } from "@tanstack/react-router";

import { ConnectionProfileScreen } from "@/features/passport/connection-profile-screen";

export const Route = createFileRoute("/_app/connections_/$id")({
  component: function ConnectionProfileRoute() {
    const { id } = Route.useParams();
    const { me } = useMe();
    if (!enabled(me, "networking")) return <Navigate to="/" replace />;
    return <ConnectionProfileScreen id={id} />;
  },
});
