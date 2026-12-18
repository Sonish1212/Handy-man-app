import { useState } from 'react';

import { api } from '../lib/api';
import { Field, Logo } from '../components/ui';

// Team accounts only: an email code, no passwords, no sign-ups here.
export default function SignIn() {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const send = async (e) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      await api.sendCode(email.trim().toLowerCase());
      setSent(true);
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
      await api.verifyCode(email.trim().toLowerCase(), code.trim());
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <div className="signin">
      <div className="box">
        <div className="brand"><Logo size={32} /> Handyman Desk</div>
        {!sent ? (
          <form onSubmit={send}>
            <h1>Sign in</h1>
            <p className="lede">For the Handyman team. We’ll email you a sign-in code.</p>
            {error && <div className="form-error" role="alert">{error}</div>}
            <Field label="Email">
              <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </Field>
            <button className="btn primary big" style={{ width: '100%' }} disabled={busy}>{busy ? 'Sending…' : 'Email me a code'}</button>
          </form>
        ) : (
          <form onSubmit={verify}>
            <h1>Check your email</h1>
            <p className="lede">If {email} is a team email, a sign-in code is on its way. It works once, for a few minutes.</p>
            {error && <div className="form-error" role="alert">{error}</div>}
            <Field label="Code">
              <input type="text" inputMode="numeric" autoComplete="one-time-code" required value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 10))} />
            </Field>
            <button className="btn primary big" style={{ width: '100%' }} disabled={busy || code.length < 6}>{busy ? 'Checking…' : 'Sign in'}</button>
            <button type="button" className="btn quiet" style={{ marginTop: 10 }} onClick={() => { setSent(false); setCode(''); setError(null); }}>
              Use a different email
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
