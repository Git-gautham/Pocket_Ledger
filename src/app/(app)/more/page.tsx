import Link from "next/link";
import { AlertCircle, ChevronRight, FileCheck2, Gauge, HandCoins, Repeat, Settings, Tags, Wallet, Wand2 } from "lucide-react";
import { signOut } from "@/auth";
import { Button, Card, PageHeader } from "@/components/ui";
import { ThemeToggle } from "@/components/theme-toggle";

export const metadata = { title: "More" };

const LINKS = [
  { href: "/attention", label: "Needs attention", icon: AlertCircle },
  { href: "/cash", label: "Cash", icon: Wallet },
  { href: "/claims", label: "Claims", icon: HandCoins },
  { href: "/statements", label: "Statements", icon: FileCheck2 },
  { href: "/budgets", label: "Budgets", icon: Gauge },
  { href: "/recurring", label: "Recurring", icon: Repeat },
  { href: "/categories", label: "Categories", icon: Tags },
  { href: "/rules", label: "Rules", icon: Wand2 },
  { href: "/settings", label: "Settings", icon: Settings },
];

export default function MorePage() {
  return (
    <>
      <PageHeader title="More" />
      <Card className="p-0">
        <ul className="divide-y divide-border">
          {LINKS.map(({ href, label, icon: Icon }) => (
            <li key={href}>
              <Link href={href} className="flex items-center gap-3 px-4 py-3.5">
                <Icon className="size-5 text-muted" aria-hidden />
                <span className="flex-1">{label}</span>
                <ChevronRight className="size-4 text-muted" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      </Card>
      <Card className="mt-4 flex items-center justify-between">
        <span>Theme</span>
        <ThemeToggle />
      </Card>
      <form
        className="mt-4"
        action={async () => {
          "use server";
          await signOut({ redirectTo: "/login" });
        }}
      >
        <Button variant="secondary" className="w-full">
          Sign out
        </Button>
      </form>
    </>
  );
}
