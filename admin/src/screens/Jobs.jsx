import { useMemo, useState } from 'react';

import { needsWorker, outNow, useDesk } from '../desk';
import { money, nepalWhen } from '../lib/format';
import { PayBadge, StatusBadge, UrgencyBadge } from '../components/ui';

const VIEWS = {
  open: { label: 'Open', test: (j) => j.status !== 'done' && j.status !== 'cancelled' },
  waiting: { label: 'Needs a worker', test: needsWorker },
  out: { label: 'Out now', test: outNow },
  done: { label: 'Done', test: (j) => j.status === 'done' },
  cancelled: { label: 'Cancelled', test: (j) => j.status === 'cancelled' },
  all: { label: 'All', test: () => true },
};

export default function Jobs() {
  const { jobs, trades, openJob, startJob } = useDesk();
  const [view, setView] = useState('open');
  const [query, setQuery] = useState('');
  const [trade, setTrade] = useState('');

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return jobs.filter(VIEWS[view].test)
      .filter((j) => !trade || j.service_id === trade)
      .filter((j) => !q || [j.client?.name, j.problem, j.worker?.full_name, j.location, String(j.job_number)].some((v) => v?.toLowerCase().includes(q)));
  }, [jobs, view, query, trade]);

  return (
    <>
      <h1>Jobs</h1>
      <p className="lede">Every job the team has recorded. Click a job to follow it up.</p>
      <div className="toolbar">
        <div className="tabs" role="group" aria-label="Show">
          {Object.entries(VIEWS).map(([k, v]) => (
            <button key={k} aria-pressed={view === k} onClick={() => setView(k)}>{v.label}</button>
          ))}
        </div>
        <input className="grow" type="search" placeholder="Search client, problem, worker or job number" aria-label="Search jobs" value={query} onChange={(e) => setQuery(e.target.value)} />
        <select aria-label="Trade" value={trade} onChange={(e) => setTrade(e.target.value)} style={{ width: 'auto' }}>
          <option value="">All trades</option>
          {trades.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </div>
      <div className="tablewrap">
        {shown.length === 0 ? (
          <div className="empty">
            <p>{jobs.length ? 'No jobs match this view.' : 'No jobs recorded yet.'}</p>
            {!jobs.length && <button className="btn primary" onClick={() => startJob({})}>Record a job</button>}
          </div>
        ) : (
          <table>
            <thead>
              <tr><th>Job</th><th>Client and problem</th><th>Worker</th><th>When (Sauraha)</th><th>Status</th><th className="num">Price</th></tr>
            </thead>
            <tbody>
              {shown.map((j) => (
                <tr key={j.id} tabIndex={0} onClick={() => openJob(j.id)} onKeyDown={(e) => { if (e.key === 'Enter') openJob(j.id); }}>
                  <td className="jobno">{j.job_number}</td>
                  <td>
                    <strong>{j.client?.name}</strong> <UrgencyBadge urgency={j.urgency} />
                    <span className="sub">{j.service?.name ? `${j.service.name}: ` : ''}{j.problem}</span>
                  </td>
                  <td>{j.worker?.full_name ?? <span className="sub">None yet</span>}</td>
                  <td>{j.scheduled_for ? nepalWhen(j.scheduled_for) : <span className="sub">Recorded {nepalWhen(j.created_at, true)}</span>}</td>
                  <td><StatusBadge status={j.status} />{j.status === 'done' && <div style={{ marginTop: 4 }}><PayBadge status={j.payment_status} /></div>}</td>
                  <td className="num">{money(j.final_price ?? j.quoted_price)}{j.final_price == null && j.quoted_price != null && <span className="sub">quoted</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
