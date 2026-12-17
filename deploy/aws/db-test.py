"""Run the real migration and RLS suite with the extra AWS financial schema in PGlite."""
from pathlib import Path
from tempfile import TemporaryDirectory
from finops import build
import subprocess
root=Path(__file__).resolve().parents[2]
tests=root/'tests/database'
base=(tests/'authorization.test.mjs').read_text()
base=''.join(l for l in base.splitlines(True) if 'CREATE FUNCTION auth.uid()' not in l and 'CREATE FUNCTION auth.role()' not in l)
base=base.replace('  const dir = new URL', '''  await db.exec(await readFile(new URL('./claims.sql',import.meta.url),'utf8'));
  const dir = new URL''')
insert=base.index('  await db.query(\n    `INSERT INTO auth.users')
with TemporaryDirectory(dir=tests) as tmp:
    # Preserve the original suite's relative import and DB migration URLs.
    suite=Path(tmp)/'aws.test.mjs'
    sql=Path(tmp)/'aws.sql'
    (Path(tmp)/'claims.sql').write_text(Path(__file__).with_name('claims.sql').read_text())
    sql.write_text(build(root/'deploy'))
    extra="""  await db.exec('CREATE ROLE mk_tick NOLOGIN');
  await db.exec(await readFile(new URL('./aws.sql',import.meta.url),'utf8'));
"""
    suite.write_text((base[:insert]+extra+base[insert:]).replace('../../scripts/','../../../scripts/').replace('../../drizzle/','../../../drizzle/')+"""
test('retention is atomic and manual poll cannot claim periodic work',async()=>{
 await db.transaction(async tx=>{
   await tx.exec('set local role mk_tick');
   for(const expected of [true,false]) assert.equal((await tx.query('select mk_worker.retain_once() as ran')).rows[0].ran,expected);
 });
 const [p]=(await db.query(`select has_function_privilege('authenticated','mk_worker.retain_once()','execute') client,
 has_function_privilege('authenticated','public.claim_manual_connector_check()','execute') manual,
 pg_get_functiondef('public.claim_manual_connector_check()'::regprocedure) body`)).rows;
 assert.equal(p.client,false); assert.equal(p.manual,false);
 assert.ok(p.body.includes('AND k.requested ORDER BY') && p.body.includes('SKIP LOCKED'));
});
test('PostgREST JSON claims scope a tenant and expire on commit',async()=>{
 await db.transaction(async tx=>{
   await tx.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:a,role:'authenticated'})]);
   await tx.exec("set local role authenticated");
   const result=await tx.query("select auth.uid() as id, auth.role() as role");
   assert.deepEqual(result.rows[0],{id:a,role:'authenticated'});
   assert.equal((await tx.query('select id from public.home_items where id=$1',[item])).rows.length,0);
 });
 assert.equal((await db.query('select auth.uid() as id')).rows[0].id,null);
});
test('AWS FinOps has isolated tables, a restricted tick and no GCP callbacks',async()=>{
 const r=await db.query("select relname,relrowsecurity from pg_class where relnamespace='public'::regnamespace and relname like 'finops_%' and relkind='r'");
 assert.ok(r.rows.length>=8);
 for (const row of r.rows) assert.equal(row.relrowsecurity,true,row.relname);
 const {rows:[p]}=await db.query(`select
 has_function_privilege('authenticated','mk_worker.next_finops_tick()','execute') as client,
 has_function_privilege('mk_tick','mk_worker.next_finops_tick()','execute') as worker,
 has_table_privilege('mk_tick','public.finops_rows','select') as ledger,
 to_regprocedure('public.finops_dispatch()') as legacy`);
 assert.deepEqual(p,{client:false,worker:true,ledger:false,legacy:null});
 assert.equal((await db.query('select mk_worker.next_finops_tick() as n')).rows[0].n,null);
 await assert.rejects(asUser(a,'select * from public.finops_rows'));
});
""")
    raise SystemExit(subprocess.call(['node','--test',suite,Path(__file__).with_name('queue-test.mjs')],cwd=root))
