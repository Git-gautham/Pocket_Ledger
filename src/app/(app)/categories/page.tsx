import { requireUser } from "@/lib/session";
import { listCategories } from "@/lib/queries";
import { Badge, Button, Card, CardTitle, Input, PageHeader, Select } from "@/components/ui";
import { createCategory, setCategoryArchived, updateCategory } from "../actions";

export const metadata = { title: "Categories" };

const TYPES = ["expense", "income", "investment", "transfer"] as const;

export default async function CategoriesPage() {
  const { db, user } = await requireUser();
  const cats = await listCategories(db, user.id, true);
  return (
    <>
      <PageHeader title="Categories" />
      <Card className="mb-5">
        <CardTitle>Add a category</CardTitle>
        <form action={createCategory} className="flex flex-wrap gap-2">
          <Input name="name" placeholder="Name" required maxLength={40} className="w-48 flex-1" aria-label="Name" />
          <Select name="type" defaultValue="expense" className="w-36" aria-label="Type">
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </Select>
          <input type="color" name="color" defaultValue="#10b981" aria-label="Colour" className="h-10 w-12 rounded-lg border border-border bg-surface" />
          <Button>Add</Button>
        </form>
      </Card>
      {TYPES.map((type) => (
        <section key={type} className="mb-5">
          <h2 className="mb-2 px-1 text-sm font-semibold capitalize text-muted">{type}</h2>
          <ul className="divide-y divide-border rounded-[var(--radius-card)] border border-border bg-surface">
            {cats
              .filter((c) => c.type === type)
              .map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                  <form action={updateCategory} className="flex flex-1 items-center gap-2">
                    <input type="hidden" name="id" value={c.id} />
                    <input type="color" name="color" defaultValue={c.color ?? "#94a3b8"} aria-label={`${c.name} colour`} className="h-8 w-9 rounded border border-border bg-surface" />
                    <Input name="name" defaultValue={c.name} readOnly={c.isSystem} className="h-8 max-w-60" aria-label="Name" />
                    <Button size="sm" variant="ghost">
                      Save
                    </Button>
                  </form>
                  {c.isSystem && <Badge>System</Badge>}
                  {c.isArchived && <Badge tone="warn">Archived</Badge>}
                  {!c.isSystem && (
                    <form action={setCategoryArchived.bind(null, c.id, !c.isArchived)}>
                      <Button size="sm" variant="ghost">
                        {c.isArchived ? "Unarchive" : "Archive"}
                      </Button>
                    </form>
                  )}
                </li>
              ))}
          </ul>
        </section>
      ))}
      <p className="text-xs text-muted">Categories are never deleted while transactions use them. Archive hides them from pickers.</p>
    </>
  );
}
