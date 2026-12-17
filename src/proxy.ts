import { auth } from "@/auth";

/** Everything except login, auth callbacks, the signed webhook, cron and static PWA files needs a session. */
export default auth;

export const config = {
  matcher: ["/((?!api/auth|api/ingest|api/cron|login|offline|_next/static|_next/image|sw.js|manifest.webmanifest|icons|favicon.ico).*)"],
};
