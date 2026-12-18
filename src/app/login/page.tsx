import { redirect } from "next/navigation";
import { auth, signIn } from "@/auth";
import { Button, Card } from "@/components/ui";

export const metadata = { title: "Sign in" };

const MESSAGES: Record<string, string> = {
  AccessDenied: "That Google account isn't allowed to use this PocketLedger.",
  pin: "Too many wrong PINs, or you reset your PIN. Sign in again to set a new one.",
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; reason?: string; callbackUrl?: string }> }) {
  const session = await auth();
  if (session?.user) redirect("/");
  const sp = await searchParams;
  // Only same-site paths, so the link can't send you to another site after sign-in.
  const back = sp.callbackUrl && /^\/(?![/\\])/.test(sp.callbackUrl) ? sp.callbackUrl : "/";
  const msg = MESSAGES[sp.error ?? ""] ?? MESSAGES[sp.reason ?? ""] ?? (sp.error ? "Sign-in failed. Try again." : null);
  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <Card className="w-full max-w-sm p-8 text-center">
        <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-2xl bg-accent text-2xl font-bold text-accent-fg">₹</div>
        <h1 className="text-2xl font-semibold">PocketLedger</h1>
        <p className="mt-1 text-sm text-muted">Your bank alerts, sorted automatically.</p>
        {msg && (
          <p role="alert" className="mt-4 rounded-xl bg-warn-soft p-3 text-sm text-warn">
            {msg}
          </p>
        )}
        <form
          className="mt-6"
          action={async () => {
            "use server";
            await signIn("google", { redirectTo: back });
          }}
        >
          <Button size="lg" className="w-full">
            Continue with Google
          </Button>
        </form>
        <p className="mt-4 text-xs text-muted">Sign-in only. PocketLedger never asks for access to your Gmail.</p>
      </Card>
    </main>
  );
}
