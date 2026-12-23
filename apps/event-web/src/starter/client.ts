import { createHttpClient } from "@/api/http/client";

export const LIVE_API = true;
export function createAppClient() {
  return createHttpClient({ baseUrl: import.meta.env.VITE_API_BASE_URL });
}
