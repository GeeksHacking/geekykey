import { createFileRoute } from "@tanstack/react-router";
import { mockMemories } from "@/api/mock/client";
import { useApi } from "@/api/context";
import { HomePage } from "@/features/home/home-page";
import { OurSpace } from "@/features/our-space/our-space";
import { useMe } from "@/lib/session";

export const Route = createFileRoute("/_app/")({
  component: Home,
});

function Home() {
  const api = useApi();
  const memories = import.meta.env.DEV ? mockMemories(api) : undefined;
  const { me } = useMe();
  return (
    <>
      <HomePage />
      {import.meta.env.DEV && memories && (
        <OurSpace key={me.user.id} user={me.user.id} api={memories} />
      )}
    </>
  );
}
