import { useCallback, useEffect, useState } from 'react';

import { busyNote, owedAmount, useDesk } from '../desk';
import { api } from '../lib/api';
import { CLIENT_KINDS, PAID_VIA, URGENCY, fromNepalInput, money, nepalWhen, toNepalInput } from '../lib/format';
import { ContactButtons, Field, Panel, PayBadge, StatusBadge, UrgencyBadge, toNumber } from '../components/ui';

export default function JobPanel({ jobId, onClose }) {
  const desk = useDesk();
  const job = desk.jobs.find((j) => j.id === jobId);
  const [events, setEvents] = useState([]);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const loadEvents = useCallback(() => api.events(jobId).then(setEvents).catch(() => {}), [jobId]);
  useEffect(() => { loadEvents(); }, [loadEvents, job?.updated_at]);

  if (!job) return null;

  const update = async (patch, message) => {
    setBusy(true); setError(null);
    try {
      const saved = await api.updateJob(job.id, patch);
      desk.putJob(saved);
      if (message) desk.notify(message);
      return true;
    } catch (err) {
      setError(err.message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel
      title={`Job ${job.job_number}: ${job.client?.name ?? ''}`}
      sub={<span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}><StatusBadge status={job.status} /><UrgencyBadge urgency={job.urgency} />{job.status === 'done' && <PayBadge status={job.payment_status} />}</span>}
      onClose={onClose}
    >
      {error && <div className="form-error" role="alert">{error}</div>}
      <Progress job={job} busy={busy} update={update} />
      <WorkerSection job={job} busy={busy} update={update} />
      <Details job={job} busy={busy} update={update} />
      <ClientSection job={job} />
      {job.status !== 'cancelled' && <MoneySection key={job.updated_at} job={job} busy={busy} update={update} />}
      <History jobId={job.id} events={events} reload={loadEvents} />
    </Panel>
  );
}

// The next step, as one obvious button.
function Progress({ job, busy, update }) {
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  if (job.status === 'cancelled') {
    return (
      <section>
        <h3>Cancelled</h3>
        <p>{job.cancel_reason}</p>
        <button className="btn" disabled={busy} onClick={() => update({ status: job.professional_id ? 'assigned' : 'new', cancel_reason: null }, 'Job reopened.')}>Reopen job</button>
      </section>
    );
  }
  const next = {
    assigned: { label: 'Worker has started', patch: { status: 'in_progress' }, msg: 'Marked as working.' },
    in_progress: { label: 'Work is done', patch: { status: 'done' }, msg: 'Marked as done. Now record the money.' },
  }[job.status];
  return (
    <section>
      <h3>Next step</h3>
      <div className="steps">
        {job.status === 'new' && <p style={{ margin: 0 }}>Choose a worker below and call them.</p>}
        {next && <button className="btn primary" disabled={busy} onClick={() => update(next.patch, next.msg)}>{next.label}</button>}
        {job.status === 'assigned' && <button className="btn" disabled={busy} onClick={() => update({ status: 'done' }, 'Marked as done. Now record the money.')}>Work is done</button>}
        {job.status === 'done' && <p style={{ margin: 0 }}>Finished {nepalWhen(job.done_at, true)}. {owedAmount(job) > 0 ? `${money(owedAmount(job))} still to collect.` : ''}</p>}
        {job.status === 'done' && <button className="btn quiet" disabled={busy} onClick={() => update({ status: 'in_progress' }, 'Job reopened.')}>Not done after all</button>}
        {job.status !== 'done' && !cancelling && <button className="btn danger quiet" onClick={() => setCancelling(true)}>Cancel job</button>}
      </div>
      {cancelling && (
        <form style={{ marginTop: 12 }} onSubmit={async (e) => { e.preventDefault(); if (await update({ status: 'cancelled', cancel_reason: reason.trim() }, 'Job cancelled.')) setCancelling(false); }}>
          <Field label="Why is it cancelled?" hint="For example: client fixed it themselves, no worker free.">
            <input type="text" required value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <div className="actions">
            <button type="button" className="btn" onClick={() => setCancelling(false)}>Keep the job</button>
            <button className="btn danger" disabled={busy || !reason.trim()}>Cancel job</button>
          </div>
        </form>
      )}
    </section>
  );
}

function WorkerSection({ job, busy, update }) {
  const { workers, jobs } = useDesk();
  const worker = workers.find((w) => w.id === job.professional_id);
  const fitting = workers
    .filter((w) => w.verification_status !== 'suspended')
    .sort((a, b) => Number(b.trades.includes(job.service_id)) - Number(a.trades.includes(job.service_id)) || Number(b.is_available) - Number(a.is_available));
  const locked = job.status === 'done' || job.status === 'cancelled';
  return (
    <section>
      <h3>Worker</h3>
      {worker ? (
        <>
          <p style={{ margin: 0 }}><strong>{worker.full_name}</strong>{worker.area ? `, ${worker.area}` : ''}{worker.verification_status !== 'verified' && <span className="badge tone-attention" style={{ marginLeft: 8 }}>Not checked yet</span>}</p>
          <ContactButtons phone={worker.phone} />
        </>
      ) : <p style={{ margin: '0 0 8px' }}>No worker yet.</p>}
      {!locked && (
        <Field label={worker ? 'Change worker' : 'Choose a worker'}>
          <select value={job.professional_id ?? ''} disabled={busy}
            onChange={(e) => update({ professional_id: e.target.value || null }, e.target.value ? 'Worker saved. Give them a call.' : 'Worker removed.')}>
            <option value="">{worker ? 'Remove worker' : 'Choose…'}</option>
            {fitting.map((w) => (
              <option key={w.id} value={w.id}>
                {w.full_name}{w.trades.includes(job.service_id) ? '' : ' (other trade)'}{w.is_available ? '' : ' (away)'}{w.verification_status === 'verified' ? '' : ' (not checked)'}{busyNote(jobs, w.id, job.id)}
              </option>
            ))}
          </select>
        </Field>
      )}
    </section>
  );
}

function Details({ job, busy, update }) {
  const { trades } = useDesk();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(null);
  const start = () => {
    setForm({ service_id: job.service_id ?? '', problem: job.problem, location: job.location ?? '', urgency: job.urgency, when: toNepalInput(job.scheduled_for) });
    setEditing(true);
  };
  if (!editing) {
    return (
      <section>
        <h3>The job</h3>
        <dl className="kv">
          <dt>Trade</dt><dd>{job.service?.name ?? 'Not set'}</dd>
          <dt>Problem</dt><dd>{job.problem}</dd>
          {job.location && <><dt>Where</dt><dd>{job.location}</dd></>}
          <dt>Urgency</dt><dd>{URGENCY[job.urgency]}</dd>
          <dt>Agreed time</dt><dd>{job.scheduled_for ? `${nepalWhen(job.scheduled_for)} Sauraha time` : 'Not agreed yet'}</dd>
          <dt>Recorded</dt><dd>{nepalWhen(job.created_at)}</dd>
        </dl>
        <button className="btn quiet" style={{ marginTop: 6 }} onClick={start}>Edit details</button>
      </section>
    );
  }
  return (
    <section>
      <h3>The job</h3>
      <form onSubmit={async (e) => {
        e.preventDefault();
        const ok = await update({ service_id: form.service_id || null, problem: form.problem.trim(), location: form.location.trim() || null, urgency: form.urgency, scheduled_for: fromNepalInput(form.when) }, 'Details saved.');
        if (ok) setEditing(false);
      }}>
        <Field label="Trade">
          <select value={form.service_id} onChange={(e) => setForm({ ...form, service_id: e.target.value })}>
            <option value="">Not set</option>
            {trades.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </Field>
        <Field label="Problem"><textarea required value={form.problem} onChange={(e) => setForm({ ...form, problem: e.target.value })} /></Field>
        <div className="row2">
          <Field label="Where exactly"><input type="text" value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} /></Field>
          <Field label="Urgency">
            <select value={form.urgency} onChange={(e) => setForm({ ...form, urgency: e.target.value })}>
              {Object.entries(URGENCY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Agreed time (Sauraha time)"><input type="datetime-local" value={form.when} onChange={(e) => setForm({ ...form, when: e.target.value })} /></Field>
        <div className="actions">
          <button type="button" className="btn" onClick={() => setEditing(false)}>Cancel</button>
          <button className="btn primary" disabled={busy}>Save details</button>
        </div>
      </form>
    </section>
  );
}

function ClientSection({ job }) {
  const c = job.client;
  if (!c) return null;
  return (
    <section>
      <h3>Client</h3>
      <p style={{ margin: 0 }}><strong>{c.name}</strong>, {CLIENT_KINDS[c.kind]}{c.area ? ` in ${c.area}` : ''}{c.contact_name ? `. Ask for ${c.contact_name}.` : ''}</p>
      <ContactButtons phone={c.phone} />
    </section>
  );
}

function MoneySection({ job, busy, update }) {
  const [f, setF] = useState({
    quoted_price: job.quoted_price ?? '', final_price: job.final_price ?? '', worker_share: job.worker_share ?? '',
    amount_received: job.amount_received ? job.amount_received : '', paid_via: job.paid_via ?? '', collected_by: job.collected_by ?? '',
    rating: job.rating ?? '',
  });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const price = toNumber(f.final_price);
  const share = toNumber(f.worker_share);
  const ours = price != null && share != null ? price - share : null;
  const save = (e) => {
    e.preventDefault();
    update({
      quoted_price: toNumber(f.quoted_price), final_price: price, worker_share: share,
      amount_received: toNumber(f.amount_received) ?? 0, paid_via: f.paid_via || null, collected_by: f.collected_by || null,
      rating: toNumber(f.rating), payment_status: job.payment_status === 'waived' ? 'unpaid' : job.payment_status,
    }, 'Money saved.');
  };
  return (
    <section>
      <h3>Money</h3>
      <form onSubmit={save}>
        <div className="money-grid">
          <Field label="Quoted (Rs)"><input type="number" min="0" step="10" value={f.quoted_price} onChange={set('quoted_price')} /></Field>
          <Field label="Final price (Rs)"><input type="number" min="0" step="10" value={f.final_price} onChange={set('final_price')} /></Field>
          <Field label="Worker gets (Rs)"><input type="number" min="0" step="10" value={f.worker_share} onChange={set('worker_share')} /></Field>
        </div>
        <div className="calc">
          <span>Our share</span>
          <strong style={{ color: ours != null && ours < 0 ? 'var(--brick)' : undefined }}>{ours == null ? 'Fill in price and worker share' : money(ours)}</strong>
        </div>
        <div className="money-grid">
          <Field label="Received so far (Rs)"><input type="number" min="0" step="10" value={f.amount_received} onChange={set('amount_received')} /></Field>
          <Field label="Paid by">
            <select value={f.paid_via} onChange={set('paid_via')}>
              <option value="">Not yet</option>
              {Object.entries(PAID_VIA).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
          <Field label="Who collects">
            <select value={f.collected_by} onChange={set('collected_by')}>
              <option value="">Not decided</option>
              <option value="worker">The worker</option>
              <option value="team">Us (team)</option>
            </select>
          </Field>
        </div>
        {job.status === 'done' && (
          <Field label="How happy was the client?">
            <select value={f.rating} onChange={set('rating')}>
              <option value="">Not asked yet</option>
              <option value="5">5, very happy</option>
              <option value="4">4, happy</option>
              <option value="3">3, okay</option>
              <option value="2">2, unhappy</option>
              <option value="1">1, very unhappy</option>
            </select>
          </Field>
        )}
        <div className="actions">
          {job.payment_status !== 'waived' && job.status === 'done' && (
            <button type="button" className="btn quiet" disabled={busy} onClick={() => update({ payment_status: 'waived' }, 'Marked as no charge.')}>No charge for this job</button>
          )}
          <button className="btn primary" disabled={busy}>Save money</button>
        </div>
      </form>
    </section>
  );
}

function History({ jobId, events, reload }) {
  const { teamName } = useDesk();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const add = async (e) => {
    e.preventDefault();
    if (!note.trim()) return;
    setBusy(true);
    try {
      await api.addNote(jobId, note.trim());
      setNote('');
      reload();
    } finally {
      setBusy(false);
    }
  };
  return (
    <section>
      <h3>History and notes</h3>
      <ol className="timeline">
        {events.map((e) => (
          <li key={e.id} className={`k-${e.kind}`}>
            <div>{e.note}</div>
            <div className="when">{nepalWhen(e.created_at)}, {teamName(e.created_by)}</div>
          </li>
        ))}
      </ol>
      <form className="note-form" onSubmit={add}>
        <label className="visually-hidden" htmlFor="note">Add a note</label>
        <input id="note" type="text" placeholder="Add a note, e.g. called Ram, he’s on the way" value={note} onChange={(e) => setNote(e.target.value)} />
        <button className="btn" disabled={busy || !note.trim()}>Add note</button>
      </form>
    </section>
  );
}
