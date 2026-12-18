import { useEffect, useRef } from 'react';

import { PAYMENT, STATUS, showPhone, telLink, whatsappLink } from '../lib/format';

export function Logo({ size = 28 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="#2f7d4f" />
      <path d="M19.5 8.5a5 5 0 0 0-6.3 6.3l-5.4 5.4a2 2 0 0 0 2.8 2.8l5.4-5.4a5 5 0 0 0 6.3-6.3l-3 3-2.4-.4-.4-2.4z" fill="#f3f5f2" />
    </svg>
  );
}

export const StatusBadge = ({ status }) => <span className={`badge tone-${STATUS[status].tone}`}>{STATUS[status].label}</span>;
export const PayBadge = ({ status }) => <span className={`badge tone-${PAYMENT[status].tone}`}>{PAYMENT[status].label}</span>;
export function UrgencyBadge({ urgency }) {
  if (urgency === 'emergency') return <span className="badge tone-urgent">Emergency</span>;
  if (urgency === 'today') return <span className="badge tone-attention">Today</span>;
  return null;
}

export function Toast({ text, onDone }) {
  useEffect(() => {
    const t = setTimeout(onDone, 3200);
    return () => clearTimeout(t);
  }, [onDone]);
  return <div className="toast" role="status">{text}</div>;
}

// A sheet that slides in from the right. Esc or the scrim closes it.
export function Panel({ title, sub, onClose, children, actions }) {
  const ref = useRef(null);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    ref.current?.querySelector('input, select, textarea, button')?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="panel" role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <header>
          <div>
            <h2>{title}</h2>
            {sub && <div className="sub">{sub}</div>}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            {actions}
            <button className="btn quiet" onClick={onClose} aria-label="Close">Close</button>
          </div>
        </header>
        <div className="body">{children}</div>
      </aside>
    </>
  );
}

export function Field({ label, hint, error, children }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {error ? <small className="error-text">{error}</small> : hint ? <small>{hint}</small> : null}
    </label>
  );
}

export function ContactButtons({ phone }) {
  if (!phone) return null;
  const wa = whatsappLink(phone);
  return (
    <div className="contact">
      <a className="btn" href={telLink(phone)}>Call {showPhone(phone)}</a>
      {wa && <a className="btn" href={wa} target="_blank" rel="noreferrer">WhatsApp</a>}
    </div>
  );
}

// Numbers typed into money fields: empty means "not set yet".
export const toNumber = (v) => (v === '' || v === null || v === undefined ? null : Number(v));
