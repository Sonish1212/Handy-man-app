import { moneyOwed, needsWorker, outNow, owedAmount, useDesk } from '../desk';
import { ago, money, nepalWhen } from '../lib/format';
import { UrgencyBadge } from '../components/ui';

const URGENCY_ORDER = { emergency: 0, today: 1, normal: 2 };

export default function Today() {
  const { jobs, openJob, startJob } = useDesk();

  const waiting = jobs.filter(needsWorker)
    .sort((a, b) => URGENCY_ORDER[a.urgency] - URGENCY_ORDER[b.urgency] || a.created_at.localeCompare(b.created_at));
  const moving = jobs.filter(outNow)
    .sort((a, b) => (a.scheduled_for ?? a.assigned_at ?? '').localeCompare(b.scheduled_for ?? b.assigned_at ?? ''));
  const owed = jobs.filter(moneyOwed).sort((a, b) => (a.done_at ?? '').localeCompare(b.done_at ?? ''));

  const weekAgo = Date.now() - 7 * 86400000;
  const doneThisWeek = jobs.filter((j) => j.status === 'done' && new Date(j.done_at).getTime() > weekAgo);
  const earned = doneThisWeek.reduce((s, j) => s + Number(j.our_share ?? 0), 0);
  const ratings = doneThisWeek.filter((j) => j.rating);
  const avgRating = ratings.length ? ratings.reduce((s, j) => s + j.rating, 0) / ratings.length : null;

  if (!jobs.length) {
    return (
      <div className="empty">
        <h1>No jobs yet</h1>
        <p>When a hotel, restaurant or home calls with something to fix, record it here so everyone sees it.</p>
        <button className="btn primary big" onClick={() => startJob({})}>Record the first job</button>
      </div>
    );
  }

  return (
    <>
      <h1>Today</h1>
      <p className="lede">What needs someone right now. Times are Sauraha time.</p>
      <div className="board">
        <Queue tone="q-attention" title="Needs a worker" items={waiting} empty="Every job has a worker."
          render={(j) => (
            <>
              <div className="top"><span className="who">{j.client?.name}</span><UrgencyBadge urgency={j.urgency} /></div>
              <div className="what">{j.service?.name ? `${j.service.name}: ` : ''}{j.problem}</div>
              <div className="meta">Job {j.job_number}, called in {ago(j.created_at)}{j.scheduled_for ? `, wanted ${nepalWhen(j.scheduled_for, true)}` : ''}</div>
            </>
          )} onOpen={openJob} />
        <Queue tone="q-moving" title="Out now" items={moving} empty="Nobody is out on a job."
          render={(j) => (
            <>
              <div className="top"><span className="who">{j.worker?.full_name}</span><span className="badge tone-info">{j.status === 'in_progress' ? 'Working' : 'On the way'}</span></div>
              <div className="what">{j.client?.name}: {j.problem}</div>
              <div className="meta">Job {j.job_number}{j.scheduled_for ? `, ${nepalWhen(j.scheduled_for, true)}` : ''}</div>
            </>
          )} onOpen={openJob} />
        <Queue tone="q-money" title="Money to collect" items={owed} empty="Everything done has been paid."
          render={(j) => (
            <>
              <div className="top"><span className="who">{j.client?.name}</span><strong>{money(owedAmount(j))}</strong></div>
              <div className="what">{j.problem}</div>
              <div className="meta">Job {j.job_number}, done {ago(j.done_at)}{j.collected_by === 'worker' ? `, ${j.worker?.full_name ?? 'worker'} collects` : ''}</div>
            </>
          )} onOpen={openJob} />
      </div>
      <div className="week" aria-label="Last 7 days">
        <span><strong>{doneThisWeek.length}</strong> jobs done in the last 7 days</span>
        <span><strong>{money(earned)}</strong> our share</span>
        <span><strong>{avgRating ? avgRating.toFixed(1) : '—'}</strong> average client rating</span>
      </div>
    </>
  );
}

function Queue({ tone, title, items, empty, render, onOpen }) {
  return (
    <section className={`queue ${tone}`} aria-label={title}>
      <header><h2>{title}</h2><span className="n">{items.length}</span></header>
      {items.length === 0 ? <p className="empty-line">{empty}</p> : items.map((j) => (
        <button key={j.id} className="qrow" onClick={() => onOpen(j.id)}>{render(j)}</button>
      ))}
    </section>
  );
}
