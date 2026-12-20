"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AlertCircle, BarChart3, FileCheck2, Gauge, HandCoins, Home, ListOrdered, Menu, Plus, Repeat, Settings, Tags, Wallet, Wand2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { ThemeToggle } from "./theme-toggle";
import { QuickCash, type QuickCategory } from "./quick-cash";
import { SyncStatus } from "./sync-status";
import { ToastProvider, useToast } from "./toast";

const NAV = [
  { href: "/", label: "Home", icon: Home },
  { href: "/transactions", label: "Transactions", icon: ListOrdered },
  { href: "/insights", label: "Insights", icon: BarChart3 },
  { href: "/cash", label: "Cash", icon: Wallet },
  { href: "/attention", label: "Needs attention", icon: AlertCircle },
  { href: "/claims", label: "Claims", icon: HandCoins },
  { href: "/statements", label: "Statements", icon: FileCheck2 },
  { href: "/budgets", label: "Budgets", icon: Gauge },
  { href: "/recurring", label: "Recurring", icon: Repeat },
  { href: "/categories", label: "Categories", icon: Tags },
  { href: "/rules", label: "Rules", icon: Wand2 },
  { href: "/settings", label: "Settings", icon: Settings },
];

function isActive(pathname: string, href: string) {
  return href === "/" ? pathname === "/" : pathname.startsWith(href);
}

export type ShellCash = { categories: QuickCategory[]; order: string[]; balanceMinor: number };

export function AppShell(props: { attentionCount: number; cash: ShellCash; children: React.ReactNode }) {
  return (
    <ToastProvider>
      <Shell {...props} />
    </ToastProvider>
  );
}

function Shell({ attentionCount, cash, children }: { attentionCount: number; cash: ShellCash; children: React.ReactNode }) {
  const pathname = usePathname();
  const [quickOpen, setQuickOpen] = useState(false);
  const toast = useToast();

  const tab = (href: string, label: string, Icon: typeof Home) => (
    <Link
      key={href}
      href={href}
      aria-current={isActive(pathname, href) ? "page" : undefined}
      className={cn("relative flex flex-col items-center gap-0.5 py-2.5 text-[11px]", isActive(pathname, href) ? "text-accent" : "text-muted")}
    >
      <Icon className="size-5" aria-hidden />
      {label}
      {href === "/" && attentionCount > 0 && (
        <span aria-label={`${attentionCount} need attention`} className="absolute right-[calc(50%-1.4rem)] top-1.5 rounded-full bg-warn px-1.5 text-[10px] font-semibold text-surface">{attentionCount}</span>
      )}
    </Link>
  );

  return (
    <div className="min-h-dvh lg:flex">
      <aside className="sticky top-0 hidden h-dvh lg:flex lg:w-60 lg:shrink-0 lg:flex-col lg:border-r lg:border-border lg:bg-surface lg:px-3 lg:py-5">
        <Link href="/" className="mb-6 flex items-center gap-2 px-3 text-lg font-semibold">
          <span className="flex size-8 items-center justify-center rounded-lg bg-accent text-accent-fg">₹</span>
          PocketLedger
        </Link>
        <nav className="flex flex-1 flex-col gap-1" aria-label="Main">
          {NAV.map(({ href, label, icon: Icon }) => (
            <Link
              key={href}
              href={href}
              aria-current={isActive(pathname, href) ? "page" : undefined}
              className={cn(
                "flex items-center gap-3 rounded-xl px-3 py-2 text-sm",
                isActive(pathname, href) ? "bg-accent-soft font-medium text-accent" : "text-muted hover:bg-surface-2 hover:text-fg",
              )}
            >
              <Icon className="size-4" aria-hidden />
              {label}
              {href === "/attention" && attentionCount > 0 && (
                <span className="ml-auto rounded-full bg-warn-soft px-2 text-xs font-semibold text-warn">{attentionCount}</span>
              )}
            </Link>
          ))}
        </nav>
        <div className="px-1">
          <ThemeToggle compact />
        </div>
      </aside>

      <main className="mx-auto w-full max-w-5xl px-4 pb-28 pt-5 sm:px-6 lg:pb-10 lg:pt-8">
        <SyncStatus />
        {children}
      </main>

      {/* Desktop floating "+ Add" button */}
      <button
        onClick={() => setQuickOpen(true)}
        className="fixed bottom-8 right-8 z-40 hidden items-center gap-2 rounded-full bg-accent px-5 py-3 font-semibold text-accent-fg shadow-lg hover:opacity-90 lg:inline-flex"
      >
        <Plus className="size-5" aria-hidden /> Add
      </button>

      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-border bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden"
      >
        {tab("/", "Home", Home)}
        {tab("/transactions", "Transactions", ListOrdered)}
        <button onClick={() => setQuickOpen(true)} className="flex flex-col items-center justify-center" aria-label="Add a cash or bank entry">
          <span className="-mt-5 flex size-12 items-center justify-center rounded-full bg-accent text-accent-fg shadow-lg">
            <Plus className="size-6" aria-hidden />
          </span>
          <span className="text-[11px] text-muted">Add</span>
        </button>
        {tab("/insights", "Insights", BarChart3)}
        {tab("/more", "More", Menu)}
      </nav>

      <QuickCash
        open={quickOpen}
        onClose={() => setQuickOpen(false)}
        categories={cash.categories}
        order={cash.order}
        balanceMinor={cash.balanceMinor}
        onSaved={(text) => toast(text)}
      />
    </div>
  );
}
