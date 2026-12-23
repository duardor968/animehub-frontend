import { headers } from "next/headers";

/**
 * Whether the visitor is coming to `pathname` from another page of the site
 * (Next's router asks with a fetch, not as a document): its skeleton shows
 * while it loads. A document waits for the whole page, so that its status and
 * <head> are final, and a change of filters keeps what is on screen.
 */
export async function isArrivingAt(pathname: string) {
  const request = await headers();
  return (
    request.get("sec-fetch-dest") === "empty" &&
    URL.parse(request.get("referer") ?? "")?.pathname !== pathname
  );
}
