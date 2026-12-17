import NextAuth from "next-auth";
import Google from "next-auth/providers/google";

export function allowedEmails(): string[] {
  return (process.env.AUTH_ALLOWED_EMAILS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

const THIRTY_DAYS = 30 * 24 * 60 * 60;

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: [
    Google({
      clientId: process.env.GOOGLE_CLIENT_ID ?? process.env.AUTH_GOOGLE_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? process.env.AUTH_GOOGLE_SECRET,
      // Sign-in only: no Gmail or Drive scopes, ever.
      authorization: { params: { scope: "openid email profile", prompt: "select_account" } },
    }),
  ],
  // JWT in an HTTP-only, SameSite=Lax cookie; rolling 30-day idle expiry (spec 10).
  session: { strategy: "jwt", maxAge: THIRTY_DAYS, updateAge: 24 * 60 * 60 },
  pages: { signIn: "/login", error: "/login" },
  trustHost: true,
  callbacks: {
    signIn({ profile }) {
      const email = profile?.email?.toLowerCase();
      return Boolean(email && profile?.email_verified !== false && allowedEmails().includes(email));
    },
    authorized({ auth }) {
      return Boolean(auth?.user?.email && allowedEmails().includes(auth.user.email.toLowerCase()));
    },
  },
});
