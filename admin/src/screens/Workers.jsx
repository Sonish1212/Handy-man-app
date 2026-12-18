import { useEffect, useMemo, useState } from 'react';

import { useDesk } from '../desk';
import { api } from '../lib/api';
import { isMobile, money, nepalWhen, showPhone } from '../lib/format';
import { ContactButtons, Field, Panel } from '../components/ui';

// Someone who joined the Pro app on a number the team saved: phone them to
// make sure it's really them (audit HMA-09). Shown for two weeks.
const justLinked = (w) => w.linked_at && Date.now() - new Date(w.linked_at).getTime() < 14 * 86400000;

const CHECK = {
  verified: { label: 'Checked', tone: 'done' },
  pending: { label: 'Not checked yet', tone: 'attention' },
  suspended: { label: 'Stopped', tone: 'muted' },
};

export default function Workers() {
  const { workers, trades, jobs } = useDesk();
  const [editing, setEditing] = useState(null);   // a worker, or {} for a new one
  const [query, setQuery] = useState('');
  const [trade, setTrade] = useState('');

  const stats = useMemo(() => {
    const by = {};
    for (const j of jobs) {
      if (!j.professional_id) continue;
      const s = (by[j.professional_id] ??= { done: 0, open: 0, earned: 0, ratings: [] });
      if (j.status === 'done') { s.done += 1; s.earned += Number(j.worker_share ?? 0); if (j.rating) s.ratings.push(j.rating); }
      else if (j.status !== 'cancelled') s.open += 1;
    }
    return by;
  }, [jobs]);

  const tradeName = (id) => trades.find((t) => t.id === id)?.name;
  const q = query.trim().toLowerCase();
  const shown = workers
    .filter((w) => !trade || w.trades.includes(trade))
    .filter((w) => !q || [w.full_name, w.area, w.phone].some((v) => v?.toLowerCase().includes(q)));

  return (
    <>
      <h1>Workers</h1>
      <p className="lede">Everyone you can send to a job. Add workers you’ve found, even if they don’t use the app.</p>
      <div className="toolbar">
        <input className="grow" type="search" placeholder="Search name, area or phone" aria-label="Search workers" value={query} onChange={(e) => setQuery(e.target.value)} />
        <select aria-label="Trade" value={trade} onChange={(e) => setTrade(e.target.value)} style={{ width: 'auto' }}>
          <option value="">All trades</option>
          {trades.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <button className="btn primary" onClick={() => setEditing({})}>Add a worker</button>
      </div>
      <div className="tablewrap">
        {shown.length === 0 ? (
          <div className="empty"><p>{workers.length ? 'No workers match.' : 'No workers yet. Add the first person you’ve found.'}</p></div>
        ) : (
          <table>
            <thead><tr><th>Worker</th><th>Trades</th><th>Checked</th><th className="num">Jobs done</th><th className="num">Rating</th><th className="num">Earned with us</th></tr></thead>
            <tbody>
              {shown.map((w) => {
                const s = stats[w.id] ?? { done: 0, open: 0, earned: 0, ratings: [] };
                const rating = s.ratings.length ? (s.ratings.reduce((a, b) => a + b, 0) / s.ratings.length).toFixed(1) : '—';
                return (
                  <tr key={w.id} tabIndex={0} onClick={() => setEditing(w)} onKeyDown={(e) => { if (e.key === 'Enter') setEditing(w); }}>
                    <td>
                      <strong>{w.full_name}</strong>{!w.is_available && <span className="badge tone-muted" style={{ marginLeft: 8 }}>Away</span>}
                      {justLinked(w) && <span className="badge tone-attention" style={{ marginLeft: 8 }}>Just joined the app: phone to check</span>}
                      <span className="sub">{[w.area, showPhone(w.phone)].filter(Boolean).join(', ')}{w.has_app ? ', uses the Pro app' : ''}</span>
                    </td>
                    <td>{w.trades.map(tradeName).filter(Boolean).join(', ') || <span className="sub">None set</span>}</td>
                    <td><span className={`badge tone-${CHECK[w.verification_status].tone}`}>{CHECK[w.verification_status].label}</span></td>
                    <td className="num">{s.done}{s.open ? <span className="sub">{s.open} open</span> : null}</td>
                    <td className="num">{rating}</td>
                    <td className="num">{money(s.earned)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      {editing && <WorkerForm worker={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function WorkerForm({ worker, onClose }) {
  const { trades, reload, notify, me } = useDesk();
  const isNew = !worker.id;
  const founder = me.role === 'admin';
  // What the database lets staff change (audits R2-02, R2-05); the form
  // matches it so nobody fills in fields that won't save.
  const staffOnAppWorker = !founder && Boolean(worker.has_app);
  const stoppedByFounder = !founder && !isNew && worker.verification_status === 'suspended';
  const [f, setF] = useState({
    id: worker.id, has_app: worker.has_app ?? false,
    full_name: worker.full_name ?? '', phone: worker.phone ?? '', area: worker.area ?? 'Sauraha',
    trades: worker.trades ?? [], verification_status: worker.verification_status ?? 'pending',
    is_available: worker.is_available ?? true, notes: worker.notes ?? '',
    reference_name: worker.reference_name ?? '', reference_relation: worker.reference_relation ?? '', reference_phone: worker.reference_phone ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const toggleTrade = (id) => setF({ ...f, trades: f.trades.includes(id) ? f.trades.filter((t) => t !== id) : [...f.trades, id] });

  const save = async (e) => {
    e.preventDefault();
    setError(null);
    if (!isMobile(f.phone)) return setError('Enter the worker’s Nepali mobile number (98… or 97…).');
    if (!f.trades.length && !staffOnAppWorker) return setError('Choose at least one trade.');
    if (staffOnAppWorker && worker.notes && !f.notes.trim().startsWith(worker.notes.trim())) {
      return setError('You can add to the notes, but not change or remove what is already there.');
    }
    setBusy(true);
    try {
      await api.saveWorker(f, { keepReferences: staffOnAppWorker });
      await reload();
      notify(isNew ? `${f.full_name} added.` : 'Worker saved.');
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Panel title={isNew ? 'Add a worker' : f.full_name} sub={isNew ? 'Someone you can send to jobs.' : f.has_app ? 'Joined through the Pro app.' : 'Added by the team.'} onClose={onClose}>
      {!isNew && <ContactButtons phone={worker.phone} />}
      <form onSubmit={save} style={{ marginTop: isNew ? 0 : 16 }}>
        {error && <div className="form-error" role="alert">{error}</div>}
        <div className="row2">
          <Field label="Full name"><input type="text" required value={f.full_name} onChange={set('full_name')} disabled={staffOnAppWorker} /></Field>
          <Field label="Mobile number"><input type="tel" required value={f.phone} onChange={set('phone')} disabled={f.has_app} /></Field>
        </div>
        {staffOnAppWorker && (
          <p className="lede" style={{ margin: '0 0 14px' }}>This worker uses the Pro app. You can mark them away and add notes; ask a founder to change anything else.</p>
        )}
        {worker.linked_at && (
          <p className="lede" style={{ margin: '0 0 14px' }}>Joined the Pro app {nepalWhen(worker.linked_at, true)} on the number we saved. Phone them to check it’s really them.</p>
        )}
        <Field label="Area they work in" hint="Sauraha, Ratnanagar, Bharatpur…"><input type="text" value={f.area} onChange={set('area')} disabled={staffOnAppWorker} /></Field>
        <div className="field">
          <span>Trades</span>
          <div className="chips">
            {trades.map((t) => <button type="button" key={t.id} className="chip" aria-pressed={f.trades.includes(t.id)} disabled={staffOnAppWorker} onClick={() => toggleTrade(t.id)}>{t.name}</button>)}
          </div>
        </div>
        <section>
          <h3>Checking them</h3>
          {!staffOnAppWorker && (
            <div className="row3">
              <Field label="Reference name"><input type="text" value={f.reference_name} onChange={set('reference_name')} /></Field>
              <Field label="Who they are"><input type="text" placeholder="Hotel owner, shop" value={f.reference_relation} onChange={set('reference_relation')} /></Field>
              <Field label="Reference phone"><input type="tel" value={f.reference_phone} onChange={set('reference_phone')} /></Field>
            </div>
          )}
          {f.has_app ? (
            <p className="lede" style={{ margin: '0 0 14px' }}>This worker applied in the Pro app; approve or stop them there, where their documents are.</p>
          ) : (
            <Field label="Status" hint={stoppedByFounder ? 'Stopped. Only a founder can let them take jobs again.' : 'Mark as checked after a video call, real work photos and a reference you phoned.'}>
              <select value={f.verification_status} onChange={set('verification_status')} disabled={stoppedByFounder}>
                <option value="pending">Not checked yet</option>
                <option value="verified">Checked, okay to send</option>
                <option value="suspended">Stopped, don’t send</option>
              </select>
            </Field>
          )}
          <label className="check"><input type="checkbox" checked={f.is_available} onChange={(e) => setF({ ...f, is_available: e.target.checked })} /> Available for jobs</label>
          <Field label="Notes for the team" hint={staffOnAppWorker ? 'Add to the end; what’s there stays.' : 'Rates, strengths, when to call, anything to watch.'}>
            <textarea value={f.notes} onChange={set('notes')} />
          </Field>
        </section>
        {founder && !isNew && <WorkerHistory workerId={worker.id} />}
        <div className="actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : isNew ? 'Add worker' : 'Save worker'}</button>
        </div>
      </form>
    </Panel>
  );
}

// Every change to this worker, who made it and when (founders only; audit R2-02).
function WorkerHistory({ workerId }) {
  const { teamName } = useDesk();
  const [events, setEvents] = useState(null);
  useEffect(() => {
    let live = true;
    api.workerHistory(workerId).then((rows) => { if (live) setEvents(rows); }).catch(() => { if (live) setEvents([]); });
    return () => { live = false; };
  }, [workerId]);
  if (!events?.length) return null;
  return (
    <section>
      <h3>Changes</h3>
      <ol className="timeline">
        {events.map((e) => (
          <li key={e.id} className="k-change">
            <div>{e.note}</div>
            <div className="when">{nepalWhen(e.created_at)}, {e.created_by ? teamName(e.created_by) : 'automatic'}</div>
          </li>
        ))}
      </ol>
    </section>
  );
}
