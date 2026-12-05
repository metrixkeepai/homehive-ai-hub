import { OperationFailure } from "./ai-operation-error";
import { operationMeter, scanBudget } from "./ai-meter.server";
import { supabaseAdmin } from "../integrations/supabase/client.server";

import type { SupabaseClient } from "@supabase/supabase-js";

export async function allowanceAccount(
  actor: string,
  owner: string | undefined,
  workspace: string | null,
) {
  if (!owner || owner === actor) return actor;
  const { data, error } = await (supabaseAdmin as SupabaseClient).rpc(
    "workspace_allowance_account",
    { _actor: actor, _owner: owner, _workspace: workspace },
  );
  if (error || data !== owner) throw new OperationFailure("Workspace unavailable", "scope");
  return owner;
}

export async function reserveOperation(
  userId: string,
  workspaceId: string | null,
  feature: "capture" | "video" | "sera" | "speech" | "voice" | "share" | "report",
  units = 1,
  estimate?: number,
  actor?: string,
) {
  const reserve = () =>
    actor && actor !== userId
      ? (supabaseAdmin as SupabaseClient).rpc("reserve_workspace_operation", {
          _actor: actor,
          _owner: userId,
          _workspace: workspaceId,
          _feature: feature,
          _units: units,
          _estimate: estimate ?? null,
        })
      : supabaseAdmin.rpc(estimate === undefined ? "reserve_operation" : "reserve_ai_operation", {
          _user: userId,
          _workspace: workspaceId as string,
          _feature: feature,
          _units: units,
          ...(estimate === undefined ? {} : { _estimate: estimate }),
        });
  let { data, error } = await reserve();
  if (scanBudget.getStore() && error?.message === "Rate limit reached") {
    // Background scans share the user’s rolling minute allowance with interactive captures.
    await new Promise((resolve) => setTimeout(resolve, 61000));
    ({ data, error } = await reserve());
  }
  if (error || !data) throw new OperationFailure(error?.message ?? "", "reserve");
  const meter = operationMeter.getStore();
  if (meter) meter.reservation = data;
  return data;
}

export async function reserveQualityRetry(userId: string, id: string, estimate: number) {
  const { error } = await supabaseAdmin.rpc("reserve_ai_retry", {
    _user: userId,
    _id: id,
    _estimate: estimate,
  });
  if (error) throw new OperationFailure(error.message, "retry");
}
