import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { createHash } from "node:crypto";
if (!process.env.DATABASE_MIGRATION_URL || !["staging", "production"].includes(process.env.APP_ENV))
  throw new Error("Set DATABASE_MIGRATION_URL and an explicit APP_ENV in the correct environment.");
if (process.env.EXPECTED_SUPABASE_REF) {
  const target = new URL(process.env.DATABASE_MIGRATION_URL);
  const expected = process.env.EXPECTED_SUPABASE_REF;
  const direct = target.hostname === `db.${expected}.supabase.co`;
  const pooled =
    target.hostname.endsWith(".pooler.supabase.com") &&
    target.username === `postgres.${expected}` &&
    ["", "5432"].includes(target.port);
  if (
    (!direct && !pooled) ||
    (process.env.APP_ENV === "staging") !== (expected === "cdfpupivjjamhvmfcvry")
  )
    throw new Error("Unexpected migration target for this environment");
}
const sql = postgres(process.env.DATABASE_MIGRATION_URL, {
  max: 1,
  connect_timeout: 10,
  ssl: "require",
});
try {
  await sql`SELECT pg_advisory_lock(8102027)`;
  const [existing] =
    await sql`SELECT to_regclass('public.profiles') IS NOT NULL AS profiles, to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS tracked`;
  if (existing.profiles && !existing.tracked)
    throw new Error("Existing untracked schema: reconcile migration history before applying.");
  const config = { migrationsFolder: "drizzle/migrations" };
  let migrations = readMigrationFiles(config);
  if (existing.tracked) {
    // The Cloud Run release shipped these definitions in its original 48 files.
    // Main restored the same features later in 0048–0055. Replaying those files
    // against the deployed lineage attempts to recreate existing tables/functions.
    const rows = await sql`select created_at,hash from drizzle.__drizzle_migrations
      where created_at <= 1795689602000 order by created_at`;
    const signature = createHash("sha256")
      .update(rows.map((row) => row.created_at + ":" + row.hash).join(","))
      .digest("hex");
    if (signature === "dcc9add4e51970a523e511643fd105b3458fc0785f1677330222a124307ac892") {
      migrations = migrations.filter(
        (m) => m.folderMillis <= 1795689602000 || m.folderMillis > 1795785231175,
      );
    }
  }
  if (process.env.ONLY_VOUCHER_RESUME === "true") {
    const [last] =
      await sql`select created_at,hash from drizzle.__drizzle_migrations order by created_at desc limit 1`;
    const prior = migrations.find((m) => m.folderMillis === 1795785232234);
    const target = migrations.find((m) => m.folderMillis === 1795785232235);
    if (
      !prior ||
      !target ||
      ![prior, target].some(
        (m) => m.folderMillis === Number(last?.created_at) && m.hash === last.hash,
      )
    )
      throw Error("Unexpected voucher migration baseline");
    migrations = [target];
  }
  if (process.env.ONLY_SPEND_STREAM === "true") {
    if (
      process.env.APP_ENV !== "staging" ||
      process.env.EXPECTED_SUPABASE_REF !== "cdfpupivjjamhvmfcvry"
    )
      throw Error("Invalid spend staging target");
    const [last] =
      await sql`select created_at,hash from drizzle.__drizzle_migrations order by created_at desc limit 1`;
    const parent = migrations.find((m) => m.folderMillis === 1795785232235);
    const feature = migrations.find((m) => m.folderMillis === 1795900000000);
    const catalogue = migrations.find((m) => m.folderMillis === 1795901000000);
    const exports = migrations.find((m) => m.folderMillis === 1795903000000);
    const setup = migrations.find((m) => m.folderMillis === 1795902000000);
    if (
      !exports ||
      !setup ||
      !catalogue ||
      !parent ||
      !feature ||
      ![parent, feature, catalogue, setup, exports].some(
        (m) => m.folderMillis === Number(last?.created_at) && m.hash === last.hash,
      )
    )
      throw Error("Unexpected staging schema baseline");
    migrations = [feature, catalogue, setup, exports];
  }
  if (process.env.ONLY_MEMBERSHIP_COMPAT === "true") {
    if (
      process.env.APP_ENV !== "staging" ||
      process.env.EXPECTED_SUPABASE_REF !== "cdfpupivjjamhvmfcvry"
    )
      throw Error("Unexpected membership compatibility database");
    const [last] =
      await sql`select created_at,hash from drizzle.__drizzle_migrations order by created_at desc limit 1`;
    const prior = migrations.find((m) => m.folderMillis === 1795903000000);
    const target = migrations.find((m) => m.folderMillis === 1796054400000);
    const shared = migrations.find((m) => m.folderMillis === 1796054500000);
    const passports = migrations.find((m) => m.folderMillis === 1796054600000);
    const connectors = migrations.find((m) => m.folderMillis === 1796054700000);
    const native = migrations.find((m) => m.folderMillis === 1796054800000);
    const help = migrations.find((m) => m.folderMillis === 1796151000000);
    const policy = migrations.find((m) => m.folderMillis === 1796150000000);
    const onboarding = migrations.find((m) => m.folderMillis === 1796101000000);
    const delivery = migrations.find((m) => m.folderMillis === 1796100000000);
    const resume = migrations.find((m) => m.folderMillis === 1796055100000);
    const identity = migrations.find((m) => m.folderMillis === 1796055000000);
    const meters = migrations.find((m) => m.folderMillis === 1796054900000);
    if (
      !help ||
      !policy ||
      !onboarding ||
      !delivery ||
      !resume ||
      !identity ||
      !meters ||
      !native ||
      !connectors ||
      !passports ||
      !shared ||
      !prior ||
      !target ||
      ![
        prior,
        target,
        shared,
        passports,
        connectors,
        native,
        meters,
        identity,
        resume,
        delivery,
        onboarding,
        policy,
        help,
      ].some((m) => m.folderMillis === Number(last?.created_at) && m.hash === last.hash)
    )
      throw Error("Unexpected staging schema before membership");
    migrations = [
      target,
      shared,
      passports,
      connectors,
      native,
      meters,
      identity,
      resume,
      delivery,
      onboarding,
      policy,
      help,
    ];
  }
  const db = drizzle(sql);
  await db.dialect.migrate(migrations, db.session, config);
  console.info(JSON.stringify({ event: "migrations_applied", environment: process.env.APP_ENV }));
} catch (error) {
  console.error(
    JSON.stringify({
      event: "migration_failed",
      environment: process.env.APP_ENV,
      code:
        typeof error?.code === "string" && /^[A-Z0-9_]{2,24}$/.test(error.code)
          ? error.code
          : "MIGRATION_ERROR",
    }),
  );
  console.error(
    "Migration failed. Check target schema and database administration logs; no deployment was started.",
  );
  process.exitCode = 1;
} finally {
  try {
    await sql`SELECT pg_advisory_unlock(8102027)`;
  } catch {
    /* connection may already be closed */
  }
  await sql.end({ timeout: 5 });
}
