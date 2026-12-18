import { useMemo, useState } from 'react';

import { moneyOwed, owedAmount, useDesk } from '../desk';
import { money, nepalWhen } from '../lib/format';
import { PayBadge } from '../components/ui';

const PERIODS = {
  week: { label: 'Last 7 days', days: 7 },
  month: { label: 'Last 30 days', days: 30 },
  all: { label: 'All time', days: null },
};

export default function Money() {
  const { jobs, workers, openJob } = useDesk();
  const [period, setPeriod] = useState('month');

  const done = useMemo(() => {
    const days = PERIODS[period].days;
    const since = days ? Date.now() - days * 86400000 : 0;
    return jobs.filter((j) => j.status === 'done' && new Date(j.done_at).getTime() >= since);
  }, [jobs, period]);

  const sum = (list, f) => list.reduce((s, j) => s + Number(f(j) ?? 0), 0);
  const billed = sum(done, (j) => j.final_price);
  const received = sum(done, (j) => j.amount_received);
  const ours = sum(done, (j) => j.our_share);
  const unpriced = done.filter((j) => j.final_price == null).length;
  const owed = jobs.filter(moneyOwed).sort((a, b) => (a.done_at ?? '').localeCompare(b.done_at ?? ''));

  // Cash a worker collected belongs partly to us: what they still have to hand over.
  const heldByWorkers = useMemo(() => {
    const by = {};
    for (const j of done) {
      if (j.collected_by !== 'worker' || !j.professional_id || j.our_share == null) continue;
      const share = Math.min(Number(j.amount_received ?? 0), Number(j.final_price ?? 0)) - Number(j.worker_share ?? 0);
      if (share > 0) by[j.professional_id] = (by[j.professional_id] ?? 0) + share;
    }
    return Object.entries(by).map(([id, amount]) => ({ worker: workers.find((w) => w.id === id), amount })).sort((a, b) => b.amount - a.amount);
  }, [done, workers]);

  return (
    <>
      <h1>Money</h1>
      <p className="lede">What finished jobs earned, and what is still to collect.</p>
      <div className="toolbar">
        <div className="tabs" role="group" aria-label="Period">
          {Object.entries(PERIODS).map(([k, p]) => <button key={k} aria-pressed={period === k} onClick={() => setPeriod(k)}>{p.label}</button>)}
        </div>
      </div>
      <div className="totals">
        <div><div className="v">{done.length}</div><div className="l">jobs done</div></div>
        <div><div className="v">{money(billed)}</div><div className="l">charged to clients</div></div>
        <div><div className="v">{money(received)}</div><div className="l">received</div></div>
        <div className="owed"><div className="v">{money(Math.max(0, billed - received))}</div><div className="l">not received yet</div></div>
        <div className="ours"><div className="v">{money(ours)}</div><div className="l">our share</div></div>
      </div>
      {unpriced > 0 && <p className="banner">{unpriced} finished {unpriced === 1 ? 'job has' : 'jobs have'} no final price yet, so the totals are low. Open {unpriced === 1 ? 'it' : 'them'} from Jobs → Done.</p>}

      <h2>Still to collect from clients</h2>
      <div className="tablewrap" style={{ marginBottom: 28 }}>
        {owed.length === 0 ? <div className="empty"><p>Nothing to collect. Every finished job is paid.</p></div> : (
          <table>
            <thead><tr><th>Job</th><th>Client</th><th>Finished</th><th>Who collects</th><th>Status</th><th className="num">Still owed</th></tr></thead>
            <tbody>
              {owed.map((j) => (
                <tr key={j.id} tabIndex={0} onClick={() => openJob(j.id)} onKeyDown={(e) => { if (e.key === 'Enter') openJob(j.id); }}>
                  <td className="jobno">{j.job_number}</td>
                  <td><strong>{j.client?.name}</strong><span className="sub">{j.problem}</span></td>
                  <td>{nepalWhen(j.done_at)}</td>
                  <td>{j.collected_by === 'worker' ? j.worker?.full_name ?? 'Worker' : j.collected_by === 'team' ? 'Us' : <span className="sub">Not decided</span>}</td>
                  <td><PayBadge status={j.payment_status} /></td>
                  <td className="num" style={{ color: 'var(--brick)', fontWeight: 600 }}>{money(owedAmount(j))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <h2>Our share in money workers collected</h2>
      <p className="lede" style={{ marginBottom: 12 }}>When a worker collects the payment, part of it is ours. Check these amounts against what each worker has passed on ({PERIODS[period].label.toLowerCase()}).</p>
      <div className="tablewrap">
        {heldByWorkers.length === 0 ? <div className="empty"><p>No worker is holding our share.</p></div> : (
          <table>
            <thead><tr><th>Worker</th><th className="num">Our share they hold</th></tr></thead>
            <tbody>
              {heldByWorkers.map(({ worker, amount }) => (
                <tr key={worker?.id ?? amount}><td>{worker?.full_name ?? 'Unknown worker'}</td><td className="num">{money(amount)}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
