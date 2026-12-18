import { AppShell } from "@/components/app-shell";
import { PinLock } from "@/components/pin-lock";
import { attentionItems, attentionTotal } from "@/lib/attention";
import { cashBreakdown, cashCategoryOrder } from "@/lib/cash";
import { listCategories } from "@/lib/queries";
import { requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { db, user } = await requireUser();
  const [items, cats, order, cash] = await Promise.all([
    attentionItems(db, user),
    listCategories(db, user.id),
    cashCategoryOrder(db, user.id),
    cashBreakdown(db, user.id),
  ]);
  return (
    <PinLock autoLockMinutes={user.settings.autoLockMinutes}>
      <AppShell
        attentionCount={attentionTotal(items)}
        cash={{
          categories: cats.map((c) => ({ id: c.id, name: c.name, type: c.type, color: c.color, isSystem: c.isSystem })),
          order,
          balanceMinor: cash.balanceMinor,
        }}
      >
        {children}
      </AppShell>
    </PinLock>
  );
}
