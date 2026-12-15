"""Run the real migration and RLS suite with the extra AWS financial schema in PGlite."""
from pathlib import Path
from tempfile import TemporaryDirectory
from finops import build
import subprocess
root=Path(__file__).resolve().parents[2]
tests=root/'tests/database'
base=(tests/'authorization.test.mjs').read_text()
insert=base.index('  await db.query(\n    `INSERT INTO auth.users')
with TemporaryDirectory(dir=tests) as tmp:
    # Preserve the original suite's relative import and DB migration URLs.
    suite=Path(tmp)/'aws.test.mjs'
    sql=Path(tmp)/'aws.sql'
    sql.write_text(build(root/'deploy'))
    extra="""  await db.exec('CREATE ROLE mk_tick NOLOGIN');
  await db.exec(await readFile(new URL('./aws.sql',import.meta.url),'utf8'));
"""
    suite.write_text((base[:insert]+extra+base[insert:]).replace('../../scripts/','../../../scripts/').replace('../../drizzle/','../../../drizzle/')+"""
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
    raise SystemExit(subprocess.call(['node','--test',suite],cwd=root))
