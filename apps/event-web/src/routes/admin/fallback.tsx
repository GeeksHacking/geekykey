import { createFileRoute } from "@tanstack/react-router";

import { useMe } from "@/lib/session";
import { FallbackScreen } from "@/features/fallback/fallback-screen";

export const Route = createFileRoute("/admin/fallback")({
  component: function FallbackRoute() {
    const { me } = useMe();
    return <FallbackScreen volunteer={me.user.role === "volunteer"} />;
  },
});
