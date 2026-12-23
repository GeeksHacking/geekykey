import { useAvatarLook } from "@/features/passport/avatar/use-avatar-look";
import { useStartingLook } from "@/features/passport/avatar/use-starting-look";
import { useMe } from "@/lib/session";

export function AvatarSync() {
  const { me } = useMe();
  useAvatarLook(me);
  useStartingLook(me);
  return null;
}
