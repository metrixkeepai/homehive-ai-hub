import { createFileRoute, notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { CalendarClock, FileText, Link2, Wallet, Users, Search } from "lucide-react";
import { SiteShell, PageHero, FeatureGrid, CTA } from "@/components/hv/Site";
import { marketingHead } from "@/components/marketing/content";
const stagingPreview = createServerFn({ method: "GET" }).handler(
  () => process.env["APP_ENV"] === "staging",
);
export const Route = createFileRoute("/subscriptions")({
  beforeLoad: async () => {
    if (!(await stagingPreview())) throw notFound();
  },
  head: () =>
    marketingHead(
      "Subscription Intelligence | MatrixKeep",
      "Track recurring spend, evidence and renewals across your home or business.",
      "/subscriptions",
    ),
  component: () => (
    <SiteShell>
      <PageHero
        eyebrow="Subscription Intelligence"
        title="Know everything you’re paying for"
        accent="and what it’s connected to."
        lead="Bring recurring bills, subscriptions and software licences into your MatrixKeep passports."
      />
      <FeatureGrid
        title="Follow each commitment from evidence to renewal"
        items={[
          {
            icon: Search,
            t: "Find forgotten subscriptions",
            d: "Review suggestions from connected email and documents before adding them.",
          },
          {
            icon: FileText,
            t: "Subscription Passports",
            d: "Keep payment history and supporting evidence with each service.",
          },
          {
            icon: Wallet,
            t: "Recurring spend",
            d: "See monthly commitments and annual equivalents in each currency.",
          },
          {
            icon: CalendarClock,
            t: "Renewals and trials",
            d: "Keep renewal dates alongside the records they belong to.",
          },
          {
            icon: Link2,
            t: "Connected records",
            d: "Link commitments to a home, vehicle, asset or business location.",
          },
          {
            icon: Users,
            t: "Business software",
            d: "Record licence counts, departments and service owners.",
          },
        ]}
      />
      <CTA
        title="Build your recurring-spend picture"
        lead="Start with one service or review your existing evidence."
      />
    </SiteShell>
  ),
});
