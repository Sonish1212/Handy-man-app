// Everything the admin page reads or writes goes through here. The real
// version talks to Supabase (the database rules allow only the team). The demo
// version keeps made-up data in memory and copies the database's job rules.
import { cleanPhone } from './format';
import { demoSeed } from './demoData';
import { isDemo, supabase } from './supabase';

// ---------------------------------------------------------------------------
// Errors people can act on
// ---------------------------------------------------------------------------
export class ApiError extends Error {}

function friendly(error, context = '') {
  if (!error) return null;
  const code = error.code ?? '';
  if (code === 'P0001') return new ApiError(error.message);
  if (code === '23505') {
    return new ApiError(context === 'worker' ? 'A worker with this phone number is already saved.' : 'This is already saved.');
  }
  if (code === '42P01' || code === 'PGRST205') {
    return new ApiError('The admin tables are not set up yet. Run the operations update (20261205000000_operations.sql) in Supabase.');
  }
  // A Desk function the page needs isn't in the database yet: the security
  // updates haven't been run in Supabase.
  if (code === 'PGRST202' || code === '42883') {
    return new ApiError('The database is missing this Desk update. In Supabase’s SQL editor, run 20261206000000_desk_security_fixes.sql, 20261206010000_desk_author_stamp.sql, 20261206020000_desk_link_review.sql and 20261206030000_audit_remaining_fixes.sql, in that order. Then reload this page.');
  }
  if (code === '42501' || /row-level security/i.test(error.message ?? '')) {
    return new ApiError('Only team accounts can do this. Sign in with a team account.');
  }
  if (/fetch|network|timeout/i.test(error.message ?? '')) {
    return new ApiError('Can’t reach the server. Check the internet connection and try again.');
  }
  if (import.meta.env.DEV) console.error('[admin]', error);
  return new ApiError('That didn’t save. Try again; if it keeps failing, note what you did and tell Sonish.');
}
const check = ({ data, error }, context) => {
  if (error) throw friendly(error, context);
  return data;
};

// ---------------------------------------------------------------------------
// Real database
// ---------------------------------------------------------------------------
// Each job's worker is added on the page from the worker list (staff can't
// read the workers table itself; see desk_workers() in the database).
const JOB_SELECT =
  '*, client:ops_clients(id, name, kind, phone, area, contact_name), service:services(id, name)';

// The worker list comes from desk_workers(): only what the Desk shows. Bank
// and ID details are never read here; the Desk's own notes and references
// come from desk_worker_notes() (Pro app applicants' references: founders only).
const shapeWorker = (w, priv = {}) => {
  return {
    id: w.id, full_name: w.full_name, phone: w.phone, area: w.area ?? '',
    verification_status: w.verification_status, is_available: w.is_available,
    has_app: Boolean(w.has_app), created_at: w.created_at, linked_at: w.linked_at ?? null,
    trades: w.trades ?? [],
    notes: priv.admin_notes ?? '', reference_name: priv.reference_name ?? '',
    reference_phone: priv.reference_phone ?? '', reference_relation: priv.reference_relation ?? '',
  };
};

// Turns the job's professional_id into { id, full_name, phone } for the lists.
export function withWorkers(jobs, workers) {
  const byId = new Map(workers.map((w) => [w.id, w]));
  return jobs.map((j) => {
    const w = byId.get(j.professional_id);
    return { ...j, worker: w ? { id: w.id, full_name: w.full_name, phone: w.phone } : j.worker ?? null };
  });
}

const real = {
  async session() {
    const { data } = await supabase.auth.getSession();
    return data.session;
  },
  onAuthChange(cb) {
    const { data } = supabase.auth.onAuthStateChange((_e, session) => cb(session));
    return () => data.subscription.unsubscribe();
  },
  async sendCode(email) {
    // No sign-ups here: only accounts that already exist get a code. The page
    // answers the same way for every email, so it can't be used to find out
    // which emails belong to the team (audit HMA-06).
    const { error } = await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
    if (error) {
      if (/signups not allowed|not found|user/i.test(error.message)) return;
      if (/rate|security purposes/i.test(error.message)) throw new ApiError('Please wait a minute before asking for another code.');
      throw friendly(error);
    }
  },
  async verifyCode(email, token) {
    const { error } = await supabase.auth.verifyOtp({ email, token, type: 'email' });
    if (error) throw new ApiError('That code is wrong or has expired. Check the latest email, or ask for a new code.');
  },
  signOut: () => supabase.auth.signOut(),
  async me() {
    // 'admin' (founders), 'staff' (Desk only) or null (not a team account).
    const { data: role, error } = await supabase.rpc('desk_role');
    if (error) throw friendly(error);
    const { data: auth } = await supabase.auth.getUser();
    const profile = check(await supabase.from('profiles').select('id, full_name, email').eq('id', auth.user.id).maybeSingle());
    // Two-step sign-in (audit HMA-04): the database gives Desk data only to a
    // sign-in that also passed the authenticator app code ("aal2").
    const { data: level } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    return {
      isTeam: role === 'admin' || role === 'staff', role, id: auth.user.id,
      name: profile?.full_name || profile?.email || auth.user.email,
      twoStep: level?.currentLevel === 'aal2', hasAuthenticator: level?.nextLevel === 'aal2',
    };
  },
  // First time: adds an authenticator app. Returns the QR code to scan.
  async startTwoStep() {
    // A set-up that was started and never finished is removed first.
    const { data: list } = await supabase.auth.mfa.listFactors();
    for (const f of list?.all ?? []) {
      if (f.factor_type === 'totp' && f.status !== 'verified') await supabase.auth.mfa.unenroll({ factorId: f.id });
    }
    // A fresh name each time, so an old unfinished set-up can never clash.
    const { data, error } = await supabase.auth.mfa.enroll({
      factorType: 'totp', friendlyName: `Handyman Desk ${new Date().toISOString().slice(0, 19)}`,
      // The name shown in the authenticator app. Without it Supabase uses the
      // project's Site URL, which is the app's link (handyman://) and can't
      // be put in a QR code ("Error generating QR Code").
      issuer: 'Handyman Desk',
    });
    if (error) {
      if (error.code === 'mfa_totp_enroll_not_enabled' || /not enabled|disabled/i.test(error.message ?? '')) {
        throw new ApiError('Authenticator apps are switched off in Supabase. In Supabase, open Authentication, then Multi-Factor, set “TOTP (App Authenticator)” to Enabled, save, and try again.');
      }
      if (/rate|too many/i.test(error.message ?? '')) throw new ApiError('Too many tries. Wait a minute, then try again.');
      // Anything else: show Supabase's own words so the cause can be fixed.
      throw new ApiError(`Setting up the authenticator app didn’t work. Supabase said: “${error.message}”`);
    }
    return { factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret };
  },
  // Checks the 6-digit code from the authenticator app.
  async checkTwoStep(code, factorId) {
    let id = factorId;
    if (!id) {
      const { data: list, error } = await supabase.auth.mfa.listFactors();
      if (error) throw friendly(error);
      id = list?.totp?.[0]?.id;
    }
    if (!id) throw new ApiError('No authenticator app is set up for this account yet.');
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: id, code });
    if (error) {
      if (/rate|too many/i.test(error.message)) throw new ApiError('Too many tries. Wait a minute, then try again.');
      throw new ApiError('That code didn’t work. Use the newest code in the app; it changes every 30 seconds.');
    }
  },
  async team() {
    return check(await supabase.rpc('desk_team'));
  },
  async trades() {
    return check(await supabase.from('services').select('id, slug, name, name_ne')
      .eq('is_active', true).eq('is_featured', false).order('sort_order'));
  },
  async jobs() {
    return check(await supabase.from('ops_jobs').select(JOB_SELECT).order('created_at', { ascending: false }).limit(1000));
  },
  async createJob(job) {
    return check(await supabase.from('ops_jobs').insert(job).select(JOB_SELECT).single());
  },
  async updateJob(id, patch) {
    return check(await supabase.from('ops_jobs').update(patch).eq('id', id).select(JOB_SELECT).single());
  },
  async events(jobId) {
    return check(await supabase.from('ops_job_events').select('*').eq('job_id', jobId).order('created_at'));
  },
  async addNote(jobId, note) {
    check(await supabase.from('ops_job_events').insert({ job_id: jobId, kind: 'note', note }));
  },
  async clients() {
    return check(await supabase.from('ops_clients').select('*').order('name'));
  },
  async saveClient(client) {
    const row = { ...client, phone: cleanPhone(client.phone) };
    const query = client.id
      ? supabase.from('ops_clients').update(row).eq('id', client.id)
      : supabase.from('ops_clients').insert(row);
    return check(await query.select('*').single());
  },
  async workers() {
    const [rows, notes] = await Promise.all([supabase.rpc('desk_workers'), supabase.rpc('desk_worker_notes')]);
    const byWorker = new Map(check(notes).map((n) => [n.professional_id, n]));
    return check(rows).map((w) => shapeWorker(w, byWorker.get(w.id)));
  },
  async saveWorker(w, { keepReferences = false } = {}) {
    // One database step: worker, trades, notes and references are saved
    // together. The database decides what each team role may change.
    // keepReferences: references this person can't see are left as they are.
    const p = {
      id: w.id ?? null, full_name: w.full_name, phone: cleanPhone(w.phone), area: w.area,
      verification_status: w.verification_status, is_available: w.is_available, trades: w.trades, notes: w.notes,
    };
    if (!keepReferences) {
      Object.assign(p, { reference_name: w.reference_name, reference_relation: w.reference_relation, reference_phone: cleanPhone(w.reference_phone) });
    }
    return check(await supabase.rpc('desk_save_worker', { p }), 'worker');
  },
  // Every change to one worker (founders only).
  async workerHistory(id) {
    return check(await supabase.from('desk_worker_events').select('id, note, created_by, created_at').eq('professional_id', id).order('id'));
  },
};

// ---------------------------------------------------------------------------
// Demo: same behaviour, made-up data, nothing leaves the browser
// ---------------------------------------------------------------------------
const wait = (ms = 180) => new Promise((r) => setTimeout(r, ms));
const store = isDemo ? demoSeed() : null;
const clone = (v) => structuredClone(v);
const uid = () => crypto.randomUUID();
const ME = 'demo-me';

function demoJoin(job) {
  const client = store.clients.find((c) => c.id === job.client_id);
  const service = store.trades.find((s) => s.id === job.service_id);
  const worker = store.workers.find((w) => w.id === job.professional_id);
  return {
    ...clone(job),
    client: client && { id: client.id, name: client.name, kind: client.kind, phone: client.phone, area: client.area, contact_name: client.contact_name },
    service: service && { id: service.id, name: service.name },
    worker: worker && { id: worker.id, full_name: worker.full_name, phone: worker.phone },
  };
}
const logEvent = (job_id, kind, note) =>
  store.events.push({ id: store.events.length + 1, job_id, kind, note, created_by: ME, created_at: new Date().toISOString() });

// Mirrors ops_check_job + ops_log_job in the database.
function applyJobRules(next, prev) {
  const now = new Date().toISOString();
  if (next.status === 'assigned' && !next.professional_id) next.status = 'new';
  if (['in_progress', 'done'].includes(next.status) && !next.professional_id) throw new ApiError('Pick a worker for this job first.');
  if (next.status === 'new' && next.professional_id) next.status = 'assigned';
  if (next.status === 'cancelled' && !next.cancel_reason?.trim()) throw new ApiError('Please write why the job was cancelled.');
  if (next.final_price != null && next.worker_share != null && Number(next.worker_share) > Number(next.final_price)) {
    throw new ApiError('The worker’s share can’t be more than the price.');
  }
  if (!prev || next.professional_id !== prev.professional_id) next.assigned_at = next.professional_id ? now : null;
  if (next.status === 'in_progress' && prev?.status !== 'in_progress') next.started_at ??= now;
  next.done_at = next.status === 'done' ? (prev?.status === 'done' ? prev.done_at : now) : null;
  next.cancelled_at = next.status === 'cancelled' ? (prev?.status === 'cancelled' ? prev.cancelled_at : now) : null;
  const received = Number(next.amount_received ?? 0);
  if (next.payment_status !== 'waived') {
    next.payment_status = received <= 0 ? 'unpaid' : next.final_price != null && received >= Number(next.final_price) ? 'paid' : 'part_paid';
  }
  next.our_share = next.final_price != null && next.worker_share != null ? Number(next.final_price) - Number(next.worker_share) : null;
  next.updated_at = now;

  const workerName = (id) => store.workers.find((w) => w.id === id)?.full_name ?? 'unknown';
  const rs = (v) => (v == null || v === '' ? 'not set' : `Rs ${Number(v)}`);
  const PAID = { cash: 'cash', esewa: 'eSewa', khalti: 'Khalti', bank: 'bank', other: 'other' };
  if (!prev) {
    logEvent(next.id, 'created', 'Job recorded');
    if (next.professional_id) logEvent(next.id, 'worker', `Worker: ${workerName(next.professional_id)}`);
    const first = [
      next.quoted_price != null && `Quote ${rs(next.quoted_price)}`, next.final_price != null && `Price ${rs(next.final_price)}`,
      next.worker_share != null && `Worker share ${rs(next.worker_share)}`, next.collected_by && `Collected by ${next.collected_by}`,
      next.rating != null && `Rating ${next.rating}`,
    ].filter(Boolean);
    if (first.length) logEvent(next.id, 'change', first.join('; '));
    if (Number(next.amount_received) > 0 || next.payment_status === 'waived') {
      logEvent(next.id, 'payment', next.payment_status === 'waived' ? 'Payment waived' : `Received ${rs(next.amount_received)}${next.paid_via ? ` by ${next.paid_via}` : ''}`);
    }
    return next;
  }
  if (next.professional_id !== prev.professional_id) {
    logEvent(next.id, 'worker', next.professional_id ? `Worker: ${workerName(next.professional_id)}` : 'Worker removed');
  }
  if (next.status !== prev.status) {
    const words = { new: 'Back to new', assigned: 'Worker assigned', in_progress: 'Work started', done: 'Work done', cancelled: `Cancelled: ${next.cancel_reason}` };
    logEvent(next.id, 'status', words[next.status]);
  }
  // Mirrors the database: every edit to money and rating is recorded (HMA-01).
  const same = (a, b) => (a ?? null) === (b ?? null) || (a != null && b != null && Number(a) === Number(b));
  const changes = [];
  // What the job is about (R2-03).
  const text = (v) => (v == null || String(v).trim() === '' ? 'empty' : `"${String(v).trim().slice(0, 200)}${String(v).trim().length > 200 ? '…' : ''}"`);
  const clientName = (id) => store.clients.find((c) => c.id === id)?.name ?? 'unknown';
  const tradeName = (id) => store.trades.find((t) => t.id === id)?.name ?? 'not set';
  const when = (v) => (v ? new Date(v).toLocaleString('en-GB', { timeZone: 'Asia/Kathmandu', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }) : 'not set');
  if (next.client_id !== prev.client_id) changes.push(`Client ${clientName(prev.client_id)} → ${clientName(next.client_id)}`);
  if ((next.service_id ?? null) !== (prev.service_id ?? null)) changes.push(`Trade ${tradeName(prev.service_id)} → ${tradeName(next.service_id)}`);
  if ((next.problem ?? null) !== (prev.problem ?? null)) changes.push(`Problem ${text(prev.problem)} → ${text(next.problem)}`);
  if ((next.location || null) !== (prev.location || null)) changes.push(`Place ${text(prev.location)} → ${text(next.location)}`);
  if ((next.scheduled_for ?? null) !== (prev.scheduled_for ?? null)) changes.push(`Time ${when(prev.scheduled_for)} → ${when(next.scheduled_for)}`);
  if (next.urgency !== prev.urgency) changes.push(`Urgency ${prev.urgency} → ${next.urgency}`);
  if (!same(next.quoted_price, prev.quoted_price)) changes.push(`Quote ${rs(prev.quoted_price)} → ${rs(next.quoted_price)}`);
  if (!same(next.final_price, prev.final_price)) changes.push(`Price ${rs(prev.final_price)} → ${rs(next.final_price)}`);
  if (!same(next.worker_share, prev.worker_share)) changes.push(`Worker share ${rs(prev.worker_share)} → ${rs(next.worker_share)}`);
  if ((next.paid_via ?? null) !== (prev.paid_via ?? null) && Number(next.amount_received) === Number(prev.amount_received)) {
    changes.push(`Paid by ${PAID[prev.paid_via] ?? 'not set'} → ${PAID[next.paid_via] ?? 'not set'}`);
  }
  if ((next.collected_by ?? null) !== (prev.collected_by ?? null)) changes.push(`Collected by ${prev.collected_by ?? 'not set'} → ${next.collected_by ?? 'not set'}`);
  if (!same(next.rating, prev.rating)) changes.push(`Rating ${prev.rating ?? 'not set'} → ${next.rating ?? 'not set'}`);
  if (changes.length) logEvent(next.id, 'change', changes.join('; '));
  if (Number(next.amount_received) !== Number(prev.amount_received) || next.payment_status !== prev.payment_status) {
    logEvent(next.id, 'payment', next.payment_status === 'waived' ? 'Payment waived' : `Received ${rs(next.amount_received)}${next.paid_via ? ` by ${next.paid_via}` : ''}`);
  }
  return next;
}

const demo = {
  session: async () => ({ user: { id: ME } }),
  onAuthChange: () => () => {},
  sendCode: async () => {},
  verifyCode: async () => {},
  signOut: async () => { window.location.search = ''; },
  me: async () => ({ isTeam: true, role: 'admin', id: ME, name: 'Demo team', twoStep: true, hasAuthenticator: true }),
  startTwoStep: async () => ({}),
  checkTwoStep: async () => {},
  workerHistory: async () => [],
  team: async () => [{ id: ME, full_name: 'Demo team' }],
  trades: async () => clone(store.trades),
  async jobs() {
    await wait();
    return store.jobs.slice().sort((a, b) => b.created_at.localeCompare(a.created_at)).map(demoJoin);
  },
  async createJob(job) {
    await wait();
    if (!job.client_id) throw new ApiError('Choose or add the client first.');
    const row = applyJobRules({
      id: uid(), job_number: ++store.lastNumber, status: 'new', urgency: 'normal', professional_id: null,
      quoted_price: null, final_price: null, worker_share: null, amount_received: 0, payment_status: 'unpaid',
      paid_via: null, collected_by: null, rating: null, cancel_reason: null, scheduled_for: null, location: null,
      created_by: ME, created_at: new Date().toISOString(), ...job,
    }, null);
    store.jobs.push(row);
    return demoJoin(row);
  },
  async updateJob(id, patch) {
    await wait();
    const i = store.jobs.findIndex((j) => j.id === id);
    const next = applyJobRules({ ...store.jobs[i], ...patch }, store.jobs[i]);
    store.jobs[i] = next;
    return demoJoin(next);
  },
  events: async (jobId) => clone(store.events.filter((e) => e.job_id === jobId)),
  async addNote(jobId, note) { await wait(); logEvent(jobId, 'note', note); },
  async clients() { await wait(); return clone(store.clients).sort((a, b) => a.name.localeCompare(b.name)); },
  async saveClient(client) {
    await wait();
    const row = { ...client, name: client.name.trim(), phone: cleanPhone(client.phone) };
    if (client.id) {
      const i = store.clients.findIndex((c) => c.id === client.id);
      store.clients[i] = { ...store.clients[i], ...row };
      return clone(store.clients[i]);
    }
    const created = { ...row, id: uid(), created_at: new Date().toISOString() };
    store.clients.push(created);
    return clone(created);
  },
  async workers() { await wait(); return clone(store.workers).sort((a, b) => a.full_name.localeCompare(b.full_name)); },
  async saveWorker(w) {
    await wait();
    const phone = cleanPhone(w.phone);
    if (store.workers.some((x) => x.phone === phone && x.id !== w.id)) throw new ApiError('A worker with this phone number is already saved.');
    const row = { ...w, full_name: w.full_name.trim(), phone };
    if (w.id) {
      const i = store.workers.findIndex((x) => x.id === w.id);
      store.workers[i] = { ...store.workers[i], ...row };
      return w.id;
    }
    const id = uid();
    store.workers.push({ ...row, id, has_app: false, created_at: new Date().toISOString() });
    return id;
  },
};

export const api = isDemo ? demo : real;
export const isConfigured = isDemo || Boolean(supabase);
