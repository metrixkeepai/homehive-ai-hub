import { createFileRoute } from "@tanstack/react-router";
export const Route = createFileRoute("/api/internal/spend-events")({
  server: {
    handlers: {
      POST: async ({ request }) =>
        request.headers.has("X-Finops-Tick")
          ? (await import("@/lib/finops.server")).tick(request)
          : (await import("@/lib/spend-nango.server")).handleEvent(request),
    },
  },
});
