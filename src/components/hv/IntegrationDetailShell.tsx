import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
export function DetailHero({
  section,
  category,
  title,
  description,
  logo,
  children,
}: {
  section: string;
  category: string;
  title: string;
  description: string;
  logo?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <nav aria-label="Breadcrumb" className="text-sm text-muted-foreground">
        <Link to="/app">Home</Link> /{" "}
        <Link to="/app/$section" params={{ section }}>
          {category}
        </Link>{" "}
        / <span className="text-foreground">{title}</span>
      </nav>
      <section className="rounded-[2rem] bg-midnight-glow p-8 text-midnight-foreground">
        <p className="text-sm text-midnight-foreground/60">{category}</p>
        <div className="mt-1 flex items-center gap-3">
          {logo}
          <h1 className="min-w-0 break-words font-display text-4xl">{title}</h1>
        </div>
        <p className="mt-2 text-midnight-foreground/70">{description}</p>
        {children}
      </section>
    </>
  );
}
export function DetailTabs<T extends string>({
  values,
  selected,
  onSelect,
}: {
  values: readonly T[];
  selected: T;
  onSelect: (t: T) => void;
}) {
  return (
    <div
      aria-label="Detail sections"
      className="flex gap-1 overflow-x-auto rounded-full border bg-card p-1"
    >
      {values.map((t) => (
        <button
          type="button"
          aria-pressed={selected === t}
          key={t}
          onClick={() => onSelect(t)}
          className={`flex-1 whitespace-nowrap rounded-full px-4 py-2 text-sm ${selected === t ? "bg-primary font-semibold text-primary-foreground" : "text-muted-foreground"}`}
        >
          {t}
        </button>
      ))}
    </div>
  );
}
