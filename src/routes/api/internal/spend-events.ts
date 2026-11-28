import { createFileRoute } from "@tanstack/react-router";
export const Route = createFileRoute("/api/internal/spend-events")({
  server: {
    handlers: {
      POST: async ({ request }) => (await import("@/lib/spend-nango.server")).handleEvent(request),
    },
  },
});
