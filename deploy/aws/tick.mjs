import postgres from "postgres";
async function run() {
  const uri = new URL(process.env.TICK_DATABASE_URL);
  if (process.env.APP_ENV!=="staging" || uri.username!=="mk_tick" ||
      uri.hostname!==process.env.AWS_DB_HOST || uri.pathname!=="/matrixkeep" ||
      !/^mk-aws-stg-db\.[a-z0-9]+\.eu-west-2\.rds\.amazonaws\.com$/.test(uri.hostname) ||
      !["postgresql:","postgres:"].includes(uri.protocol) || !["","5432"].includes(uri.port) ||
      uri.search || uri.hash) throw Error();
  const db=postgres(uri.href,{max:1,connect_timeout:8,ssl:{rejectUnauthorized:true,servername:uri.hostname}});
  try {
    if (process.argv[2] === "retention") { await db`select mk_worker.retain_once()`; return; }
    if (process.argv.length !== 2) throw Error();
    const [{token}]=await db`select mk_worker.next_finops_tick() as token`;
    if(!token)return;
    const r=await fetch("https://aws-staging.matrixkeep.com/api/internal/spend-events",{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(95000),
      headers:{"X-Finops-Tick":token,"Content-Type":"application/json"},body:"{}"
    });
    if(!r.ok)throw Error();
    const {attempts,completed}=await r.json();
    if(!Number.isInteger(attempts)||attempts!==completed)throw Error();
  } finally {await db.end({timeout:5});}
}
run().catch(()=>{console.error("Staging FinOps dispatch failed");process.exitCode=1;});
