import { createFileRoute } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import type { HelpArticle, HelpCategory } from "@/integrations/supabase/types";
import { useHelp } from "@/lib/help";
export const Route = createFileRoute("/super-admin/help")({ component: AdminHelp });
type Editor = { type: "category"; row?: HelpCategory } | { type: "article"; row?: HelpArticle };
function AdminHelp() {
  const { adminEmail } = Route.useRouteContext(),
    q = useHelp(true, adminEmail),
    qc = useQueryClient();
  const [edit, setEdit] = useState<Editor | null>(null),
    [preview, setPreview] = useState(""),
    [search, S] = useState(""),
    [category, C] = useState(""),
    [audience, A] = useState(""),
    [status, P] = useState(""),
    [msg, M] = useState(""),
    [busy, B] = useState(false);
  const cats = q.data?.categories ?? [],
    articles = q.data?.articles ?? [];
  async function mutate(fn: () => PromiseLike<{ error: { code?: string } | null }>) {
    B(true);
    try {
      const { error } = await fn();
      if (error) {
        M(
          error.code === "23503"
            ? "Move the articles before deleting their category."
            : error.code === "23505"
              ? "That slug is already in use."
              : "Could not save this change.",
        );
        return;
      }
      await qc.invalidateQueries({ queryKey: ["help"] });
      setEdit(null);
      M("Change saved.");
    } catch {
      M("Could not reach the Help database.");
    } finally {
      B(false);
    }
  }
  function open(e: Editor) {
    setEdit(e);
    setPreview("");
    M("");
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!edit || busy) return;
    const fd = new FormData(e.currentTarget),
      str = (k: string) => String(fd.get(k) ?? "").trim();
    const common = {
      slug: str("slug"),
      published: fd.has("published"),
      sort_order: Number(str("order")),
    };
    if (edit.type === "category") {
      const v = { ...common, name: str("name"), description: str("description") },
        tbl = supabase.from("help_categories"),
        id = edit.row?.id;
      await mutate(() => (id ? tbl.update(v).eq("id", id).select("id").single() : tbl.insert(v)));
    } else {
      const v = {
          ...common,
          title: str("name"),
          summary: str("summary"),
          body: str("body"),
          category_id: str("category"),
          audience: str("audience") as HelpArticle["audience"],
        },
        tbl = supabase.from("help_articles"),
        id = edit.row?.id;
      await mutate(() => (id ? tbl.update(v).eq("id", id).select("id").single() : tbl.insert(v)));
    }
  }
  const catOpts = cats.map((c) => (
      <option key={c.id} value={c.id}>
        {c.name}
      </option>
    )),
    audienceOpts = ["all", "individual", "business"].map((a) => <option key={a}>{a}</option>);
  const filtered = articles.filter(
    (a) =>
      (!category || a.category_id === category) &&
      (!audience || a.audience === audience) &&
      (!status || a.published === (status === "published")) &&
      [a.title, a.summary, a.body, cats.find((c) => c.id === a.category_id)?.name ?? ""].some((v) =>
        v.toLowerCase().includes(search.toLowerCase().trim()),
      ),
  );
  const card = "rounded-2xl border bg-card p-5 space-y-3";
  const input = (
    name: string,
    label: string,
    value: string | number = "",
    type = "text",
    required = true,
  ) => (
    <label className="block">
      {label}
      <Input name={name} type={type} required={required} defaultValue={value} />
    </label>
  );
  return (
    <main className="space-y-6">
      <h1 className="font-display text-3xl">Help &amp; Support</h1>
      <p role="status">{msg}</p>
      {q.isPending ? (
        <p>Loading content…</p>
      ) : q.isError ? (
        <p role="alert">Help content could not be loaded.</p>
      ) : (
        <>
          <section className={card}>
            <h2 className="font-display text-xl">Categories</h2>
            <Button onClick={() => open({ type: "category" })}>Add category</Button>
            <div className="flex flex-wrap gap-2">
              {cats.map((c) => (
                <Button
                  variant="outline"
                  key={c.id}
                  onClick={() => open({ type: "category", row: c })}
                >
                  {c.sort_order} · {c.name}
                  {!c.published && " · Draft"}
                </Button>
              ))}
            </div>
          </section>
          {edit && (
            <form key={edit.type + (edit.row?.id ?? "new")} className={card} onSubmit={save}>
              <h2 className="font-display text-xl">
                {edit.row ? "Edit" : "Add"} {edit.type}
              </h2>
              {input(
                "name",
                edit.type === "category" ? "Name" : "Title",
                edit.type === "category" ? edit.row?.name : edit.row?.title,
              )}
              {input("slug", "Slug", edit.row?.slug)}
              {edit.type === "category" ? (
                input("description", "Description", edit.row?.description, "text", false)
              ) : (
                <>
                  <label className="block">
                    Category
                    <select required name="category" defaultValue={edit.row?.category_id}>
                      {catOpts}
                    </select>
                  </label>
                  <label className="block">
                    Audience
                    <select name="audience" defaultValue={edit.row?.audience ?? "all"}>
                      {audienceOpts}
                    </select>
                  </label>
                  {input("summary", "Summary", edit.row?.summary)}
                  <label className="block">
                    Body
                    <textarea
                      className="block w-full rounded-md border p-3"
                      rows={8}
                      name="body"
                      required
                      defaultValue={edit.row?.body}
                      onChange={() => setPreview("")}
                    />
                  </label>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={(e) =>
                      setPreview(String(new FormData(e.currentTarget.form!).get("body") ?? ""))
                    }
                  >
                    Preview
                  </Button>
                  {preview && (
                    <div className="whitespace-pre-wrap break-words" aria-label="Article preview">
                      {preview}
                    </div>
                  )}
                </>
              )}
              {input("order", "Sort order", edit.row?.sort_order ?? 0, "number")}
              <label className="block">
                <input type="checkbox" name="published" defaultChecked={edit.row?.published} />{" "}
                Published
              </label>
              <div className="flex flex-wrap gap-2">
                <Button disabled={busy}>Save</Button>
                <Button type="button" variant="outline" onClick={() => setEdit(null)}>
                  Cancel
                </Button>
                {edit.row && (
                  <Button
                    type="button"
                    variant="destructive"
                    disabled={busy}
                    onClick={() => {
                      const id = edit.row!.id;
                      if (window.confirm("Delete this " + edit.type + "?"))
                        void mutate(() =>
                          supabase
                            .from(edit.type === "article" ? "help_articles" : "help_categories")
                            .delete()
                            .eq("id", id)
                            .select("id")
                            .single(),
                        );
                    }}
                  >
                    Delete
                  </Button>
                )}
              </div>
            </form>
          )}
          <section className={card}>
            <h2 className="font-display text-xl">Articles</h2>
            <Button disabled={!cats.length} onClick={() => open({ type: "article" })}>
              Add article
            </Button>
            <div className="flex flex-wrap gap-3">
              <Input
                aria-label="Search articles"
                placeholder="Search articles"
                value={search}
                onChange={(e) => S(e.target.value)}
              />
              <select
                aria-label="Filter by category"
                value={category}
                onChange={(e) => C(e.target.value)}
              >
                <option value="">All categories</option>
                {catOpts}
              </select>
              <select
                aria-label="Filter by audience"
                value={audience}
                onChange={(e) => A(e.target.value)}
              >
                <option value="">All audiences</option>
                {audienceOpts}
              </select>
              <select
                aria-label="Filter by status"
                value={status}
                onChange={(e) => P(e.target.value)}
              >
                <option value="">All statuses</option>
                <option value="published">Published</option>
                <option value="draft">Unpublished</option>
              </select>
            </div>
            {filtered.map((a) => (
              <article className="border-t py-3" key={a.id}>
                <button
                  className="font-semibold text-primary"
                  onClick={() => open({ type: "article", row: a })}
                >
                  {a.title}
                </button>
                <p>
                  {cats.find((c) => c.id === a.category_id)?.name} · {a.audience} ·{" "}
                  {a.published ? "Published" : "Unpublished"}
                </p>
                <small className="break-all">
                  Updated {new Date(a.updated_at).toLocaleString("en-GB")} ·{" "}
                  {a.updated_by ?? "Initial publication"}
                </small>
              </article>
            ))}
            {!filtered.length && <p>No matching articles.</p>}
          </section>
        </>
      )}
    </main>
  );
}
