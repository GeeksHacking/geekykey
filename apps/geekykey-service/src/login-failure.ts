import type { Context } from "hono";
import { html } from "hono/html";

type LoginError = {
  error: string;
  issues?: { path: string[]; message: string }[];
};

/** Browser navigations get recovery links. Other callers retain the JSON error and status. */
export function loginFailure(
  c: Context,
  body: LoginError,
  status: 400 | 401 | 403 | 404 | 503,
  { back = "/login", retry }: { back?: string; retry?: string } = {},
) {
  c.header("Vary", "Accept");
  if (!c.req.header("Accept")?.includes("text/html")) return c.json(body, status);

  c.header(
    "Content-Security-Policy",
    "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  );
  return c.html(
    html`<!doctype html>
      <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title>Sign-in interrupted</title>
        </head>
        <body>
          <main>
            <h1>Couldn't log you in. Try again.</h1>
            ${retry ? html`<p><a href="${retry}">Try again</a></p>` : ""}
            <p><a href="${back}">Go back</a></p>
          </main>
        </body>
      </html>`,
    status,
  );
}
