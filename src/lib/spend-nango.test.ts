import { createHmac, randomUUID } from "node:crypto";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
const database = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock("./spend.server", () => ({ spendDb: database, spendAccess: vi.fn() }));
import { connectionAction, handleEvent, signedEvent, verifyConfig } from "./spend-nango.server";

const secret = "test-only signing material";
const rawEvent = () =>
  JSON.stringify({
    type: "auth",
    operation: "creation",
    success: true,
    environment: "dev",
    connectionId: "test-connection",
    providerConfigKey: "github-qa",
    tags: {
      end_user_id: randomUUID(),
      organization_id: randomUUID(),
      matrixkeep_lease: randomUUID(),
    },
  });
const sign = (raw: string) => createHmac("sha256", secret).update(raw).digest("hex");
const request = (raw: string, signature = sign(raw)) =>
  new Request("https://example.invalid/hook", {
    method: "POST",
    body: raw,
    headers: { "x-nango-hmac-sha256": signature },
  });

describe("staging provider mappings", () => {
  beforeEach(() => {
    vi.stubEnv("APP_ENV", "staging");
    vi.stubEnv("EXPECTED_SUPABASE_REF", "cdfpupivjjamhvmfcvry");
    vi.stubEnv("NANGO_WEBHOOK_SIGNING_KEY", secret);
    vi.stubEnv("NANGO_API_KEY", "test-api-value");
    vi.stubEnv("NANGO_ENVIRONMENT", "dev");
    database.from.mockReset();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  it("verifies the exact raw message and rejects malformed signatures", () => {
    const raw = rawEvent();
    expect(signedEvent(raw, sign(raw), secret)).toBe(true);
    expect(signedEvent(raw + " ", sign(raw), secret)).toBe(false);
    for (const h of [null, "f", "g".repeat(64)]) expect(signedEvent(raw, h, secret)).toBe(false);
  });
  it("refuses an invalid signature before reading a connection", async () => {
    expect((await handleEvent(request(rawEvent(), "0".repeat(64)))).status).toBe(401);
    expect(database.from).not.toHaveBeenCalled();
  });
  it("refuses a webhook signed for another environment", async () => {
    const payload = JSON.parse(rawEvent());
    payload.environment = "another-environment";
    expect((await handleEvent(request(JSON.stringify(payload)))).status).toBe(403);
    expect(database.from).not.toHaveBeenCalled();
  });
  it("requires the reserved user, workspace, integration and lease to match", async () => {
    const body = rawEvent(),
      e = JSON.parse(body);
    const q = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    };
    database.from.mockReturnValue(q);
    expect((await handleEvent(request(body))).status).toBe(204);
    expect(q.eq.mock.calls).toEqual([
      ["id", e.tags.matrixkeep_lease],
      ["user_id", e.tags.end_user_id],
      ["config_key", "github-qa"],
      ["workspace_id", e.tags.organization_id],
    ]);
    expect(database.from.mock.calls).toEqual([["spend_connections"]]);
  });
  it("declines a late consent callback after its quota hold expires", async () => {
    const q = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { status: "pending", remote_id: null, expires_at: "2000-01-01T00:00:00Z" },
      }),
    };
    database.from.mockReturnValue(q);
    expect((await handleEvent(request(rawEvent()))).status).toBe(204);
    expect(database.from).toHaveBeenCalledTimes(1);
  });
  it("starts reconnect with the saved connection and workspace identity", async () => {
    const user = randomUUID(),
      ws = randomUUID(),
      id = randomUUID();
    const row = {
      id,
      remote_id: "connection-from-consent",
      config_key: "github-qa",
      provider: "github",
      status: "attention",
    };
    const q = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      neq: vi.fn().mockReturnThis(),
      single: vi
        .fn()
        .mockResolvedValueOnce({ data: row })
        .mockResolvedValueOnce({ data: { config_key: "github-qa" } }),
    };
    database.from.mockReturnValue(q);
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        Response.json({ data: { connect_link: "https://connect.nango.dev/test-session" } }),
      );
    vi.stubGlobal("fetch", fetcher);
    expect(await connectionAction(user, ws, id, "reconnect")).toBe(
      "https://connect.nango.dev/test-session",
    );
    expect(q.eq.mock.calls).toContainEqual(["workspace_id", ws]);
    const [target, init] = fetcher.mock.calls[0]!;
    expect(target).toBe("https://api.nango.dev/connect/sessions/reconnect");
    expect(JSON.parse(init.body)).toEqual({
      connection_id: row.remote_id,
      integration_id: row.config_key,
      integrations_config_defaults: {
        [row.config_key]: { connection_config: { oauth_scopes_override: "read:user" } },
      },
      tags: { end_user_id: user, organization_id: ws, matrixkeep_lease: id },
    });
  });
  it("keeps provider access closed outside canonical staging", async () => {
    vi.stubEnv("APP_ENV", "production");
    expect((await handleEvent(request(rawEvent()))).status).toBe(404);
    expect(database.from).not.toHaveBeenCalled();
  });
  it("checks the staging integration identity without requesting credentials", async () => {
    const fetcher = vi
      .fn()
      .mockImplementation(async () =>
        Response.json({ data: { unique_key: "github-qa", provider: "github" } }),
      );
    vi.stubGlobal("fetch", fetcher);
    await verifyConfig("github", "github-qa");
    expect(fetcher.mock.calls[0]?.[0]).toBe("https://api.nango.dev/integrations/github-qa");
    await expect(verifyConfig("slack", "github-qa")).rejects.toThrow("different provider");
  });
});
