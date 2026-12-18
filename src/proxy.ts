import { NextResponse } from "next/server";
import { auth, allowedEmails } from "@/auth";
import { contentSecurityPolicy } from "@/lib/csp";

/**
 * Every page except /login needs a signed-in, allow-listed owner. Each response also gets a
 * per-request CSP nonce, which the root layout passes to the theme script.
 * The signed webhook, cron, auth callbacks and static PWA files skip this entirely (see matcher).
 */
export default auth((req) => {
  const { pathname } = req.nextUrl;
  const email = req.auth?.user?.email?.toLowerCase();
  const signedIn = Boolean(email && allowedEmails().includes(email));

  if (!signedIn && pathname !== "/login") {
    if (pathname.startsWith("/api/")) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    const url = new URL("/login", req.nextUrl.origin);
    if (pathname !== "/") url.searchParams.set("callbackUrl", pathname + req.nextUrl.search);
    return NextResponse.redirect(url);
  }

  const nonce = btoa(crypto.randomUUID());
  const policy = contentSecurityPolicy(nonce, {
    dev: process.env.NODE_ENV !== "production",
    https: req.nextUrl.protocol === "https:",
  });
  const headers = new Headers(req.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", policy);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set("Content-Security-Policy", policy);
  return res;
});

export const config = {
  matcher: ["/((?!api/auth|api/ingest|api/cron|offline|_next/static|_next/image|sw.js|manifest.webmanifest|icons|favicon.ico).*)"],
};
