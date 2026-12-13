/** A service binding, as far as forwarding needs one. */
export interface Service {
  fetch(request: Request, init: RequestInit): Promise<Response>;
}

/**
 * Passes a request to the service and its answer back, unchanged both ways: the same
 * request, cookie and body included. A redirect isn't followed. It goes back to the browser
 * with its Set-Cookie, as the service sent it, for Portal sign-in.
 * Every answer keeps its Cache-Control.
 */
export async function forward(service: Service, request: Request): Promise<Response> {
  try {
    return await service.fetch(request, { redirect: "manual" });
  } catch {
    // Binding errors may include the request URL. Keep callback parameters out of logs.
    console.error("geekykey-service didn't answer");
    return Response.json(
      { error: "service_unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
