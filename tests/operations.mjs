// Checks for the manual operations tables (admin page): only the team can
// use them, the database keeps job rules and history by itself.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
let passed = 0;
const ok = (name) => { passed += 1; console.log(`PASS  ${name}`); };

try {
  await db.exec(`
    create role anon nologin; create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, phone text, phone_confirmed_at timestamptz,
      email text, raw_user_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated, service_role;
    -- Like Supabase's auth.jwt(): the sign-in's claims, including "aal"
    -- (aal2 = signed in with a second step, such as an authenticator app).
    create function auth.jwt() returns jsonb language sql stable as
      $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    grant execute on function auth.uid() to anon, authenticated;
    grant execute on function auth.jwt() to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  `);
  const dir = new URL('../supabase/', import.meta.url);
  for (const file of fs.readdirSync(new URL('migrations/', dir)).sort()) {
    if (file === '20261027000000_booking_flow.sql') await db.exec(fs.readFileSync(new URL('seed.sql', dir), 'utf8'));
    await db.exec(fs.readFileSync(new URL(`migrations/${file}`, dir), 'utf8'));
  }

  const admin = 'bbbbbbbb-0000-0000-0000-000000000002';
  const customer = 'aaaaaaaa-0000-0000-0000-000000000001';
  await db.exec(`insert into auth.users (id, email) values
    ('${admin}', 'admin@example.test'), ('${customer}', 'customer@example.test');
    update profiles set role = 'admin' where id = '${admin}';`);
  const as = (user, sql, params = []) => db.transaction(async (tx) => {
    if (user) {
      await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [user]);
      await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: user, aal: 'aal2' })]);
    }
    await tx.exec(`set local role ${user ? 'authenticated' : 'anon'}`);
    return (await tx.query(sql, params)).rows;
  });
  const fails = (promise, pattern) => assert.rejects(promise, pattern);

  // Clients: phone numbers cleaned, landlines kept.
  const [hotel] = await as(admin, `insert into ops_clients (name, kind, contact_name, phone, area)
    values ('  Hotel Green Park ', 'hotel', 'Manager Hari', '98 1234 5678', 'Sauraha') returning *`);
  assert.equal(hotel.name, 'Hotel Green Park');
  assert.equal(hotel.phone, '+9779812345678');
  assert.equal(hotel.created_by, admin);
  const [cafe] = await as(admin, `insert into ops_clients (name, kind, phone) values ('River Cafe', 'restaurant', '056-580123') returning phone`);
  assert.equal(cafe.phone, '056-580123');
  ok('team adds clients; mobiles cleaned, landlines kept');

  // Workers: a professional with no app account, with a trade.
  const plumber = (await db.query("select id from services where slug = 'plumber'")).rows[0].id;
  const [worker] = await as(admin, `insert into professionals (full_name, phone, area, verification_status)
    values ('Ram Mahato', '+9779800000011', 'Sauraha', 'verified') returning id, user_id`);
  assert.equal(worker.user_id, null);
  await as(admin, 'insert into professional_services values ($1, $2)', [worker.id, plumber]);
  ok('team adds a worker who has no app account');

  // Jobs: created with history; picking a worker assigns it.
  const [job] = await as(admin, `insert into ops_jobs (client_id, service_id, problem, location, urgency)
    values ($1, $2, 'Bathroom tap leaking', 'Room 204', 'today') returning *`, [hotel.id, plumber]);
  assert.equal(job.status, 'new');
  assert.ok(job.job_number >= 1);
  await fails(as(admin, "update ops_jobs set status = 'done' where id = $1", [job.id]), /Pick a worker/);
  const [assigned] = await as(admin, 'update ops_jobs set professional_id = $2 where id = $1 returning *', [job.id, worker.id]);
  assert.equal(assigned.status, 'assigned');
  assert.ok(assigned.assigned_at);
  ok('a job starts new; choosing a worker assigns it; no "done" without a worker');

  // Money: our share worked out; payment status follows money received.
  await fails(as(admin, 'update ops_jobs set final_price = 1000, worker_share = 1200 where id = $1', [job.id]), /check constraint/);
  const [priced] = await as(admin, `update ops_jobs set status = 'done', final_price = 1500, worker_share = 1200,
    amount_received = 500, paid_via = 'cash', collected_by = 'worker' where id = $1 returning *`, [job.id]);
  assert.equal(Number(priced.our_share), 300);
  assert.equal(priced.payment_status, 'part_paid');
  assert.ok(priced.done_at);
  const [paid] = await as(admin, 'update ops_jobs set amount_received = 1500 where id = $1 returning payment_status', [job.id]);
  assert.equal(paid.payment_status, 'paid');
  ok('our share = price minus worker share; payment status follows the money');

  // Removing the worker before work starts sends the job back to new.
  const [second] = await as(admin, `insert into ops_jobs (client_id, problem, professional_id)
    values ($1, 'Fan not working', $2) returning status`, [hotel.id, worker.id]);
  assert.equal(second.status, 'assigned');
  const [back] = await as(admin, `update ops_jobs set professional_id = null where problem = 'Fan not working' returning status`);
  assert.equal(back.status, 'new');
  await fails(as(admin, "update ops_jobs set status = 'cancelled' where problem = 'Fan not working'"), /why the job was cancelled/);
  ok('removing the worker returns the job to new; cancelling needs a reason');

  // History is written automatically and cannot be edited.
  const events = await as(admin, 'select kind, note from ops_job_events where job_id = $1 order by id', [job.id]);
  // Since the 6 Dec 2026 security fix (HMA-01) price, worker share and
  // collector changes are part of the history as well.
  assert.deepEqual(events.map((e) => e.kind), ['created', 'worker', 'status', 'status', 'change', 'payment', 'payment']);
  assert.ok(events.some((e) => e.note === 'Price not set → Rs 1500; Worker share not set → Rs 1200; Collected by not set → worker'));
  assert.ok(events.some((e) => e.note === 'Received Rs 1500 by cash'));
  await as(admin, "insert into ops_job_events (job_id, kind, note) values ($1, 'note', 'Called Ram, he is on the way')", [job.id]);
  await fails(as(admin, "insert into ops_job_events (job_id, kind, note) values ($1, 'payment', 'fake')", [job.id]), /row-level security/);
  await as(admin, "update ops_job_events set note = 'changed' where job_id = $1", [job.id]).then(
    () => assert.fail('history edit should be refused'), (e) => assert.match(String(e), /permission denied/));
  ok('history is automatic; team can add notes but not fake or edit entries');

  // Nobody outside the team sees or changes anything.
  for (const table of ['ops_clients', 'ops_jobs', 'ops_job_events']) {
    assert.equal((await as(customer, `select * from ${table}`)).length, 0);
    await fails(as(null, `select * from ${table}`), /permission denied/);
  }
  await fails(as(customer, "insert into ops_clients (name) values ('Fake hotel')"), /row-level security/);
  assert.equal((await as(customer, "update ops_jobs set final_price = 1 returning id")).length, 0);
  ok('customers and strangers can neither see nor change operations data');

  console.log(`\nALL ${passed} OPERATIONS CHECKS PASSED`);
} catch (error) {
  console.error('FAIL', error);
  process.exitCode = 1;
} finally {
  await db.close();
}
