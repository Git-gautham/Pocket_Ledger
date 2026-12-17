import { AppShell } from "@/components/app-shell";
import { PinLock } from "@/components/pin-lock";
import { attentionItems, attentionTotal } from "@/lib/attention";
import { requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { db, user } = await requireUser();
  const items = await attentionItems(db, user);
  return (
    <PinLock autoLockMinutes={user.settings.autoLockMinutes}>
      <AppShell attentionCount={attentionTotal(items)}>{children}</AppShell>
    </PinLock>
  );
}
