import { createFileRoute } from "@tanstack/react-router";
import { extractRecords } from "@/lib/capture.functions";
import { transcribeToEnglish } from "@/lib/speech.functions";
import { askSera } from "@/lib/sera.functions";
import { getGoogleStatus, completeGoogleConnect } from "@/lib/google.functions";
import { msStatus, msFinish } from "@/lib/ms.functions";
import { connectorInbox } from "@/lib/connector-checks.functions";
// Each allowlisted function runs its existing bearer authentication, validation,
// entitlement and workspace checks in the request context. Cookies confer no access.
const handlers = {
  extractRecords,
  transcribeToEnglish,
  askSera,
  getGoogleStatus,
  msStatus,
  completeGoogleConnect,
  msFinish,
  connectorInbox,
};
export const Route = createFileRoute("/api/mobile/v1/$operation")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        if (process.env["MOBILE_API_ENABLED"] !== "true")
          return new Response(null, { status: 404 });
        if (params.operation !== "mobileConnect" && !Object.hasOwn(handlers, params.operation))
          return new Response(null, { status: 404 });
        if (!request.headers.get("authorization")?.startsWith("Bearer "))
          return new Response(null, { status: 401 });
        if (request.headers.get("content-type")?.split(";")[0] !== "application/json")
          return new Response(null, { status: 415 });
        const op = handlers[params.operation as keyof typeof handlers];
        const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
        try {
          const reader = request.body?.getReader();
          if (!reader) return new Response(null, { status: 400 });
          const chunks: Uint8Array<ArrayBuffer>[] = [];
          let length = 0;
          while (true) {
            const part = await reader.read();
            if (part.done) break;
            length += part.value.byteLength;
            if (length > 15000000) {
              await reader.cancel();
              return new Response(null, { status: 413 });
            }
            chunks.push(new Uint8Array(part.value));
          }
          const data = JSON.parse(await new Blob(chunks).text());
          // Each production handler validates the unknown input with its own schema.
          const result =
            params.operation === "mobileConnect"
              ? await (
                  await import("@/lib/mobile-consent.functions")
                ).startMobileConsent(request, data)
              : await op({ data: data as never });
          return Response.json(result ?? {}, { headers });
        } catch {
          return Response.json(
            { error: "The request could not be completed. Check your session and try again." },
            { status: 400, headers },
          );
        }
      },
    },
  },
});
