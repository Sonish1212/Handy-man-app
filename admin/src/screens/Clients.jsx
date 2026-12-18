import { useMemo, useState } from 'react';

import { owedAmount, useDesk } from '../desk';
import { api } from '../lib/api';
import { CLIENT_KINDS, money, nepalWhen, showPhone } from '../lib/format';
import { ContactButtons, Field, Panel, StatusBadge } from '../components/ui';

export default function Clients() {
  const { clients, jobs } = useDesk();
  const [editing, setEditing] = useState(null);
  const [query, setQuery] = useState('');

  const stats = useMemo(() => {
    const by = {};
    for (const j of jobs) {
      const s = (by[j.client_id] ??= { count: 0, owed: 0, last: null });
      s.count += 1;
      if (j.status === 'done') s.owed += owedAmount(j);
      if (!s.last || j.created_at > s.last) s.last = j.created_at;
    }
    return by;
  }, [jobs]);

  const q = query.trim().toLowerCase();
  const shown = clients.filter((c) => !q || [c.name, c.contact_name, c.area, c.phone].some((v) => v?.toLowerCase().includes(q)));

  return (
    <>
      <h1>Clients</h1>
      <p className="lede">Hotels, restaurants and homes that call you. Each one keeps its job history.</p>
      <div className="toolbar">
        <input className="grow" type="search" placeholder="Search name, contact, area or phone" aria-label="Search clients" value={query} onChange={(e) => setQuery(e.target.value)} />
        <button className="btn primary" onClick={() => setEditing({})}>Add a client</button>
      </div>
      <div className="tablewrap">
        {shown.length === 0 ? (
          <div className="empty"><p>{clients.length ? 'No clients match.' : 'No clients yet. They’re added when you record their first job, or here.'}</p></div>
        ) : (
          <table>
            <thead><tr><th>Client</th><th>Contact</th><th className="num">Jobs</th><th>Last job</th><th className="num">Still owes</th></tr></thead>
            <tbody>
              {shown.map((c) => {
                const s = stats[c.id] ?? { count: 0, owed: 0, last: null };
                return (
                  <tr key={c.id} tabIndex={0} onClick={() => setEditing(c)} onKeyDown={(e) => { if (e.key === 'Enter') setEditing(c); }}>
                    <td><strong>{c.name}</strong><span className="sub">{CLIENT_KINDS[c.kind]}{c.area ? `, ${c.area}` : ''}</span></td>
                    <td>{c.contact_name || <span className="sub">—</span>}<span className="sub">{showPhone(c.phone)}</span></td>
                    <td className="num">{s.count}</td>
                    <td>{s.last ? nepalWhen(s.last) : <span className="sub">None yet</span>}</td>
                    <td className="num" style={{ color: s.owed ? 'var(--brick)' : undefined }}>{s.owed ? money(s.owed) : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      {editing && <ClientPanel client={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function ClientPanel({ client, onClose }) {
  const { jobs, reload, notify, openJob, startJob } = useDesk();
  const isNew = !client.id;
  const [f, setF] = useState({
    id: client.id, name: client.name ?? '', kind: client.kind ?? 'hotel', contact_name: client.contact_name ?? '',
    phone: client.phone ?? '', area: client.area ?? 'Sauraha', address: client.address ?? '', notes: client.notes ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const theirJobs = jobs.filter((j) => j.client_id === client.id);

  const save = async (e) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      await api.saveClient({ ...f, contact_name: f.contact_name.trim() || null, area: f.area.trim() || null, address: f.address.trim() || null, notes: f.notes.trim() || null });
      await reload();
      notify(isNew ? `${f.name.trim()} added.` : 'Client saved.');
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Panel title={isNew ? 'Add a client' : client.name} sub={isNew ? 'A business or home you work for.' : `${CLIENT_KINDS[client.kind]}${client.area ? `, ${client.area}` : ''}`} onClose={onClose}
      actions={!isNew && <button className="btn" onClick={() => { onClose(); startJob({ client_id: client.id }); }}>New job</button>}>
      {!isNew && <ContactButtons phone={client.phone} />}
      {!isNew && (
        <section style={{ marginTop: 18 }}>
          <h3>Jobs ({theirJobs.length})</h3>
          {theirJobs.length === 0 ? <p>No jobs yet.</p> : (
            <ol className="timeline">
              {theirJobs.map((j) => (
                <li key={j.id}>
                  <button className="btn quiet" style={{ padding: 0, textAlign: 'left' }} onClick={() => { onClose(); openJob(j.id); }}>
                    Job {j.job_number}: {j.problem}
                  </button>
                  <div className="when">{nepalWhen(j.created_at)} <StatusBadge status={j.status} /></div>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}
      <form onSubmit={save}>
        <section>
          <h3>Details</h3>
          {error && <div className="form-error" role="alert">{error}</div>}
          <div className="row2">
            <Field label="Business or person"><input type="text" required minLength={2} value={f.name} onChange={set('name')} /></Field>
            <Field label="Type">
              <select value={f.kind} onChange={set('kind')}>
                {Object.entries(CLIENT_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </Field>
          </div>
          <div className="row2">
            <Field label="Contact person"><input type="text" value={f.contact_name} onChange={set('contact_name')} /></Field>
            <Field label="Phone" hint="Mobile or landline."><input type="tel" value={f.phone} onChange={set('phone')} /></Field>
          </div>
          <div className="row2">
            <Field label="Area"><input type="text" value={f.area} onChange={set('area')} /></Field>
            <Field label="Address or directions"><input type="text" value={f.address} onChange={set('address')} /></Field>
          </div>
          <Field label="Notes for the team" hint="How they pay, gate times, who to ask for."><textarea value={f.notes} onChange={set('notes')} /></Field>
          <div className="actions">
            <button type="button" className="btn" onClick={onClose}>Cancel</button>
            <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : isNew ? 'Add client' : 'Save client'}</button>
          </div>
        </section>
      </form>
    </Panel>
  );
}
