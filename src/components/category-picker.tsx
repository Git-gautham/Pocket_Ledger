"use client";

import { useTransition } from "react";
import { setCategory } from "@/app/(app)/actions";
import type { Category } from "@/db/schema";
import { cn } from "@/lib/utils";

export function CategoryPicker({ id, value, categories, className }: { id: string; value: string | null; categories: Pick<Category, "id" | "name" | "type">[]; className?: string }) {
  const [pending, start] = useTransition();
  const groups = ["expense", "income", "investment", "transfer"] as const;
  return (
    <select
      aria-label="Category"
      value={value ?? ""}
      disabled={pending}
      onChange={(e) => start(() => setCategory(id, e.target.value))}
      className={cn("h-8 max-w-44 rounded-lg border border-border bg-surface px-2 text-xs text-fg", pending && "opacity-60", className)}
    >
      {!value && <option value="">Pick category</option>}
      {groups.map((g) => (
        <optgroup key={g} label={g[0].toUpperCase() + g.slice(1)}>
          {categories
            .filter((c) => c.type === g)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
        </optgroup>
      ))}
    </select>
  );
}
