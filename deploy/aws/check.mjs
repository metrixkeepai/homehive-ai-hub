import assert from 'node:assert/strict';
import {readFileSync, mkdtempSync, rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';

process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const tmp=mkdtempSync(tmpdir()+'/mk-');
try {
 const dir=tmp+'/src';
 if(process.argv.includes('--source-test')){
   execFileSync('python3',['-c',`import shutil,sys
from pathlib import Path
from overlay import adapt,root
out=Path(sys.argv[1])
shutil.copytree(root,out,ignore=shutil.ignore_patterns('.git','.terraform','node_modules','.env*','*.pem','*.key','*.tfstate*'))
adapt(out)`,dir]);
 }else execFileSync('python3',['overlay.py',dir]);
 const {numericEntities,speechLocale,translationRisk}=await import(dir+'/src/lib/speech-facts.ts');
 const {authTemplate,renderEmail}=await import(dir+'/server/email/render.mjs');
 const {seraIntent}=await import(dir+'/server/sera-intent.ts');
 assert.equal(seraIntent('show my vehicles').section,'vehicles');
 for(const kind of ['confirmation','recovery','invite']){
   const message=authTemplate(kind,'staging');
   assert.match(message.html,/ConfirmationURL/);
   assert.doesNotMatch(message.html,/run\.app|supabase\.co/);
 }
 const msg=renderEmail('welcome',{first_name:'QA'},'staging');
 assert.ok(msg.text.includes('https://aws-staging.matrixkeep.com/app'));
 assert.doesNotMatch(readFileSync(dir+'/scripts/aws-finops.sql','utf8'),/run\.app|cron\.schedule|net\.http/);

 for(const file of ['server/email/drain.mjs','scripts/migrate.mjs','src/lib/connector-environment.server.ts','src/lib/start-connector-worker.server.ts','src/lib/spend-nango.server.ts','src/lib/membership.functions.ts'])
   execFileSync(process.execPath,['--check',dir+'/'+file]);
 const {validateEnvironment}=await import(dir+'/server/environment.mjs');
 const {connectorProject}=await import(dir+'/src/lib/connector-environment.server.ts');
 const host='https://aws-staging.matrixkeep.com';
 const fixture=role=>'x.'+Buffer.from(JSON.stringify({role})).toString('base64url')+'.x';
 const env={APP_ENV:'staging',APP_ORIGIN:host,VITE_APP_ORIGIN:host,SUPABASE_URL:host,VITE_SUPABASE_URL:host,NANGO_ENVIRONMENT:'dev',SUPABASE_PUBLISHABLE_KEY:fixture('anon'),SUPABASE_SERVICE_ROLE_KEY:fixture('service_role'),PAYMENTS_ENABLED:'false',STRIPE_ENVIRONMENT:'sandbox'};
 validateEnvironment(env);
 assert.equal(connectorProject(env),'matrixkeep-aws-staging');
 for (const override of [{STRIPE_SECRET_KEY:'sk_live_fixture'},{SUPABASE_PUBLISHABLE_KEY:fixture('service_role')},{APP_ENV:'production'},{SUPABASE_URL:'https://x.supabase.co'},{VITE_SUPABASE_URL:'https://x.supabase.co'},{STRIPE_ENVIRONMENT:'live'},{APP_ORIGIN:'https://matrixkeep.com'},{NANGO_ENVIRONMENT:'prod'},{EXPECTED_SUPABASE_REF:'x'}])
   assert.throws(()=>validateEnvironment({...env,...override}));
 assert.throws(()=>connectorProject({...env,APP_ENV:'production'}));
 for (const [name,role] of [['SUPABASE_PUBLISHABLE_KEY','anon'],['SUPABASE_SERVICE_ROLE_KEY','service_role']]){
   for(const hosted of [{ref:'oldproject'},{iss:'https://oldproject.supabase.co/auth/v1'}]){
     const token='x.'+Buffer.from(JSON.stringify({role,...hosted})).toString('base64url')+'.x';
     const invalid={...env,[name]:token};
     assert.throws(()=>validateEnvironment(invalid),/self-hosted key identity/);
     assert.throws(()=>connectorProject(invalid),/self-hosted key identity/);
   }
 }
 const {publicSetting}=await import(dir+'/src/lib/public-config.ts');
 assert.doesNotMatch(readFileSync(dir+'/src/lib/public-config.ts','utf8'),/import\.meta\.env/);
 try {
   globalThis.window={};
   assert.throws(()=>publicSetting('VITE_SUPABASE_URL'),/Invalid AWS public origin/);
   globalThis.window.__MATRIXKEEP_PUBLIC__={VITE_SUPABASE_URL:'https://oldproject.supabase.co'};
   assert.throws(()=>publicSetting('VITE_SUPABASE_URL'),/Invalid AWS public origin/);
   globalThis.window.__MATRIXKEEP_PUBLIC__.VITE_SUPABASE_URL=host;
   assert.equal(publicSetting('VITE_SUPABASE_URL'),host);
 } finally {delete globalThis.window}
 const baseline=JSON.parse(readFileSync('baseline.json'));
 assert.equal(baseline.revision.digest,baseline.revision.containers[0].image);
 assert.equal(baseline.service.traffic[0].revisionName,baseline.revision.revision);
 assert.equal(baseline.jobs.length,14);
 assert.equal(baseline.service.traffic[0].percent,100);
 const tf=['tasks','schedule','foundation'].map(n=>readFileSync(n+'.tf','utf8')).join('\n');
 assert.doesNotMatch(tf,/matrixkeep-finops-staging|AdministratorAccess|publicly_accessible\s*=\s*true|aws_s3_object/);
 for (const expected of ['desired_count = local.serving ? 1 : 0','block_public_policy = true','deletion_protection = true','rds.force_ssl','use_lockfile = true']) assert.ok(tf.replace(/ +/g," ").includes(expected));
 for(const [lang,phrase,money] of [
   ['en','Sain bought Bosch AB-42','120.50'],['ml','സൈൻ വാങ്ങിയ Bosch AB-42','120.50'],
   ['hi','सैन ने Bosch AB-42 खरीदा','१२०.५०'],['ta','சைன் வாங்கிய Bosch AB-42','120.50'],
   ['ar','اشترى ساين Bosch AB-42','١٢٠٫٥٠'],['fr','Sain a acheté Bosch AB-42','120,50'],
   ['es','Sain compró Bosch AB-42','120,50'],['de','Sain kaufte Bosch AB-42','120,50'],
   ['ml','ഞാൻ bought Bosch AB-42','120.50']]){
    const mixed=phrase.startsWith('ഞാൻ');
    const original=phrase+' £'+money;
    assert.equal(speechLocale(original,[mixed?'en':lang],lang),lang);
    if(mixed) assert.equal(speechLocale('ഞാൻ വാങ്ങിയത് Bosch AB-42',['en'],'ml'),'ml');
    assert.deepEqual(numericEntities(original,lang),numericEntities('Sain bought Bosch AB-42 £120.50'));
    assert.ok(translationRisk(original,'Sain bought Bosch AB-42 £130.50',lang));
 }
 console.log('PASS isolated overlay, guards, snapshot, static checks and 9 text fixtures. No audio or cloud calls.');
} finally {rmSync(tmp,{recursive:true,force:true});}
