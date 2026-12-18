import { useMemo, useState } from 'react';

import { busyNote, useDesk } from '../desk';
import { api } from '../lib/api';
import { CLIENT_KINDS, URGENCY, fromNepalInput, showPhone } from '../lib/format';
import { Field, Panel, toNumber } from '../components/ui';

// Built to fill in while the client is still on the phone: who, what, how
// urgent. Everything else can be added later.
export default function JobForm({ prefill, onClose, onCreated }) {
  const { clients, trades, workers, jobs, reload } = useDesk();
  const [clientId, setClientId] = useState(prefill.client_id ?? null);
  const [clientQuery, setClientQuery] = useState('');
  const [newClient, setNewClient] = useState(null);   // { name, kind, phone, contact_name, area }
  const [serviceId, setServiceId] = useState(prefill.service_id ?? null);
  const [problem, setProblem] = useState('');
  const [location, setLocation] = useState('');
  const [urgency, setUrgency] = useState('normal');
  const [when, setWhen] = useState('');
  const [quote, setQuote] = useState('');
  const [workerId, setWorkerId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const client = clients.find((c) => c.id === clientId);
  const matches = useMemo(() => {
    const q = clientQuery.trim().toLowerCase();
    if (!q) return clients.slice(0, 6);
    const digits = q.replace(/\D/g, '');
    return clients.filter((c) => c.name.toLowerCase().includes(q) || (digits.length >= 3 && (c.phone ?? '').replace(/\D/g, '').includes(digits))).slice(0, 6);
  }, [clients, clientQuery]);

  const fitting = workers.filter((w) => w.verification_status !== 'suspended' && (!serviceId || w.trades.includes(serviceId)));

  const save = async (e) => {
    e.preventDefault();
    setError(null);
    if (!clientId && !newClient?.name?.trim()) return setError('Choose the client, or add them as a new client.');
    if (problem.trim().length < 3) return setError('Write what needs fixing.');
    setBusy(true);
    try {
      let id = clientId;
      if (!id) {
        const created = await api.saveClient({ ...newClient, name: newClient.name.trim() });
        id = created.id;
      }
      const job = await api.createJob({
        client_id: id, service_id: serviceId, problem: problem.trim(), location: location.trim() || null,
        urgency, scheduled_for: fromNepalInput(when), quoted_price: toNumber(quote), professional_id: workerId || null,
      });
      if (!clientId) reload();
      onCreated(job);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Panel title="Record a job" sub="Fill in what you know now; you can add the rest later." onClose={onClose}>
      <form onSubmit={save}>
        {error && <div className="form-error" role="alert">{error}</div>}

        <section>
          <h3>Who called</h3>
          {client ? (
            <div className="calc">
              <span><strong>{client.name}</strong> <span className="sub">{CLIENT_KINDS[client.kind]}{client.area ? `, ${client.area}` : ''}</span></span>
              <button type="button" className="btn quiet" onClick={() => setClientId(null)}>Change</button>
            </div>
          ) : newClient ? (
            <>
              <div className="row2">
                <Field label="Business or person"><input type="text" required value={newClient.name} onChange={(e) => setNewClient({ ...newClient, name: e.target.value })} /></Field>
                <Field label="Type">
                  <select value={newClient.kind} onChange={(e) => setNewClient({ ...newClient, kind: e.target.value })}>
                    {Object.entries(CLIENT_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </Field>
              </div>
              <div className="row3">
                <Field label="Phone"><input type="tel" value={newClient.phone} onChange={(e) => setNewClient({ ...newClient, phone: e.target.value })} /></Field>
                <Field label="Contact person"><input type="text" value={newClient.contact_name} onChange={(e) => setNewClient({ ...newClient, contact_name: e.target.value })} /></Field>
                <Field label="Area"><input type="text" value={newClient.area} onChange={(e) => setNewClient({ ...newClient, area: e.target.value })} /></Field>
              </div>
              <button type="button" className="btn quiet" onClick={() => setNewClient(null)}>Pick a saved client instead</button>
            </>
          ) : (
            <>
              <Field label="Find the client" hint="Type a name or phone number.">
                <input type="search" value={clientQuery} onChange={(e) => setClientQuery(e.target.value)} />
              </Field>
              <div className="chips" style={{ marginBottom: 10 }}>
                {matches.map((c) => (
                  <button type="button" key={c.id} className="chip" onClick={() => setClientId(c.id)}>
                    {c.name}{c.phone ? ` (${showPhone(c.phone)})` : ''}
                  </button>
                ))}
              </div>
              <button type="button" className="btn" onClick={() => setNewClient({ name: clientQuery.trim(), kind: 'hotel', phone: /\d{6,}/.test(clientQuery.replace(/\D/g, '')) ? clientQuery : '', contact_name: '', area: 'Sauraha' })}>
                Add a new client{clientQuery.trim() ? `: ${clientQuery.trim()}` : ''}
              </button>
            </>
          )}
        </section>

        <section>
          <h3>What needs fixing</h3>
          <div className="field">
            <span>Trade</span>
            <div className="chips">
              {trades.map((t) => (
                <button type="button" key={t.id} className="chip" aria-pressed={serviceId === t.id} onClick={() => setServiceId(serviceId === t.id ? null : t.id)}>{t.name}</button>
              ))}
            </div>
          </div>
          <Field label="The problem, in the client’s words">
            <textarea required value={problem} onChange={(e) => setProblem(e.target.value)} />
          </Field>
          <Field label="Where exactly" hint="Room number, kitchen, roof…">
            <input type="text" value={location} onChange={(e) => setLocation(e.target.value)} />
          </Field>
        </section>

        <section>
          <h3>When</h3>
          <div className="field">
            <span>How urgent</span>
            <div className="chips">
              {Object.entries(URGENCY).map(([k, v]) => (
                <button type="button" key={k} className={`chip${k === 'emergency' ? ' urgent' : ''}`} aria-pressed={urgency === k} onClick={() => setUrgency(k)}>{v}</button>
              ))}
            </div>
          </div>
          <div className="row2">
            <Field label="Agreed time (Sauraha time)" hint="Leave empty if not agreed yet.">
              <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
            </Field>
            <Field label="Price quoted to client (Rs)" hint="Optional.">
              <input type="number" min="0" step="10" value={quote} onChange={(e) => setQuote(e.target.value)} />
            </Field>
          </div>
        </section>

        <section>
          <h3>Worker</h3>
          <Field label="Send a worker now" hint={serviceId ? 'Workers who do this trade.' : 'Pick a trade above to narrow the list.'}>
            <select value={workerId} onChange={(e) => setWorkerId(e.target.value)}>
              <option value="">Not yet, find one later</option>
              {fitting.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.full_name}{w.area ? `, ${w.area}` : ''}{w.verification_status !== 'verified' ? ' (not checked yet)' : ''}{w.is_available ? '' : ' (away)'}{busyNote(jobs, w.id)}
                </option>
              ))}
            </select>
          </Field>
        </section>

        <div className="actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary big" disabled={busy}>{busy ? 'Saving…' : 'Save job'}</button>
        </div>
      </form>
    </Panel>
  );
}
