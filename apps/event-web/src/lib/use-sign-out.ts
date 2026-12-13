import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";

import { describeError } from "@/api/errors";
import { useSession } from "@/lib/session";

export function useSignOut(returnTo?: string) {
  const session = useSession();
  const navigate = useNavigate();

  return async function signOut() {
    try {
      await session.signOut();
      await navigate({ to: "/login", search: { return_to: returnTo }, replace: true });
    } catch (error) {
      // The session provider has already cleared identity data. Keep the failure visible, from
      // the Toaster above the routes, without an unhandled rejection from the menu callback.
      toast.error(describeError(error));
    }
  };
}
