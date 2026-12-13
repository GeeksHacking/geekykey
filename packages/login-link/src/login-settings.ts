import { z } from "zod";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** HTTPS for hosted apps, with HTTP allowed for local development. */
export const loginUrl = z
  .string()
  .transform((value) => (URL.canParse(value) ? new URL(value) : null))
  .refine(
    (url) =>
      url !== null &&
      (url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname))) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash,
    "must be an HTTPS URL or a local HTTP URL without credentials, query or fragment",
  );

export const loginOrigin = loginUrl
  .refine((url) => url?.pathname === "/", "must be an origin")
  .transform((url) => url!.origin);

/** A screen's local path, including its query and fragment. */
export const loginReturnPath = z
  .string()
  .max(900)
  .refine((path) => {
    if (
      !path.startsWith("/") ||
      path.startsWith("//") ||
      !URL.canParse(path, "https://screen.invalid")
    ) {
      return false;
    }
    try {
      if (new TextEncoder().encode(path).length > 900) return false;
      const decoded = decodeURIComponent(path);
      if (
        decoded.startsWith("//") ||
        decoded.includes("\\") ||
        [...decoded].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
      ) {
        return false;
      }
      const url = new URL(decoded, "https://screen.invalid");
      return (
        url.origin === "https://screen.invalid" &&
        !/^\/(?:login|auth|api)(?:\/|$)/i.test(url.pathname)
      );
    } catch {
      return false;
    }
  }, "must be a local screen path");
