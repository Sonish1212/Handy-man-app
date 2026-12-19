// Regression checks for the 6 December 2026 security audit, high findings:
//   HMA-02  nobody signed in can delete Desk jobs or their history
//   HMA-01  every change to money and rating is written to the history
//   HMA-03  staff can use the Desk and nothing else; role changes are logged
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

  const founder = 'bbbbbbbb-0000-0000-0000-000000000001';
  const founder2 = 'bbbbbbbb-0000-0000-0000-000000000002';
  const staff = 'dddddddd-0000-0000-0000-000000000001';
  const customer = 'aaaaaaaa-0000-0000-0000-000000000001';
  const appWorker = 'cccccccc-0000-0000-0000-000000000001';
  await db.exec(`insert into auth.users (id, email) values
    ('${founder}', 'founder@example.test'), ('${founder2}', 'founder2@example.test'), ('${staff}', 'staff@example.test'),
    ('${customer}', 'customer@example.test'), ('${appWorker}', 'appworker@example.test');
    update profiles set role = 'admin' where id in ('${founder}', '${founder2}');`);
  // Made staff by a founder through the database, as Sonish would in the SQL editor.
  await db.exec(`update profiles set role = 'staff' where id = '${staff}'`);

  const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
  const as = (user, sql, params = []) => db.transaction(async (tx) => {
    if (user) {
      await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [user]);
      await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: user, aal: 'aal2' })]);
    }
    await tx.exec(`set local role ${user ? 'authenticated' : 'anon'}`);
    return (await tx.query(sql, params)).rows;
  });
  const fails = (promise, pattern) => assert.rejects(promise, pattern);
  const history = async (jobId) => (await db.query('select kind, note, created_by from ops_job_events where job_id = $1 order by id', [jobId])).rows;

  // Shared setup: a client, an account-less worker, a paid job.
  const [client] = await as(founder, "insert into ops_clients (name, phone) values ('Hotel Test', '9812345678') returning id");
  const plumber = (await one("select id from services where slug = 'plumber'")).id;
  const electrician = (await one("select id from services where slug = 'electrician'")).id;
  const [w] = await as(founder, `select desk_save_worker($1::jsonb) id`, [JSON.stringify({
    full_name: 'Ram Test', phone: '+9779800000011', area: 'Sauraha', verification_status: 'verified', is_available: true,
    trades: [plumber], notes: 'Good with old pipes', reference_name: 'Hari', reference_relation: 'neighbour', reference_phone: '+9779800000099',
  })]);
  const workerId = w.id;
  const [job] = await as(founder, `insert into ops_jobs (client_id, problem, professional_id, quoted_price, final_price, worker_share, amount_received, paid_via, collected_by)
    values ($1, 'Pipe burst in kitchen', $2, 1800, 2000, 1600, 2000, 'cash', 'worker') returning id`, [client.id, workerId]);

  // ---------------------------------------------------------------- HMA-02
  for (const user of [founder, staff]) {
    assert.equal((await as(user, 'delete from ops_jobs where id = $1 returning id', [job.id]).catch((e) => e)).message ?? 'deleted', 'permission denied for table ops_jobs');
    await fails(as(user, 'delete from ops_job_events where job_id = $1', [job.id]), /permission denied/);
    await fails(as(user, 'delete from ops_clients where id = $1', [client.id]), /permission denied/);
  }
  assert.ok((await one('select id from ops_jobs where id = $1', [job.id])));
  const before = (await history(job.id)).length;
  assert.ok(before >= 3);
  ok('HMA-02: founders and staff cannot delete jobs, clients or history');

  // Even a database owner (the Supabase dashboard) can't delete a job and lose its history silently.
  await fails(db.query('delete from ops_jobs where id = $1', [job.id]), /foreign key|violates/);
  assert.equal((await history(job.id)).length, before);
  ok('HMA-02: deleting a job with history is blocked even from the dashboard');

  // Cancelling (the supported way to drop a job) still works and is recorded.
  const [spare] = await as(staff, "insert into ops_jobs (client_id, problem) values ($1, 'Duplicate entry') returning id", [client.id]);
  await as(staff, "update ops_jobs set status = 'cancelled', cancel_reason = 'Recorded twice' where id = $1", [spare.id]);
  assert.ok((await history(spare.id)).some((e) => e.note === 'Cancelled: Recorded twice'));
  ok('HMA-02: a job is still removed from the lists by cancelling it with a reason');

  // ---------------------------------------------------------------- HMA-01
  const created = await history(job.id);
  assert.ok(created.some((e) => e.kind === 'change' && e.note === 'Quote Rs 1800; Price Rs 2000; Worker share Rs 1600; Collected by worker'));
  assert.ok(created.some((e) => e.kind === 'payment' && e.note === 'Received Rs 2000 by cash'));
  ok('HMA-01: money typed in when a job is recorded is in the history');

  await as(staff, 'update ops_jobs set final_price = 1500, worker_share = 1400 where id = $1', [job.id]);
  let rows = await history(job.id);
  let last = rows.at(-1);
  assert.equal(last.kind, 'change');
  assert.equal(last.note, 'Price Rs 2000 → Rs 1500; Worker share Rs 1600 → Rs 1400');
  assert.equal(last.created_by, staff);
  ok('HMA-01: lowering the price after the money was collected is recorded, with who did it');

  await as(staff, "update ops_jobs set quoted_price = 1000, rating = 5, collected_by = 'team' where id = $1", [job.id]);
  last = (await history(job.id)).at(-1);
  assert.equal(last.note, 'Quote Rs 1800 → Rs 1000; Collected by worker → team; Rating not set → 5');
  await as(staff, "update ops_jobs set paid_via = 'esewa' where id = $1", [job.id]);
  last = (await history(job.id)).at(-1);
  assert.equal(last.note, 'Paid by cash → eSewa');
  await as(staff, 'update ops_jobs set final_price = null where id = $1', [job.id]);
  // Removing the price also changes the payment status, which is logged after it.
  assert.deepEqual((await history(job.id)).slice(-2).map((e) => e.note), ['Price Rs 1500 → not set', 'Received Rs 2000 by esewa']);
  ok('HMA-01: quote, rating, collector, payment method and removed prices are recorded');

  // (Before R2-03 a problem edit left no line; now it is recorded, below.)
  const count = (await history(job.id)).length;
  await as(staff, "update ops_jobs set problem = 'Pipe burst in the kitchen' where id = $1", [job.id]);
  assert.equal((await history(job.id)).length, count + 1);
  assert.equal((await history(job.id)).at(-1).note, 'Problem "Pipe burst in kitchen" → "Pipe burst in the kitchen"');
  ok('R2-03: rewriting what the job is about is recorded, old → new');

  await fails(as(staff, "insert into ops_job_events (job_id, kind, note) values ($1, 'change', 'Price Rs 0 → Rs 0')", [job.id]), /row-level security/);
  await fails(as(founder, "update ops_job_events set note = 'x' where job_id = $1", [job.id]), /permission denied/);
  ok('HMA-01: money history cannot be faked or edited by founders or staff');

  // ---------------------------------------------------------------- HMA-03
  // Staff can do the Desk's daily work.
  assert.equal((await as(staff, 'select desk_role() r'))[0].r, 'staff');
  assert.equal((await as(founder, 'select desk_role() r'))[0].r, 'admin');
  assert.equal((await as(customer, 'select desk_role() r'))[0].r, null);
  const [c2] = await as(staff, "insert into ops_clients (name, kind) values ('River Cafe', 'restaurant') returning id");
  const [j2] = await as(staff, `insert into ops_jobs (client_id, problem, professional_id) values ($1, 'Light flickering', $2) returning status`, [c2.id, workerId]);
  assert.equal(j2.status, 'assigned');
  await as(staff, "insert into ops_job_events (job_id, kind, note) values ($1, 'note', 'Ram is on his way')", [job.id]);
  assert.ok((await as(staff, 'select id from ops_jobs')).length >= 3);
  assert.deepEqual((await as(staff, 'select role from desk_team() order by role')).map((r) => r.role), ['admin', 'admin', 'staff']);
  const notes = await as(staff, 'select * from desk_worker_notes() where professional_id = $1', [workerId]);
  assert.equal(notes[0].admin_notes, 'Good with old pipes');
  assert.equal(notes[0].reference_name, 'Hari');
  assert.deepEqual(Object.keys(notes[0]).sort(), ['admin_notes', 'professional_id', 'reference_name', 'reference_phone', 'reference_relation']);
  const workers = await as(staff, 'select * from desk_workers()');
  assert.deepEqual(workers.map((r) => r.trades), [[plumber]]);
  ok('HMA-03: staff record clients and jobs, add notes, see workers, trades and the team');

  await as(staff, 'select desk_save_worker($1::jsonb)', [JSON.stringify({
    id: workerId, full_name: 'Ram Test', phone: '+9779800000011', area: 'Sauraha', verification_status: 'suspended',
    is_available: false, trades: [plumber, electrician], notes: 'Late twice', reference_name: 'Hari', reference_relation: 'neighbour', reference_phone: '+9779800000099',
  })]);
  const saved = await one('select verification_status, is_available from professionals where id = $1', [workerId]);
  assert.equal(saved.verification_status, 'suspended');
  assert.equal(saved.is_available, false);
  assert.equal((await one('select count(*)::int n from professional_services where professional_id = $1', [workerId])).n, 2);
  ok('HMA-03: staff add and update workers who have no app account, trades and notes in one step');

  // Staff can't see private or customer data.
  const priv = await one(`insert into professional_private (professional_id, payout_account_number, citizenship_number)
    values ($1, '0012345678', '12-34-56') on conflict (professional_id) do update set payout_account_number = excluded.payout_account_number,
    citizenship_number = excluded.citizenship_number returning professional_id`, [workerId]);
  assert.ok(priv);
  for (const table of ['professional_private', 'professional_documents', 'profiles', 'addresses', 'bookings', 'payments', 'professional_settlements', 'profile_role_changes']) {
    const rows2 = await as(staff, `select * from ${table}`);
    const others = table === 'profiles' ? rows2.filter((r) => r.id !== staff) : rows2;
    assert.equal(others.length, 0, `staff should not read ${table}`);
  }
  ok('HMA-03: staff cannot read bank or ID details, documents, customers, bookings, payments or the role log');

  // Staff can't use founder powers.
  await as(staff, `update profiles set role = 'admin' where id = $1`, [staff]);
  await as(staff, `update profiles set role = 'admin' where id = $1`, [customer]);
  assert.equal((await one('select role::text r from profiles where id = $1', [staff])).r, 'staff');
  assert.equal((await one('select role::text r from profiles where id = $1', [customer])).r, 'customer');
  for (const [fn, args] of [['review_payment', "gen_random_uuid(), true, null"], ['assign_professional', 'gen_random_uuid(), gen_random_uuid()'],
    ['review_professional', 'gen_random_uuid(), true, null'], ['record_settlement', "gen_random_uuid(), 100, 'cash', 'x'"],
    ['set_professional_suspended', "gen_random_uuid(), true, 'x'"], ['team_cancel_booking', "gen_random_uuid(), 'x'"]]) {
    await fails(as(staff, `select * from ${fn}(${args})`), /Only the team/);
  }
  assert.equal((await as(staff, "update professionals set verification_status = 'verified' where id = $1 returning id", [workerId])).length, 0);
  assert.equal((await as(staff, 'delete from professional_services where professional_id = $1 returning professional_id', [workerId])).length, 0);
  assert.equal((await as(staff, "update services set name = 'Hacked' returning id")).length, 0);
  ok('HMA-03: staff cannot change roles, approve payments or workers, pay out, cancel bookings, or edit tables directly');

  // Pro app workers keep the app's own check status; only founders rename them.
  const [pro] = await db.query(`insert into professionals (user_id, full_name, phone, verification_status)
    values ($1, 'App Worker', '+9779800000022', 'pending') returning id`, [appWorker]).then((r) => r.rows);
  const appPayload = (extra) => JSON.stringify({ id: pro.id, full_name: 'App Worker', phone: '+9779800000022', area: '',
    verification_status: 'verified', is_available: true, trades: [], ...extra });
  await as(staff, 'select desk_save_worker($1::jsonb)', [appPayload({})]);
  assert.equal((await one('select verification_status::text s from professionals where id = $1', [pro.id])).s, 'pending');
  await fails(as(staff, 'select desk_save_worker($1::jsonb)', [appPayload({ full_name: 'Someone Else' })]), /Only the founders/);
  await as(founder, 'select desk_save_worker($1::jsonb)', [appPayload({ full_name: 'App Worker Sharma' })]);
  assert.equal((await one('select full_name, verification_status::text s from professionals where id = $1', [pro.id])).full_name, 'App Worker Sharma');
  assert.equal((await one('select verification_status::text s from professionals where id = $1', [pro.id])).s, 'pending');
  ok('HMA-03: the Desk never changes a Pro app worker\'s check status; only founders rename them');

  // Outsiders get nothing from the new functions.
  for (const fn of ['desk_team()', 'desk_worker_notes()']) {
    await fails(as(customer, `select * from ${fn}`), /Only team accounts/);
    await fails(as(null, `select * from ${fn}`), /permission denied/);
  }
  await fails(as(customer, 'select desk_save_worker($1::jsonb)', [appPayload({})]), /Only team accounts/);
  await fails(as(null, 'select desk_save_worker($1::jsonb)', [appPayload({})]), /permission denied/);
  for (const table of ['ops_clients', 'ops_jobs', 'ops_job_events']) {
    assert.equal((await as(customer, `select * from ${table}`)).length, 0);
  }
  ok('HMA-03: customers and strangers cannot use any Desk function or table');

  // Every role change is recorded and only founders can read the record.
  await as(founder, `update profiles set role = 'admin' where id = $1`, [customer]);
  await as(founder, `update profiles set role = 'customer' where id = $1`, [customer]);
  const log = await as(founder2, 'select old_role, new_role, changed_by from profile_role_changes where profile_id = $1 order by id', [customer]);
  assert.deepEqual(log.map((r) => `${r.old_role}>${r.new_role}`), ['customer>admin', 'admin>customer']);
  assert.ok(log.every((r) => r.changed_by === founder));
  const staffLog = await as(founder, 'select old_role, new_role, changed_by from profile_role_changes where profile_id = $1', [staff]);
  assert.deepEqual(staffLog.map((r) => [r.old_role, r.new_role, r.changed_by]), [['customer', 'staff', null]]);
  await fails(as(founder, "insert into profile_role_changes (profile_id, old_role, new_role) values ($1, 'x', 'y')", [customer]), /permission denied/);
  await fails(as(founder, 'delete from profile_role_changes'), /permission denied/);
  await fails(as(founder, "update profile_role_changes set new_role = 'x'"), /permission denied/);
  ok('HMA-03: every role change is logged (who, when, from and to); nobody can fake or erase it');

  // ---------------------------------------------------------------- HMA-05
  // Nobody can sign something with another person's name or move it in time.
  const [forgedNote] = await as(staff, `insert into ops_job_events (job_id, kind, note, created_by, created_at)
    values ($1, 'note', 'Founder said it is fine', $2, '2026-01-01') returning created_by, created_at`, [job.id, founder]);
  assert.equal(forgedNote.created_by, staff);
  assert.ok(new Date(forgedNote.created_at) > new Date('2026-12-01'));
  const [forgedClient] = await as(staff, `insert into ops_clients (name, created_by, created_at)
    values ('Backdated Lodge', $1, '2026-01-01') returning created_by, created_at`, [founder]);
  assert.equal(forgedClient.created_by, staff);
  assert.ok(new Date(forgedClient.created_at) > new Date('2026-12-01'));
  const [forgedJob] = await as(staff, `insert into ops_jobs (client_id, problem, created_by, created_at)
    values ($1, 'Old job', $2, '2026-01-01') returning id, created_by, created_at`, [client.id, founder]);
  assert.equal(forgedJob.created_by, staff);
  assert.ok(new Date(forgedJob.created_at) > new Date('2026-12-01'));
  ok('HMA-05: new notes, clients and jobs always carry the real author and the real time');

  for (const user of [staff, founder]) {
    const [after] = await as(user, `update ops_jobs set created_by = $2, created_at = '2026-01-01', problem = 'Old job (edited)'
      where id = $1 returning created_by, created_at, problem`, [forgedJob.id, founder2]);
    assert.equal(after.created_by, staff);
    assert.equal(new Date(after.created_at).getTime(), new Date(forgedJob.created_at).getTime());
    assert.equal(after.problem, 'Old job (edited)');
    const [c] = await as(user, `update ops_clients set created_by = $2, created_at = '2026-01-01' where id = $1 returning created_by, created_at`, [client.id, founder2]);
    assert.equal(c.created_by, founder);
    assert.ok(new Date(c.created_at) > new Date('2026-12-01'));
  }
  ok('HMA-05: founders and staff cannot change who created a job or client, or when; other edits still work');

  // The dashboard (no signed-in user) can still import an old record by hand.
  const [imported] = (await db.query(`insert into ops_clients (name, created_by, created_at)
    values ('Imported Hotel', $1, '2026-03-01') returning created_by, created_at`, [founder])).rows;
  assert.equal(imported.created_by, founder);
  assert.equal(new Date(imported.created_at).toISOString().slice(0, 10), '2026-03-01');
  ok('HMA-05: records typed in from the Supabase dashboard keep the date given');

  // ---------------------------------------------------------------- R2-01
  // A worker checked by staff in the Desk must not become a verified Pro app
  // worker when someone signs in with that phone number. Sign-in is simulated
  // the way Supabase does it: a new auth user with a confirmed phone.
  let nextUser = 0;
  const signInWithPhone = async (phone) => {
    nextUser += 1;
    const id = `eeeeeeee-0000-0000-0000-${String(nextUser).padStart(12, '0')}`;
    await db.query('insert into auth.users (id, phone, phone_confirmed_at) values ($1, $2, now())', [id, phone]);
    return id;
  };
  const deskWorker = async (user, extra) => (await as(user, 'select desk_save_worker($1::jsonb) id', [JSON.stringify({
    area: 'Sauraha', is_available: true, trades: [plumber], ...extra })]))[0].id;
  const proRow = (id) => one('select user_id, verification_status::text status, verified_at, verified_by_founder from professionals where id = $1', [id]);

  const staffChecked = await deskWorker(staff, { full_name: 'Friend of staff', phone: '+9779800000077', verification_status: 'verified' });
  assert.equal((await proRow(staffChecked)).verified_by_founder, false);
  const stranger = await signInWithPhone('9779800000077');
  let row = await proRow(staffChecked);
  assert.equal(row.user_id, stranger);
  assert.equal(row.status, 'pending');
  assert.equal(row.verified_at, null);
  assert.equal((await as(stranger, 'select count(*)::int n from my_job_offers()'))[0].n, 0);
  ok('R2-01: a worker checked by staff becomes "pending" on the Pro app and must pass the app review');

  // The normal Pro app route still works for that person: they can apply.
  const [{ id: appliedId }] = await as(stranger, 'select save_professional_application($1::jsonb) id', [JSON.stringify({
    full_name: 'Friend of staff', phone: '98 0000 0077', gender: 'male', dob_bs: '2045-03-12',
    permanent_district: 'Chitwan', current_address: 'Sauraha-5, Chitwan', area: 'Sauraha',
    services: ['plumber'], years: '4', skill_level: 'level1', has_tools: 'all', travel_mode: 'bike',
    about: 'Plumbing', id_type: 'citizenship', id_number: '12-34-56-78902', id_district: 'Chitwan',
    emergency_name: 'Sita', emergency_relation: 'wife', emergency_phone: '9800000107',
    reference_name: 'Ram Thapa', reference_relation: 'employer', reference_phone: '9800000109',
    payout_method: 'esewa', payout_account: '9800000077', consent: true,
  })]);
  assert.equal(appliedId, staffChecked);
  assert.equal((await proRow(staffChecked)).status, 'pending');
  await fails(as(stranger, "select review_professional($1, true, null)", [staffChecked]), /Only the team/);
  ok('R2-01: the linked person fills in the normal Pro app application on the same record, and cannot approve it');

  const founderChecked = await deskWorker(founder, { full_name: 'Founder checked', phone: '+9779800000078', verification_status: 'verified' });
  assert.equal((await proRow(founderChecked)).verified_by_founder, true);
  const owner = await signInWithPhone('9779800000078');
  row = await proRow(founderChecked);
  assert.equal(row.user_id, owner);
  assert.equal(row.status, 'verified');
  assert.equal(row.verified_by_founder, false);
  ok('R2-01: a founder\'s check still carries over to the Pro app, as before');

  // Staff swapping the phone number on a founder-checked worker loses the founder mark.
  const swapped = await deskWorker(founder, { full_name: 'Founder checked 2', phone: '+9779800000079', verification_status: 'verified' });
  await deskWorker(staff, { id: swapped, full_name: 'Founder checked 2', phone: '+9779800000080', verification_status: 'verified' });
  assert.equal((await proRow(swapped)).verified_by_founder, false);
  await signInWithPhone('9779800000080');
  assert.equal((await proRow(swapped)).status, 'pending');
  // Staff re-ticking "checked" after taking it off doesn't restore it either.
  const reticked = await deskWorker(founder, { full_name: 'Founder checked 3', phone: '+9779800000081', verification_status: 'verified' });
  await deskWorker(staff, { id: reticked, full_name: 'Founder checked 3', phone: '+9779800000081', verification_status: 'pending' });
  await deskWorker(staff, { id: reticked, full_name: 'Founder checked 3', phone: '+9779800000081', verification_status: 'verified' });
  assert.equal((await proRow(reticked)).verified_by_founder, false);
  ok('R2-01: staff cannot keep a founder\'s check while changing the phone number or the status');

  // Ordinary staff edits (area, notes, trades) keep the founder's check; a founder can restore it.
  const kept = await deskWorker(founder, { full_name: 'Founder checked 4', phone: '+9779800000082', verification_status: 'verified' });
  await deskWorker(staff, { id: kept, full_name: 'Founder checked 4', phone: '+9779800000082', verification_status: 'verified', area: 'Tandi', notes: 'Prefers mornings' });
  assert.equal((await proRow(kept)).verified_by_founder, true);
  await deskWorker(founder, { id: reticked, full_name: 'Founder checked 3', phone: '+9779800000081', verification_status: 'verified' });
  assert.equal((await proRow(reticked)).verified_by_founder, true);
  ok('R2-01: everyday staff edits keep a founder\'s check, and a founder can confirm a check again');

  // A stopped worker stays stopped when they sign in.
  const stopped = await deskWorker(founder, { full_name: 'Stopped worker', phone: '+9779800000083', verification_status: 'suspended' });
  await signInWithPhone('9779800000083');
  assert.equal((await proRow(stopped)).status, 'suspended');
  ok('R2-01: a stopped worker stays stopped after signing in to the Pro app');

  // Staff cannot set the founder mark themselves.
  assert.equal((await as(staff, 'update professionals set verified_by_founder = true where id = $1 returning id', [swapped])).length, 0);
  const sneaky = await deskWorker(staff, { full_name: 'Sneaky', phone: '+9779800000084', verification_status: 'verified', verified_by_founder: true });
  assert.equal((await proRow(sneaky)).verified_by_founder, false);
  await fails(as(staff, "select link_professional_account($1, '9779800000084')", [staff]), /permission denied/);
  await fails(as(customer, "select link_professional_account($1, '9779800000084')", [customer]), /permission denied/);
  ok('R2-01: staff cannot mark a check as a founder\'s, and nobody can call the linking directly');

  // ================================================================ round 3
  // ---------------------------------------------------------------- HMA-04
  // Founder decision, 19 Dec 2026 (migration 20261219000000): the Desk opens
  // with the email sign-in code alone (aal1), no authenticator app. The role
  // is still what decides: founders and staff get in, customers don't, and
  // staff limits still apply.
  const asOneStep = (user, sql, params = []) => db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [user]);
    await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: user, aal: 'aal1' })]);
    await tx.exec('set local role authenticated');
    return (await tx.query(sql, params)).rows;
  });
  for (const user of [founder, staff]) {
    assert.ok((await asOneStep(user, 'select * from ops_jobs')).length > 0, 'team sees jobs with the email code');
    await asOneStep(user, 'select * from desk_workers()');
  }
  assert.equal((await asOneStep(founder, 'select desk_role() r'))[0].r, 'admin');
  assert.equal((await asOneStep(staff, 'select desk_role() r'))[0].r, 'staff');
  for (const table of ['ops_jobs', 'ops_clients', 'ops_job_events']) {
    assert.equal((await asOneStep(customer, `select * from ${table}`)).length, 0, `${table} for a customer`);
  }
  await fails(asOneStep(customer, 'select * from desk_workers()'), /Only team accounts/);
  // Staff limits still hold: no role-change log for staff (refused or empty).
  const roleLog = await asOneStep(staff, 'select * from profile_role_changes').catch(() => []);
  assert.equal(roleLog.length, 0);
  ok('Desk opens with the email code alone for founders and staff; customers still get nothing');

  // ---------------------------------------------------------------- R2-06
  for (const table of ['professionals', 'professional_services']) {
    assert.equal((await as(staff, `select * from ${table}`)).length, 0, `staff should not read ${table}`);
  }
  const staffWorkers = await as(staff, 'select * from desk_workers()');
  assert.ok(staffWorkers.length >= 5);
  assert.deepEqual(Object.keys(staffWorkers[0]).sort(),
    ['area', 'created_at', 'full_name', 'has_app', 'id', 'is_available', 'linked_at', 'phone', 'trades', 'verification_status']);
  assert.ok((await as(staff, 'select email from desk_team()')).every((r) => r.email === null));
  assert.ok((await as(founder, 'select email from desk_team()')).some((r) => r.email === 'founder@example.test'));
  ok('R2-06: staff read workers only through the Desk list (no "about", review notes or rejection reasons) and see no team emails');

  // ---------------------------------------------------------------- R2-02
  // The founders set up the Pro app worker's trades, notes and references.
  await as(founder, 'select desk_save_worker($1::jsonb)', [appPayload({ full_name: 'App Worker Sharma', area: 'Tandi', trades: [plumber],
    notes: 'Interviewed by Sonish', reference_name: 'Hari Pro', reference_relation: 'employer', reference_phone: '+9779800000098' })]);
  const proPayload = (extra) => appPayload({ full_name: 'App Worker Sharma', area: 'Tandi', trades: [plumber], notes: 'Interviewed by Sonish', ...extra });
  await fails(as(staff, 'select desk_save_worker($1::jsonb)', [proPayload({ trades: [plumber, electrician] })]), /staff can change only/);
  await fails(as(staff, 'select desk_save_worker($1::jsonb)', [proPayload({ area: 'Bharatpur' })]), /staff can change only/);
  await fails(as(staff, 'select desk_save_worker($1::jsonb)', [proPayload({ reference_name: '' })]), /staff can change only/);
  await fails(as(staff, 'select desk_save_worker($1::jsonb)', [proPayload({ notes: '' })]), /not remove/);
  await fails(as(staff, 'select desk_save_worker($1::jsonb)', [proPayload({ notes: 'Rewritten' })]), /not remove/);
  // What staff may do: mark away and add to the notes (the Desk leaves out the references it hides).
  await as(staff, 'select desk_save_worker($1::jsonb)', [proPayload({ is_available: false, notes: 'Interviewed by Sonish. Late once in December.' })]);
  const proNow = await one(`select w.area, w.is_available, pp.admin_notes, pp.reference_name, pp.reference_phone,
    (select array_agg(service_id) from professional_services where professional_id = w.id) trades
    from professionals w join professional_private pp on pp.professional_id = w.id where w.id = $1`, [pro.id]);
  assert.deepEqual(proNow, { area: 'Tandi', is_available: false, admin_notes: 'Interviewed by Sonish. Late once in December.',
    reference_name: 'Hari Pro', reference_phone: '+9779800000098', trades: [plumber] });
  ok('R2-02: for Pro app workers, staff can only mark them away and add to the notes; trades, area, references and notes stay');

  const staffSees = (await as(staff, 'select * from desk_worker_notes() where professional_id = $1', [pro.id]))[0];
  assert.equal(staffSees.reference_name, null);
  assert.equal(staffSees.reference_phone, null);
  assert.equal(staffSees.admin_notes, 'Interviewed by Sonish. Late once in December.');
  assert.equal((await as(founder, 'select * from desk_worker_notes() where professional_id = $1', [pro.id]))[0].reference_name, 'Hari Pro');
  assert.equal((await as(staff, 'select * from desk_worker_notes() where professional_id = $1', [workerId]))[0].reference_name, 'Hari');
  ok('R2-06: staff do not see the references of Pro app applicants; they still see those of Desk workers');

  const workerLog = await as(founder, 'select note, created_by from desk_worker_events where professional_id = $1 order by id', [pro.id]);
  assert.ok(workerLog.some((e) => e.created_by === founder && e.note.includes('Trades none → Plumber')));
  assert.ok(workerLog.some((e) => e.created_by === founder && e.note.includes('Reference empty → "Hari Pro, employer, +9779800000098"')));
  assert.ok(workerLog.some((e) => e.created_by === staff
    && e.note === 'Marked away; Notes "Interviewed by Sonish" → "Interviewed by Sonish. Late once in December."'));
  assert.equal((await as(staff, 'select * from desk_worker_events')).length, 0);
  await fails(as(founder, "insert into desk_worker_events (professional_id, note) values ($1, 'fake')", [pro.id]), /permission denied/);
  await fails(as(founder, 'delete from desk_worker_events'), /permission denied/);
  await fails(as(founder, "update desk_worker_events set note = 'x'"), /permission denied/);
  ok('R2-02: every worker change is logged with who, old → new; only founders read it and nobody can fake or erase it');

  // ---------------------------------------------------------------- R2-05
  const stopMe = await deskWorker(founder, { full_name: 'Stopped by founder', phone: '+9779800000085', verification_status: 'suspended' });
  for (const status of ['verified', 'pending']) {
    await fails(deskWorker(staff, { id: stopMe, full_name: 'Stopped by founder', phone: '+9779800000085', verification_status: status }), /Only the founders can let a stopped worker/);
  }
  assert.equal((await proRow(stopMe)).status, 'suspended');
  await deskWorker(staff, { id: stopMe, full_name: 'Stopped by founder', phone: '+9779800000085', verification_status: 'suspended', notes: 'Called him' });
  await deskWorker(founder, { id: stopMe, full_name: 'Stopped by founder', phone: '+9779800000085', verification_status: 'verified' });
  assert.equal((await proRow(stopMe)).status, 'verified');
  await deskWorker(staff, { id: stopMe, full_name: 'Stopped by founder', phone: '+9779800000085', verification_status: 'suspended' });
  assert.equal((await proRow(stopMe)).status, 'suspended');
  ok('R2-05: only founders can let a stopped worker work again; staff can still stop someone');

  // ---------------------------------------------------------------- HMA-09
  const linkLog = await as(founder, 'select note, created_by from desk_worker_events where professional_id = $1 order by id', [staffChecked]);
  assert.ok(linkLog.at(-1).note.startsWith('Joined the Pro app with this phone number. Phone them to check it is really them.'));
  assert.ok(linkLog.at(-1).note.includes('went back to “Not checked yet”'));
  assert.equal(linkLog.at(-1).created_by, null);
  const linkedRow = (await as(staff, 'select has_app, linked_at from desk_workers() where id = $1', [staffChecked]))[0];
  assert.equal(linkedRow.has_app, true);
  assert.ok(linkedRow.linked_at instanceof Date);
  ok('HMA-09: when someone joins the Pro app on a Desk worker\'s number, it is logged and shown so the team can phone and check');

  // ---------------------------------------------------------------- R2-03
  await as(staff, `update ops_jobs set client_id = $2, service_id = $3, scheduled_for = '2026-12-10T04:15:00Z', urgency = 'today',
    location = 'Room 12' where id = $1`, [job.id, c2.id, electrician]);
  const moved = (await history(job.id)).at(-1);
  assert.equal(moved.kind, 'change');
  assert.equal(moved.created_by, staff);
  assert.match(moved.note, /^Client Hotel Test → River Cafe; Trade not set → [A-Za-z ]+; Place empty → "Room 12"; Time not set → 10 Dec 2026, 10:00 AM; Urgency normal → today$/);
  ok('R2-03: moving a job to another client and changing trade, place, time or urgency is recorded, with who did it');

  // ---------------------------------------------------------------- R2-04
  const leaver = 'ffffffff-0000-0000-0000-000000000001';
  await db.query("insert into auth.users (id, email) values ($1, 'leaver@example.test')", [leaver]);
  await as(founder, "update profiles set role = 'admin' where id = $1", [leaver]);
  await db.query('delete from auth.users where id = $1', [leaver]);   // deleted in the dashboard
  assert.equal((await one('select count(*)::int n from profiles where id = $1', [leaver])).n, 0);
  const kept2 = await as(founder2, 'select email, old_role, new_role, changed_by from profile_role_changes where profile_id = $1', [leaver]);
  assert.deepEqual(kept2, [{ email: 'leaver@example.test', old_role: 'customer', new_role: 'admin', changed_by: founder }]);
  ok('R2-04: the role-change log keeps its rows, with the email, after the account is deleted');

  console.log(`\nALL ${passed} DESK SECURITY CHECKS PASSED`);
} catch (error) {
  console.error('FAIL', error);
  process.exitCode = 1;
} finally {
  await db.close();
}
