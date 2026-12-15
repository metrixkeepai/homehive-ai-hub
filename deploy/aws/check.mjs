import assert from 'node:assert/strict';
import {readFileSync, mkdtempSync, rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {numericEntities, speechLocale,translationRisk} from '../../src/lib/speech-facts.ts';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const tmp=mkdtempSync(tmpdir()+'/mk-');
try {
 const dir=tmp+'/src';
 execFileSync('python3',['overlay.py',dir]);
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
 const baseline=JSON.parse(readFileSync('baseline.json'));
 assert.equal(baseline.revision.digest,baseline.revision.containers[0].image);
 assert.equal(baseline.service.traffic[0].revisionName,baseline.revision.revision);
 assert.equal(baseline.jobs.length,14);
 assert.equal(baseline.service.traffic[0].percent,100);
 const tf=['tasks','schedule','foundation'].map(n=>readFileSync(n+'.tf','utf8')).join('\n');
 assert.doesNotMatch(tf,/matrixkeep-finops-staging|AdministratorAccess|publicly_accessible\s*=\s*true|aws_s3_object/);
 for (const expected of ['desired_count = 0','state = "DISABLED"','block_public_policy = true','deletion_protection = true','rds.force_ssl','use_lockfile = true']) assert.ok(tf.replace(/ +/g," ").includes(expected));
 for(const [lang,phrase,money] of [
   ['en','Sain bought Bosch AB-42','120.50'],['ml','സൈൻ വാങ്ങിയ Bosch AB-42','120.50'],
   ['hi','सैन ने Bosch AB-42 खरीदा','१२०.५०'],['ta','சைன் வாங்கிய Bosch AB-42','120.50'],
   ['ar','اشترى ساين Bosch AB-42','١٢٠٫٥٠'],['fr','Sain a acheté Bosch AB-42','120,50'],
   ['es','Sain compró Bosch AB-42','120,50'],['de','Sain kaufte Bosch AB-42','120,50'],
   ['ml','ഞാൻ bought Bosch AB-42','120.50']]){
    const mixed=phrase.startsWith('ഞാൻ');
    const original=phrase+' £'+money;
    assert.equal(speechLocale(original,[mixed?'en':lang],lang),mixed?'en':lang); // Short Malayalam clause currently follows acoustic hint.
    if(mixed) assert.equal(speechLocale('ഞാൻ വാങ്ങിയത് Bosch AB-42',['en'],'ml'),'ml');
    assert.deepEqual(numericEntities(original,lang),numericEntities('Sain bought Bosch AB-42 £120.50'));
    assert.ok(translationRisk(original,'Sain bought Bosch AB-42 £130.50',lang));
 }
 console.log('PASS isolated overlay, guards, snapshot, static checks and 9 text fixtures. No audio or cloud calls.');
} finally {rmSync(tmp,{recursive:true,force:true});}
