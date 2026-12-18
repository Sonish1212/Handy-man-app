import { useCallback, useEffect, useMemo, useState } from 'react';

import { api, isConfigured, withWorkers } from './lib/api';
import { isDemo } from './lib/supabase';
import { localTime, nepalDay, nepalTime } from './lib/format';
import { DeskContext, moneyOwed, needsWorker } from './desk';
import { Logo, Toast } from './components/ui';
import SignIn from './screens/SignIn';
import TwoStep from './screens/TwoStep';
import Today from './screens/Today';
import Jobs from './screens/Jobs';
import Workers from './screens/Workers';
import Clients from './screens/Clients';
import Money from './screens/Money';
import JobPanel from './screens/JobPanel';
import JobForm from './screens/JobForm';

const ROUTES = {
  today: { label: 'Today', Screen: Today },
  jobs: { label: 'Jobs', Screen: Jobs },
  workers: { label: 'Workers', Screen: Workers },
  clients: { label: 'Clients', Screen: Clients },
  money: { label: 'Money', Screen: Money },
};
const routeFromHash = () => {
  const name = window.location.hash.replace(/^#\/?/, '').split('?')[0];
  return ROUTES[name] ? name : 'today';
};

export default function App() {
  const [session, setSession] = useState(undefined);
  const [me, setMe] = useState(null);
  const [meError, setMeError] = useState(null);

  useEffect(() => {
    if (!isConfigured) return undefined;
    api.session().then(setSession);
    return api.onAuthChange(setSession);
  }, []);

  const loadMe = useCallback(() => api.me().then(setMe).catch((e) => setMeError(e.message)), []);
  useEffect(() => {
    if (!session) { setMe(null); return; }
    loadMe();
  }, [session, loadMe]);

  if (!isConfigured) {
    return (
      <div className="signin"><div className="box">
        <h1>Not connected</h1>
        <p>The admin page can’t find the Supabase settings. Check that handyman-mobile/.env.local exists, then restart it. To look around with sample data, open it with <a href="?demo">?demo</a> at the end of the address.</p>
      </div></div>
    );
  }
  if (session === undefined || (session && !me && !meError)) return <p className="loading">Loading…</p>;
  if (!session) return <SignIn />;
  if (meError) {
    return <div className="signin"><div className="box"><h1>Couldn’t check your account</h1><p>{meError}</p>
      <button className="btn" onClick={() => api.signOut()}>Sign out</button></div></div>;
  }
  if (!me.isTeam) {
    return (
      <div className="signin"><div className="box">
        <h1>This page is for the team</h1>
        <p>You’re signed in as {me.name}, which isn’t a team account. Ask Sonish to give this account team access, or sign in with a different email.</p>
        <button className="btn primary" onClick={() => api.signOut()}>Sign out</button>
      </div></div>
    );
  }
  // The Desk opens only after the authenticator app code (audit HMA-04).
  if (!me.twoStep) return <TwoStep me={me} onDone={loadMe} />;
  return <Desk me={me} />;
}

// Signs out after 30 minutes without using the page, so a Desk left open on a
// shared or lost computer closes itself (audit HMA-04).
const IDLE_LIMIT_MS = 30 * 60 * 1000;
function useIdleSignOut() {
  useEffect(() => {
    if (isDemo) return undefined;
    let last = Date.now();
    const seen = () => { last = Date.now(); };
    const events = ['pointerdown', 'keydown', 'scroll', 'touchstart'];
    events.forEach((e) => window.addEventListener(e, seen, { passive: true }));
    const timer = setInterval(() => { if (Date.now() - last > IDLE_LIMIT_MS) api.signOut(); }, 60 * 1000);
    return () => {
      events.forEach((e) => window.removeEventListener(e, seen));
      clearInterval(timer);
    };
  }, []);
}

function Desk({ me }) {
  const [route, setRoute] = useState(routeFromHash);
  const [data, setData] = useState({ jobs: [], workers: [], clients: [], trades: [], team: [] });
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [openJobId, setOpenJobId] = useState(null);
  const [newJob, setNewJob] = useState(null);   // null, or a prefill object
  const [toast, setToast] = useState(null);
  useIdleSignOut();

  useEffect(() => {
    const onHash = () => setRoute(routeFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const reload = useCallback(async () => {
    try {
      const [jobs, workers, clients, trades, team] = await Promise.all([api.jobs(), api.workers(), api.clients(), api.trades(), api.team()]);
      setData({ jobs: withWorkers(jobs, workers), workers, clients, trades, team });
      setLoadError(null);
    } catch (e) {
      setLoadError(e.message);
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    reload();
    // Keep three people in three places looking at the same picture.
    const timer = setInterval(() => { if (document.visibilityState === 'visible') reload(); }, 30000);
    return () => clearInterval(timer);
  }, [reload]);

  const desk = useMemo(() => ({
    ...data, me, reload,
    notify: (text) => setToast({ text, at: Date.now() }),
    openJob: setOpenJobId,
    startJob: (prefill = {}) => setNewJob(prefill),
    putJob: (saved) => setData((d) => {
      const [job] = withWorkers([saved], d.workers);
      return { ...d, jobs: d.jobs.some((j) => j.id === job.id) ? d.jobs.map((j) => (j.id === job.id ? job : j)) : [job, ...d.jobs] };
    }),
    teamName: (id) => data.team.find((t) => t.id === id)?.full_name || data.team.find((t) => t.id === id)?.email || (id === me.id ? me.name : 'Team'),
  }), [data, me, reload]);

  const counts = { today: data.jobs.filter(needsWorker).length, money: data.jobs.filter(moneyOwed).length };
  const { Screen } = ROUTES[route];

  return (
    <DeskContext.Provider value={desk}>
      <div className="shell">
        <aside className="side">
          <div className="brand"><Logo /> Handyman Desk</div>
          <nav className="nav" aria-label="Sections">
            {Object.entries(ROUTES).map(([key, r]) => (
              <a key={key} href={`#/${key}`} aria-current={route === key ? 'page' : undefined}>
                {r.label}
                {counts[key] ? <span className="count" aria-label={`${counts[key]} need attention`}>{counts[key]}</span> : null}
              </a>
            ))}
          </nav>
          <div className="side-foot">
            <div className="who">{me.name}{me.role === 'staff' ? <span style={{ opacity: 0.75, fontWeight: 400 }}> (staff)</span> : null}</div>
            <button onClick={() => api.signOut()}>Sign out</button>
          </div>
        </aside>
        <div className="main">
          <header className="topbar">
            <SaurahaClock />
            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              {isDemo && <span className="demo-flag">Demo: sample data, nothing is saved</span>}
              <button className="btn primary big" onClick={() => setNewJob({})}>Record a job</button>
            </div>
          </header>
          <main className="content">
            {loadError && <div className="banner" role="alert">{loadError} <button className="btn" onClick={reload}>Try again</button></div>}
            {loaded ? <Screen /> : <p className="loading">Loading jobs…</p>}
          </main>
        </div>
      </div>
      {openJobId && <JobPanel jobId={openJobId} onClose={() => setOpenJobId(null)} />}
      {newJob && (
        <JobForm prefill={newJob} onClose={() => setNewJob(null)}
          onCreated={(job) => { setNewJob(null); desk.putJob(job); setOpenJobId(job.id); desk.notify(`Job ${job.job_number} recorded.`); }} />
      )}
      {toast && <Toast key={toast.at} text={toast.text} onDone={() => setToast(null)} />}
    </DeskContext.Provider>
  );
}

// Every time on this page is Sauraha time; the team works from Australia.
function SaurahaClock() {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="clock" aria-live="off">
      <span className="place">In Sauraha it’s</span>
      <span className="time">{nepalTime(now)}</span>
      <span className="day">{nepalDay(now)}</span>
      <span className="yours">Your time {localTime(now)}</span>
    </div>
  );
}
