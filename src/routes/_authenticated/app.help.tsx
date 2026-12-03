import { createFileRoute, Link, useRouteContext } from "@tanstack/react-router";
import { useState } from "react";
import { Input } from "@/components/ui/input";
import { useStore } from "@/components/hv/store";
import { useHelp } from "@/lib/help";
export const Route = createFileRoute("/_authenticated/app/help")({
  validateSearch: (s: Record<string, unknown>): { article?: string } =>
    typeof s["article"] === "string" ? { article: s["article"] } : {},
  head: () => ({ meta: [{ title: "Help & Support — MatrixKeep" }] }),
  component: Help,
});
function Help() {
  const { user } = useRouteContext({ from: "/_authenticated" });
  const { current } = useStore();
  const { article } = Route.useSearch(),
    { data, isPending, isError } = useHelp(
      false,
      user.id,
      current.type === "individual" ? "individual" : "business",
    ),
    [search, setSearch] = useState("");
  const categories = data?.categories ?? [],
    articles = (data?.articles ?? []).filter((a) => categories.some((c) => c.id === a.category_id));
  const selected = articles.find((a) => a.slug === article),
    term = search.toLowerCase().trim(),
    card = "space-y-3 rounded-2xl border bg-card p-5";
  const link = (a: (typeof articles)[number]) => (
    <Link
      className="block font-medium text-primary underline-offset-4 hover:underline"
      key={a.id}
      to="/app/help"
      search={{ article: a.slug }}
    >
      {a.title}
    </Link>
  );
  const groups = categories
    .map((c) => ({
      c,
      items: articles.filter(
        (a) =>
          a.category_id === c.id &&
          [a.title, a.body, a.summary, c.name].some((t) => t.toLowerCase().includes(term)),
      ),
    }))
    .filter((g) => g.items.length);
  return (
    <main className="mx-auto max-w-5xl space-y-6 px-5 py-8">
      <h1 className="font-display text-3xl">{selected?.title ?? "Help & Support"}</h1>
      {isPending ? (
        <p role="status">Loading help articles…</p>
      ) : isError ? (
        <p role="alert">Help content is unavailable.</p>
      ) : article ? (
        <>
          <Link to="/app/help" search={{}} className="text-primary">
            Back to Help
          </Link>
          {selected ? (
            <article className={card}>
              <p>
                {categories.find((c) => c.id === selected.category_id)?.name} · Updated{" "}
                {new Date(selected.updated_at).toLocaleDateString("en-GB")}
              </p>
              <p className="font-medium">{selected.summary}</p>
              <p className="whitespace-pre-wrap break-words">{selected.body}</p>
              {articles.some(
                (a) => a.id !== selected.id && a.category_id === selected.category_id,
              ) && (
                <>
                  <h2 className="font-display text-xl">Related articles</h2>
                  {articles
                    .filter((a) => a.id !== selected.id && a.category_id === selected.category_id)
                    .slice(0, 4)
                    .map(link)}
                </>
              )}
            </article>
          ) : (
            <p>Article not found.</p>
          )}
        </>
      ) : (
        <>
          <p>Find answers, learn how MatrixKeep works, and get support.</p>
          <Input
            aria-label="Search help articles"
            placeholder="Search help articles..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {groups.length ? (
            <div className="grid gap-4 sm:grid-cols-2">
              {groups.map(({ c, items }) => (
                <section key={c.id} className={card}>
                  <h2 className="font-display text-xl">{c.name}</h2>
                  <p className="text-muted-foreground">{c.description}</p>
                  {items.map(link)}
                </section>
              ))}
            </div>
          ) : (
            <p>No articles found. Try another search.</p>
          )}
        </>
      )}
      <footer>
        Contact support at{" "}
        <a className="text-primary underline" href="mailto:hello@matrixkeep.com">
          hello@matrixkeep.com
        </a>
        .
      </footer>
    </main>
  );
}
