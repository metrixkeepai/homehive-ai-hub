// Offline contract only. No access to a live database or SMTP.
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('AWS sweeper respects the staging reminder claim key and changed occurrence', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE mk_dispatch;
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE SCHEMA mk_worker;
    CREATE SCHEMA matrixkeep_mail;
    CREATE TABLE matrixkeep_mail.membership_queue (id int);
    CREATE TABLE matrixkeep_mail.messages (id int);
    CREATE TABLE matrixkeep_mail.due_reminders (kind text, source_id text, due text);
    CREATE TABLE matrixkeep_mail.delivery (delivery_key text PRIMARY KEY, state text);
    CREATE TABLE public.connector_checks (user_id uuid, provider text, requested boolean, leased_until timestamptz);
    CREATE TABLE public.app_user_connections (user_id uuid, connector_id text, reconnect_required boolean);
  `);
  await db.exec(await readFile(new URL('./queue_sweep.sql', import.meta.url), 'utf8'));
  const queues = async () => (await db.query('select queue from mk_worker.ready_queues()')).rows.map(r=>r.queue);
  assert.deepEqual(await queues(), []);
  const source = 'a, "quoted" asset', due = '2026-12-17';
  await db.query("insert into matrixkeep_mail.due_reminders values ('warranty',$1,$2)", [source,due]);
  assert.deepEqual(await queues(), ['mail']);
  const key = createHash('sha256').update(JSON.stringify(['staging','warranty',source+':'+due,source])).digest('hex');
  await db.query("insert into matrixkeep_mail.delivery values ($1,'sent')", [key]);
  assert.deepEqual(await queues(), []);
  await db.exec("update matrixkeep_mail.delivery set state='uncertain'");
  assert.deepEqual(await queues(), []);
  await db.exec("update matrixkeep_mail.due_reminders set due='2026-12-18'");
  assert.deepEqual(await queues(), ['mail']);
  await db.exec("truncate matrixkeep_mail.due_reminders; insert into matrixkeep_mail.membership_queue values(1)");
  assert.deepEqual(await queues(), ['mail']);
});
