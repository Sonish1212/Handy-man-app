// Regression checks for the customer and Pro app findings of the 6 December
// 2026 security audits:
//   HMA-07  one payment transaction ID can't be claimed for two bookings
//   HMA-08  on jobs without a fixed price, the customer approves the price
//   HMA-13  document storage takes only the four expected photos
//   I-1     the app's roles have no TRUNCATE, TRIGGER or REFERENCES rights
//   I-2     start codes come from a cryptographic random source
// Local test database only, made-up data.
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
    grant execute on function auth.uid() to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;

    -- A small stand-in for Supabase Storage: the two tables and the helper
    -- the storage rules use. Uploads are rows in storage.objects.
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean,
      file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
    create function storage.foldername(name text) returns text[] language sql immutable as
      $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
    alter table storage.objects enable row level security;
    grant usage on schema storage to authenticated;
    grant select, insert, update on storage.objects to authenticated;
  `);
  const dir = new URL('../supabase/', import.meta.url);
  for (const file of fs.readdirSync(new URL('migrations/', dir)).sort()) {
    if (file === '20261027000000_booking_flow.sql') await db.exec(fs.readFileSync(new URL('seed.sql', dir), 'utf8'));
    await db.exec(fs.readFileSync(new URL(`migrations/${file}`, dir), 'utf8'));
  }

  const customer = 'aaaaaaaa-0000-0000-0000-000000000001';
  const customer2 = 'aaaaaaaa-0000-0000-0000-000000000002';
  const admin = 'bbbbbbbb-0000-0000-0000-000000000002';
  const worker = 'cccccccc-0000-0000-0000-000000000003';
  await db.exec(`insert into auth.users (id, email) values
    ('${customer}', 'customer@example.test'), ('${customer2}', 'customer2@example.test'),
    ('${admin}', 'admin@example.test'), ('${worker}', 'worker@example.test');
    update profiles set role = 'admin' where id = '${admin}';
    update booking_settings set slot_capacity = 10;`);
  const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
  const as = (user, sql, params = []) => db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [user]);
    await tx.exec('set local role authenticated');
    return (await tx.query(sql, params)).rows;
  });
  const fails = (promise, pattern) => assert.rejects(promise, pattern);

  const task = await one(`select t.id, t.service_id from service_tasks t join services s on s.id = t.service_id
    where s.slug = 'plumber' and t.slug = 'tap-repair'`);
  await db.query('update service_tasks set price = 480 where id = $1', [task.id]);
  const addressOf = async (who) => (await one(`insert into addresses (customer_id, area, landmark)
    values ($1, 'Baneshwor', 'Test landmark') returning id`, [who])).id;
  const addresses = { [customer]: await addressOf(customer), [customer2]: await addressOf(customer2) };
  const pro = await one(`insert into professionals (user_id, full_name, phone, area, verification_status)
    values ($1, 'Test worker', '+9779811111111', 'Baneshwor', 'verified') returning id`, [worker]);
  await db.query('insert into professional_services values ($1, $2)', [pro.id, task.service_id]);
  let made = 0;
  const book = async (who = customer) => {
    // Spread over the next few days and hours (bookings can't be far ahead).
    const [day, hour] = [1 + (made % 4), 10 + 2 * Math.floor(made / 4)];
    made += 1;
    const slot = (await one(`select ((date_trunc('day', now() at time zone 'Asia/Kathmandu')
      + make_interval(days => $1, hours => $2)) at time zone 'Asia/Kathmandu') as value`, [day, hour])).value;
    return (await as(who, 'select * from create_booking($1, $2, $3, false, null, $4)', [task.id, addresses[who], slot, '98 0000 0001']))[0];
  };
  const pay = (who, bookingId, ref, method = 'esewa') =>
    as(who, 'select * from submit_advance_payment($1, $2::payment_method, $3)', [bookingId, method, ref]);

  // ------------------------------------------------------------------ HMA-07
  const a = await book();
  const b = await book();
  const c = await book(customer2);
  const [deposit] = await pay(customer, a.id, 'SAMEREF1');
  await pay(customer, a.id, 'SAMEREF1');   // a retry on the same booking is fine
  await fails(pay(customer, b.id, 'SAMEREF1'), /already given for another booking/);
  await fails(pay(customer, b.id, ' sameref1 '), /already given for another booking/);
  await fails(pay(customer2, c.id, 'SAMEREF1'), /already given for another booking/);
  assert.equal((await one("select count(*)::int n from payments where upper(provider_reference) = 'SAMEREF1'")).n, 1);
  await pay(customer, b.id, 'SAMEREF1', 'khalti');   // another provider's ID space
  await pay(customer2, c.id, 'OTHERREF2');
  ok('HMA-07: a transaction ID already given for another booking is refused (any spacing or case, any customer)');

  // The same rule for an online balance paid at the end of a job.
  await as(admin, 'select * from review_payment($1, true)', [deposit.id]);
  await as(admin, 'select * from assign_professional($1, $2)', [a.id, pro.id]);
  await as(worker, 'select mark_on_the_way($1)', [a.id]);
  const codeA = (await one('select start_code from bookings where id = $1', [a.id])).start_code;
  assert.equal((await as(worker, 'select start_job($1, $2) v', [a.id, codeA]))[0].v, 'started');
  await fails(as(worker, "select * from complete_job($1, null, 'esewa', 'OTHERREF2')", [a.id]), /already given for another booking/);
  await as(worker, "select * from complete_job($1, null, 'esewa', 'BALANCE77')", [a.id]);
  assert.equal((await one('select status from bookings where id = $1', [a.id])).status, 'completed');
  ok('HMA-07: an online balance with a transaction ID used on another booking is refused too');

  // ------------------------------------------------------------------ HMA-08
  // A "visit and quote" job: no price when booked.
  const startNoPriceJob = async (who = customer, ref) => {
    const bk = await book(who);
    await db.query('update bookings set price = null where id = $1', [bk.id]);
    const [dep] = await pay(who, bk.id, ref);
    await as(admin, 'select * from review_payment($1, true)', [dep.id]);
    await as(admin, 'select * from assign_professional($1, $2)', [bk.id, pro.id]);
    await as(worker, 'select mark_on_the_way($1)', [bk.id]);
    const code = (await one('select start_code from bookings where id = $1', [bk.id])).start_code;
    await as(worker, 'select start_job($1, $2)', [bk.id, code]);
    return bk.id;
  };
  const q = await startNoPriceJob(customer, 'QUOTEJOB1');
  const [sent] = await as(worker, "select * from complete_job($1, 900, 'cash', null)", [q]);
  assert.equal(sent.status, 'in_progress');
  assert.equal((await one('select price from bookings where id = $1', [q])).price, null);
  const ask = await one('select id, description, amount, status, is_work_price from extra_parts where booking_id = $1', [q]);
  assert.deepEqual({ ...ask, id: undefined, amount: Number(ask.amount) },
    { id: undefined, description: 'Price for the work', amount: 900, status: 'pending', is_work_price: true });
  await fails(as(worker, "select * from complete_job($1, 900, 'cash', null)", [q]), /not approved the price yet/);
  await fails(as(worker, "select * from complete_job($1, 5000, 'cash', null)", [q]), /not approved the price yet/);
  const jobView = (await as(worker, 'select extra_parts from my_jobs() where booking_id = $1', [q]))[0].extra_parts;
  assert.equal(jobView[0].is_work_price, true);
  ok('HMA-08: on a job with no fixed price, the professional\'s price goes to the customer first; the job stays open');

  await fails(as(worker, 'select * from decide_extra_part($1, true)', [ask.id]), /not found/);
  await as(customer, 'select * from decide_extra_part($1, true)', [ask.id]);
  const [done] = await as(worker, "select * from complete_job($1, null, 'cash', null)", [q]);
  assert.equal(done.status, 'completed');
  assert.equal(Number(done.price), 900);
  const commissionPercent = Number((await one('select commission_percent from booking_settings')).commission_percent);
  assert.equal(Number(done.commission_amount), Math.round(900 * commissionPercent) / 100);
  assert.equal((await one('select count(*)::int n from extra_parts where booking_id = $1', [q])).n, 0);
  const paid = Number((await one("select sum(amount) s from payments where booking_id = $1 and status = 'paid'", [q])).s);
  assert.equal(paid, 900);
  const notes = (await db.query('select note from booking_events where booking_id = $1 and note is not null order by created_at', [q])).rows.map((r) => r.note);
  assert.ok(notes.includes('Professional asked the customer to approve the price: Rs 900.00'));
  assert.ok(notes.includes('Customer approved the price: Rs 900.00'));
  ok('HMA-08: after the customer approves, the job closes at that price; the bill, commission and history are right');

  // The customer can say no; the professional then sends a new price.
  const q2 = await startNoPriceJob(customer, 'QUOTEJOB2');
  await as(worker, "select * from complete_job($1, 3000, 'cash', null)", [q2]);
  const ask2 = await one('select id from extra_parts where booking_id = $1 and is_work_price', [q2]);
  await as(customer, 'select * from decide_extra_part($1, false)', [ask2.id]);
  assert.equal((await as(worker, "select * from complete_job($1, 2500, 'cash', null)", [q2]))[0].status, 'in_progress');
  const ask3 = await one("select id from extra_parts where booking_id = $1 and is_work_price and status = 'pending'", [q2]);
  await as(customer, 'select * from decide_extra_part($1, true)', [ask3.id]);
  const [done2] = await as(worker, "select * from complete_job($1, 3000, 'cash', null)", [q2]);
  assert.equal(Number(done2.price), 2500);
  ok('HMA-08: a declined price can be sent again; the approved one is used, whatever the professional types at the end');

  // The team can still set the price directly (unchanged).
  const q3 = await startNoPriceJob(customer, 'QUOTEJOB3');
  const [teamDone] = await as(admin, "select * from complete_job($1, 1200, 'cash', null)", [q3]);
  assert.equal(teamDone.status, 'completed');
  assert.equal(Number(teamDone.price), 1200);
  // A fixed-price job still closes in one step for the professional (unchanged).
  ok('HMA-08: the team can still close a job at a price it sets');

  // ------------------------------------------------------------------ I-2
  const codes = [];
  for (let i = 0; i < 6; i += 1) codes.push((await one('select start_code from bookings where id = $1', [(await book(customer2)).id])).start_code);
  assert.ok(codes.every((code) => /^\d{4}$/.test(code)));
  const src = (await one("select prosrc from pg_proc where proname = 'prepare_new_booking'")).prosrc;
  assert.ok(src.includes('new_start_code()') && !src.includes('random()'));
  assert.match((await one(`select column_default d from information_schema.columns
    where table_name = 'bookings' and column_name = 'start_code'`)).d, /new_start_code\(\)/);
  const many = (await db.query('select new_start_code() c from generate_series(1, 2000)')).rows.map((r) => r.c);
  assert.ok(many.every((code) => /^\d{4}$/.test(code)));
  assert.ok(new Set(many).size > 1500);
  ok('I-2: start codes are four digits from the secure random generator, for new bookings and the column default');

  // ------------------------------------------------------------------ I-1
  const extra = await db.query(`select c.relname, r.rolname, p.privilege_type
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    cross join (values ('anon'), ('authenticated')) r (rolname)
    cross join (values ('TRUNCATE'), ('TRIGGER'), ('REFERENCES')) p (privilege_type)
    where n.nspname = 'public' and c.relkind = 'r'
      and has_table_privilege(r.rolname, c.oid, p.privilege_type)`);
  assert.deepEqual(extra.rows, []);
  await db.exec('create table public.zz_new_table (id int)');
  assert.equal((await one("select has_table_privilege('authenticated', 'public.zz_new_table', 'TRUNCATE') t")).t, false);
  assert.equal((await one("select has_table_privilege('authenticated', 'public.zz_new_table', 'SELECT') t")).t, true);
  await db.exec('drop table public.zz_new_table');
  ok('I-1: anon and signed-in users have no TRUNCATE, TRIGGER or REFERENCES rights, on old or new tables');

  // ------------------------------------------------------------------ HMA-13
  const upload = (who, name) => as(who, "insert into storage.objects (bucket_id, name) values ('professional-documents', $1) returning name", [name]);
  await fails(upload(customer, `${customer}/selfie.jpg`), /row-level security/);
  await fails(upload(worker, `${worker}/random.jpg`), /row-level security/);
  await fails(upload(worker, `${worker}/selfie.png`), /row-level security/);
  await fails(upload(worker, `${worker}/sub/selfie.jpg`), /row-level security/);
  await fails(upload(worker, `${customer}/selfie.jpg`), /row-level security/);
  for (const kind of ['citizenship_front', 'citizenship_back', 'selfie', 'police_report']) {
    assert.equal((await upload(worker, `${worker}/${kind}.jpg`))[0].name, `${worker}/${kind}.jpg`);
  }
  await fails(as(worker, "update storage.objects set name = $1 where name = $2", [`${worker}/movie.jpg`, `${worker}/selfie.jpg`]), /row-level security/);
  await as(worker, "update storage.objects set name = name where name = $1", [`${worker}/selfie.jpg`]);   // replacing a photo still works
  await db.query("update professionals set verification_status = 'suspended' where id = $1", [pro.id]);
  await fails(upload(worker, `${worker}/selfie.jpg`), /row-level security/);
  await db.query("update professionals set verification_status = 'verified' where id = $1", [pro.id]);
  ok('HMA-13: only the four document photos, only in your own folder, and only with a worker application that isn\'t stopped');

  console.log(`\nALL ${passed} BOOKING SECURITY CHECKS PASSED`);
} catch (error) {
  console.error('FAIL', error);
  process.exitCode = 1;
} finally {
  await db.close();
}
