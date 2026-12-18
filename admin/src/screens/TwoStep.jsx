import { useState } from 'react';

import { api } from '../lib/api';
import { Field, Logo } from '../components/ui';

// Second sign-in step for team accounts (audit HMA-04). The email code proves
// you can read the inbox; this code proves you also have your phone. The
// database shows Desk data only after both.
//
// First time: scan a QR code with an authenticator app (Google Authenticator,
// Microsoft Authenticator, 1Password…), then type the 6-digit code it shows.
// After that: just type the code.
export default function TwoStep({ me, onDone }) {
  const [setup, setSetup] = useState(null);   // { factorId, qr, secret } while adding the app
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const firstTime = !me.hasAuthenticator;

  const begin = async () => {
    setBusy(true); setError(null);
    try {
      setSetup(await api.startTwoStep());
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const verify = async (e) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      await api.checkTwoStep(code.trim(), setup?.factorId);
      await onDone();
    } catch (err) {
      setError(err.message);
      setCode('');
      setBusy(false);
    }
  };

  const codeForm = (
    <form onSubmit={verify}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <Field label="6-digit code from the app">
        <input type="text" inputMode="numeric" autoComplete="one-time-code" required autoFocus value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
      </Field>
      <button className="btn primary big" style={{ width: '100%' }} disabled={busy || code.length !== 6}>
        {busy ? 'Checking…' : 'Open the Desk'}
      </button>
    </form>
  );

  return (
    <div className="signin">
      <div className="box">
        <div className="brand"><Logo size={32} /> Handyman Desk</div>
        {!firstTime ? (
          <>
            <h1>One more step</h1>
            <p className="lede">Open your authenticator app and type the code for Handyman Desk.</p>
            {codeForm}
          </>
        ) : !setup ? (
          <>
            <h1>Protect your team account</h1>
            <p className="lede">
              The Desk holds clients’ and workers’ phone numbers, so it needs two steps: the email code, and a code
              from an authenticator app on your phone. You set this up once. Install Google Authenticator or Microsoft
              Authenticator first if you don’t have one.
            </p>
            {error && <div className="form-error" role="alert">{error}</div>}
            <button className="btn primary big" style={{ width: '100%' }} onClick={begin} disabled={busy}>
              {busy ? 'Getting ready…' : 'Set up the authenticator app'}
            </button>
          </>
        ) : (
          <>
            <h1>Scan this code</h1>
            <p className="lede">In the authenticator app, add an account and scan this QR code. Then type the 6-digit code it shows.</p>
            <img src={setup.qr} alt="QR code for the authenticator app" width={180} height={180} style={{ display: 'block', margin: '0 auto 12px', background: '#fff' }} />
            <p className="lede" style={{ fontSize: 13 }}>
              Can’t scan? Choose “enter a setup key” in the app and type: <code style={{ wordBreak: 'break-all' }}>{setup.secret}</code>
            </p>
            {codeForm}
          </>
        )}
        <button type="button" className="btn quiet" style={{ marginTop: 10 }} onClick={() => api.signOut()}>
          Sign out{me.name ? ` (${me.name})` : ''}
        </button>
      </div>
    </div>
  );
}
