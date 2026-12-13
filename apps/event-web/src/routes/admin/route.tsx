import { createFileRoute, Outlet, useLocation } from "@tanstack/react-router";

import { AdminFrame } from "@/features/auth/admin-frame";
import { RequireRole } from "@/features/auth/require-role";
import { RequireSession } from "@/features/auth/require-session";

/** Organiser console layout. A participant session renders the 403 view here, in place. */
export const Route = createFileRoute("/admin")({
  component: AdminLayout,
});

function AdminLayout() {
  const fallback = useLocation({ select: (location) => location.pathname === "/admin/fallback" });
  return (
    <RequireSession>
      <RequireRole role="organizer" allowVolunteer={fallback}>
        <AdminFrame>
          <Outlet />
        </AdminFrame>
      </RequireRole>
    </RequireSession>
  );
}
