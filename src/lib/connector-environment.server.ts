/** Route connector operations only to the database and Cloud Run job for this deployment. */
export function connectorProject(env = process.env) {
  const stage = env["APP_ENV"] === "staging";
  if (!stage && env["APP_ENV"] !== "production") throw Error("Unknown connector environment.");
  const ref = stage ? "cdfpupivjjamhvmfcvry" : "caqtifaytqukimdkyahv";
  if (env["SUPABASE_URL"]?.replace(/\/$/, "") !== "https://" + ref + ".supabase.co")
    throw Error("Connector database does not match the deployment.");
  return stage ? "matrixkeep-staging" : "matrixkeep-production";
}
