"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { AlertCircle, Home, ListOrdered, Menu, Settings, Tags, Wand2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { ThemeToggle } from "./theme-toggle";

const NAV = [
  { href: "/", label: "Home", icon: Home },
  { href: "/transactions", label: "Transactions", icon: ListOrdered },
  { href: "/attention", label: "Needs attention", icon: AlertCircle },
  { href: "/categories", label: "Categories", icon: Tags },
  { href: "/rules", label: "Rules", icon: Wand2 },
  { href: "/settings", label: "Settings", icon: Settings },
];

const TABS = [
  { href: "/", label: "Home", icon: Home },
  { href: "/transactions", label: "Transactions", icon: ListOrdered },
  { href: "/attention", label: "Attention", icon: AlertCircle },
  { href: "/more", label: "More", icon: Menu },
];

function isActive(pathname: string, href: string) {
  return href === "/" ? pathname === "/" : pathname.startsWith(href);
}

export function AppShell({ attentionCount, children }: { attentionCount: number; children: React.ReactNode }) {
  const pathname = usePathname();
  return (
    <div className="min-h-dvh lg:flex">
      <aside className="hidden lg:flex lg:w-60 lg:shrink-0 lg:flex-col lg:border-r lg:border-border lg:bg-surface lg:px-3 lg:py-5 sticky top-0 h-dvh">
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
                isActive(pathname, href) ? "bg-accent-soft text-accent font-medium" : "text-muted hover:bg-surface-2 hover:text-fg",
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

      <main className="mx-auto w-full max-w-5xl px-4 pb-28 pt-5 sm:px-6 lg:pb-10 lg:pt-8">{children}</main>

      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-4 border-t border-border bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden"
      >
        {TABS.map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            aria-current={isActive(pathname, href) ? "page" : undefined}
            className={cn("relative flex flex-col items-center gap-0.5 py-2.5 text-[11px]", isActive(pathname, href) ? "text-accent" : "text-muted")}
          >
            <Icon className="size-5" aria-hidden />
            {label}
            {href === "/attention" && attentionCount > 0 && (
              <span className="absolute right-[calc(50%-1.4rem)] top-1.5 rounded-full bg-warn px-1.5 text-[10px] font-semibold text-surface">
                {attentionCount}
              </span>
            )}
          </Link>
        ))}
      </nav>
    </div>
  );
}
