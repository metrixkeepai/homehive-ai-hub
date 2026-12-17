"""Build AWS-only sources in a new directory, never edit the original tree."""
from pathlib import Path
import subprocess,sys,tarfile,json,re
root=Path(__file__).resolve().parents[2]
base=json.loads(Path(__file__).with_name('baseline.json').read_text())['source']
def adapt(out):
    origin='https://aws-staging.matrixkeep.com'
    def swap(name,start,end,replacement):
        path=out/name
        s=path.read_text()
        if s.count(start)!=1: raise ValueError(name+': anchor drift')
        i=s.index(start)
        j=s.index(end,i+len(start)) if end else i+len(start)
        path.write_text(s[:i]+replacement+s[j:])
    swap('scripts/connector-worker.ts','db.rpc("claim_connector_check")',None,
         'db.rpc(process.argv.includes("--review") ? "claim_connector_check" : "claim_manual_connector_check")')
    guard=f'''if (env.APP_ENV !== "staging" || env.APP_ORIGIN !== "{origin}" ||
          env.SUPABASE_URL !== env.APP_ORIGIN || env.VITE_SUPABASE_URL !== env.APP_ORIGIN ||
          env.EXPECTED_SUPABASE_REF || env.APP_ADDITIONAL_RETURN_ORIGINS ||
          env.VITE_APP_ORIGIN !== env.APP_ORIGIN || env.NANGO_ENVIRONMENT !== "dev")
        throw Error("AWS staging boundary mismatch");
      '''
    swap('server/environment.mjs','const stageRef =','if (env.APP_ENV === "staging" && env.STRIPE_ENVIRONMENT',guard)
    # AWS must never recover configuration from preview build-time credentials.
    swap('src/lib/public-config.ts',"// Vite's build-time","\n}",f'''// Runtime-only configuration on AWS.
export function publicSetting(key: PublicSetting): string | undefined {{
  const value = typeof window !== "undefined"
    ? window.__MATRIXKEEP_PUBLIC__?.[key]
    : process.env[key] || process.env[key.slice(5)];
  if ((key === "VITE_APP_ORIGIN" || key === "VITE_SUPABASE_URL") && value !== "{origin}")
    throw Error("Invalid AWS public origin");
  return value;''')
    key_guard='''for (const [key,role] of [[env.SUPABASE_PUBLISHABLE_KEY,"anon"],[env.SUPABASE_SERVICE_ROLE_KEY,"service_role"]]) {
        if (!key || key.split(".").length !== 3) throw Error("Missing staging JWT");
        const claims = JSON.parse(Buffer.from(key.split(".")[1],"base64url").toString());
        if (claims.role !== role || "ref" in claims || /supabase[.](co|com)(?:[/:]|$)/i.test(claims.iss || ""))
          throw Error("Unexpected self-hosted key identity");
      }'''
    swap('src/lib/connector-environment.server.ts','  const stage =','\n}',f'''  if (env["APP_ENV"] !== "staging" || env["SUPABASE_URL"] !== "{origin}" ||
          env["EXPECTED_SUPABASE_REF"]) throw Error("Invalid AWS connector target");
      {key_guard}
      return "matrixkeep-aws-staging";''')
    swap('src/lib/spend-nango.server.ts','process.env["EXPECTED_SUPABASE_REF"] === "cdfpupivjjamhvmfcvry"',None,
         f'process.env["SUPABASE_URL"] === "{origin}" && process.env["NANGO_ENVIRONMENT"] === "dev"')
    # Work is already enqueued via RPC. Do not claim a task was launched.
    swap('src/lib/start-connector-worker.server.ts','  const project =','\n}', '''  connectorProject();
      if (process.env["AWS_QUEUE_MODE"] !== "scheduled") throw Error("Connector polling is disabled.");''')
    for path in ['server/email/render.mjs','src/lib/membership.functions.ts']:
        swap(path,'https://matrixkeep-staging-web-893477687403.europe-west2.run.app',None,origin)
    swap('server/email/render.mjs','https://cdfpupivjjamhvmfcvry.supabase.co',None,origin)
    for path,key,role,start,end in [
        ('scripts/migrate.mjs','DATABASE_MIGRATION_URL','mk_migrate','if (process.env.EXPECTED_SUPABASE_REF)', 'const sql = postgres'),
        ('server/email/drain.mjs','MAIL_DATABASE_URL','mk_mail','const refs =','for (const key of ["HOST"')]:
        swap(path,start,end,rf'''const target = new URL(process.env.{key});
    if (process.env.APP_ENV !== "staging" || process.env.EXPECTED_SUPABASE_REF ||
        target.hostname !== process.env.AWS_DB_HOST ||
        !/^mk-aws-stg-db\.[a-z0-9]+\.eu-west-2\.rds\.amazonaws\.com$/.test(target.hostname) ||
        target.username !== "{role}" || target.pathname !== "/matrixkeep" ||
        !["postgres:", "postgresql:"].includes(target.protocol) ||
        !["","5432"].includes(target.port) || target.search || target.hash)
      throw Error("AWS database boundary mismatch");
    ''')
    swap('scripts/migrate.mjs','ssl: "require"',None,'ssl: {rejectUnauthorized:true,servername:target.hostname}')
    swap('server/email/drain.mjs','../../supabase-db-ca.crt',None,'../../rds-ca.crt')
    swap('server/email/Dockerfile','ADD --chmod=0444','\nUSER node','COPY server/email/rds-ca.crt /app/rds-ca.crt')
    swap('Dockerfile','ENV NODE_ENV=production\nWORKDIR /app\nCOPY --from=build /app/package.json',None,
         'ENV NODE_ENV=production NODE_EXTRA_CA_CERTS=/app/rds-ca.crt\nWORKDIR /app\nCOPY server/email/rds-ca.crt /app/rds-ca.crt\nCOPY --from=build /app/package.json')
    # Readiness must assess this task, even when the ALB has no healthy targets.
    swap('server/start.mjs','createReadinessClient(process.env.SUPABASE_URL,',None,'createReadinessClient("http://127.0.0.1:8081",')
    swap('server/environment.mjs','const required = [',None,'''if (env.STRIPE_SECRET_KEY && !/^(sk|rk)_test_/.test(env.STRIPE_SECRET_KEY))
        throw Error("Live billing key forbidden");
      '''+key_guard+'''
      const required = [''')
    # Keep migrations and worker binaries inside the AWS build directory.
    from finops import build
    import shutil
    here=Path(__file__).parent
    (out/'scripts/aws-finops.sql').write_text(build(out/'deploy'))
    shutil.copyfile(here/'tick.mjs',out/'scripts/tick.mjs')
    shutil.copyfile(here/'connector-runtime.cjs',out/'scripts/connector-runtime.cjs')
    with (out/'.dockerignore').open('a') as fp:fp.write('\n!scripts/aws-finops.sql\n!scripts/tick.mjs\n!scripts/connector-runtime.cjs\n')
    swap('Dockerfile','COPY --from=build /app/scripts/configure-connector-cron.mjs ./scripts/configure-connector-cron.mjs',None,
         'COPY --from=build /app/scripts/aws-finops.sql ./scripts/aws-finops.sql\nCOPY --from=build /app/scripts/tick.mjs ./scripts/tick.mjs')
    # Ship connector runtime dependencies without the builder, source tree or compiler.
    swap('Dockerfile','FROM build AS connector-worker','FROM build AS staging-qa','''FROM migrator AS tick
CMD ["node","scripts/tick.mjs"]

FROM build AS connector-compile
RUN ./node_modules/.bin/esbuild scripts/connector-worker.ts --bundle --platform=node --format=esm --packages=external --metafile=/app/connector.json --outfile=/app/connector-worker.mjs
RUN node scripts/connector-runtime.cjs

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS connector-worker
RUN apt-get update && apt-get install --no-install-recommends -y poppler-utils mupdf-tools && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY --from=connector-compile /production/node_modules ./node_modules
COPY --from=connector-compile /app/connector-worker.mjs ./connector-worker.mjs
COPY --from=connector-compile /app/package.json ./package.json
USER node
RUN node --check connector-worker.mjs
CMD ["node","connector-worker.mjs"]

''')
    swap('scripts/migrate.mjs','  await db.dialect.migrate(migrations, db.session, config);',None,'''  await db.dialect.migrate(migrations, db.session, config);
      const {readFileSync} = await import("node:fs");
      const extra = readFileSync(new URL("./aws-finops.sql",import.meta.url),"utf8");
      const fingerprint = createHash("sha256").update(extra).digest("hex");
      await sql.begin(async tx=>{
        await tx`create table if not exists drizzle.mk_aws_extensions (name text primary key, digest text not null)`;
        const [prior]=await tx`select digest from drizzle.mk_aws_extensions where name='finops-1'`;
        if(prior && prior.digest!==fingerprint)throw Error("Unreviewed schema drift");
        if(!prior){
          await tx.unsafe(extra,[],{prepare:false});
          await tx`insert into drizzle.mk_aws_extensions values ('finops-1',${fingerprint})`;
        }
      });''')
    swap('src/lib/speech-facts.ts','  // A Malayalam-script clause',None,r'''  // Prefer matching native script and translation evidence for a short mixed clause.
      if (/\p{Script=Malayalam}/u.test(original) && /^ml(?:[-_]|$)/i.test(translatedFrom))
        return "ml";
      // A Malayalam-script clause''')
    swap('src/lib/speech.functions.ts','languages: hints,',None,'languages: [...new Set([locale, ...hints])],')
    # Preserve the pinned builder. Node runtime stages use the same maintained
    # major, with explicit musl compatibility and document processing tools.
    node='node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f'
    prior='node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54'
    for role in ('runtime','connector-worker','migrator'):
        swap('Dockerfile',f'FROM {prior} AS {role}',None,f'FROM {node} AS {role}')
    pdf='RUN apt-get update && apt-get install --no-install-recommends -y poppler-utils mupdf-tools && rm -rf /var/lib/apt/lists/*'
    d=out/'Dockerfile'
    source=d.read_text()
    if source.count(pdf)!=2: raise ValueError('PDF build drift')
    d.write_text(source.replace(pdf,'RUN apk add --no-cache ca-certificates gcompat poppler-utils mupdf-tools'))
    swap('server/email/Dockerfile','FROM '+prior,None,'FROM '+node)
    swap('server/email/Dockerfile','RUN apt-get update','\nCOPY package-lock','RUN apk add --no-cache python3 ca-certificates')
if __name__=='__main__':
    out=Path(sys.argv[1]).resolve()
    if out.is_relative_to(root): raise ValueError('Use an external, empty build path')
    out.mkdir(mode=0o700)
    with subprocess.Popen(['git','-C',root,'archive',base],stdout=subprocess.PIPE) as p:
        with tarfile.open(fileobj=p.stdout,mode='r|') as tar: tar.extractall(out,filter='data')
        if p.wait(): raise SystemExit('archive failed')
    adapt(out)
