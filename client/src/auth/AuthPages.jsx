import { useEffect, useRef, useState } from 'react';
import { Activity, ArrowRight, ChartNoAxesCombined, Eye, EyeOff, LockKeyhole, ReceiptText, ShieldCheck } from 'lucide-react';
import { Button } from '../components/ui.jsx';
import { authErrorMessage } from './session-controller.js';
import { validateCredentials } from './validation.js';

export function AuthFrame({ children }) {
  return <div className="auth-layout">
    <aside className="auth-aside" aria-label="CashRescue AI">
      <a className="brand" href="#login"><span className="brand-mark"><Activity size={24} aria-hidden="true" /></span><span>CashRescue <span className="brand-ai">AI</span></span></a>
      <div className="auth-intro">
        <span className="auth-eyebrow">CLARITY FOR YOUR CASH FLOW</span>
        <h2>Plan ahead.<br />Stay in control.</h2>
        <p>A clearer view of your business finances, one decision at a time.</p>
        <ul className="auth-benefits">
          <li><ChartNoAxesCombined size={20} aria-hidden="true" /><span>See your next 30 days<strong>Understand when cash may run short.</strong></span></li>
          <li><ReceiptText size={20} aria-hidden="true" /><span>Find a way forward<strong>Compare early invoice collection scenarios.</strong></span></li>
          <li><ShieldCheck size={20} aria-hidden="true" /><span>Your own workspace<strong>Keep your business ledger separate.</strong></span></li>
        </ul>
      </div>
      <p className="auth-aside-foot">Cash-flow planning for small businesses.</p>
    </aside>
    <main id="auth-content" className="auth-main">{children}</main>
  </div>;
}

export function AuthPage({ registration = false, controller, notice = '', onRegistered }) {
  const [values, setValues] = useState({ email: '', password: '', confirmPassword: '' });
  const [fields, setFields] = useState({});
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [visible, setVisible] = useState(false);
  const heading = useRef(null), summary = useRef(null), mounted = useRef(true);
  useEffect(() => { mounted.current = true; heading.current?.focus(); return () => { mounted.current = false; }; }, []);
  useEffect(() => { if (error) summary.current?.focus(); }, [error]);
  const change = (event) => {
    const { name, value } = event.target;
    setValues((previous) => ({ ...previous, [name]: value }));
    setFields((previous) => ({ ...previous, [name]: undefined })); setError('');
  };
  async function submit(event) {
    event.preventDefault(); if (pending) return;
    const checked = validateCredentials(values, registration); setFields(checked.fields);
    if (!checked.values) { setError('Please check the highlighted fields.'); return; }
    setPending(true); setError('');
    try {
      await (registration ? controller.register(checked.values) : controller.login(checked.values));
      if (mounted.current && registration) {
        setValues({ email: '', password: '', confirmPassword: '' });
        onRegistered();
      }
    } catch (problem) {
      if (!mounted.current || problem.name === 'AbortError') return;
      setError(authErrorMessage(problem));
      const next = {};
      for (const issue of problem.fields ?? []) if (['email', 'password'].includes(issue.field)) next[issue.field] = issue.message;
      setFields(next);
      setValues((previous) => ({ ...previous, password: '', confirmPassword: '' }));
    } finally { if (mounted.current) setPending(false); }
  }
  const inputProps = (name) => ({ id: name, name, value: values[name], onChange: change, disabled: pending,
    'aria-invalid': !!fields[name], 'aria-describedby': fields[name] ? name + '-error' : name === 'password' ? 'password-help' : undefined });
  const fieldError = (name) => fields[name] && <p id={name + '-error'} className="auth-field-error">{fields[name]}</p>;
  return <AuthFrame><section className="auth-card" aria-labelledby="auth-title">
    <div className="auth-kicker"><LockKeyhole size={15} aria-hidden="true" />Private workspace</div>
    <h1 id="auth-title" ref={heading} tabIndex={-1}>{registration ? 'Create your account' : 'Welcome back'}</h1>
    <p className="auth-subtitle">{registration ? 'Start a separate workspace for your business.' : 'Sign in to continue to your business workspace.'}</p>
    {notice && <p className="auth-notice" role="status">{notice}</p>}
    {error && <p className="auth-error" role="alert" ref={summary} tabIndex={-1}>{error}</p>}
    <form onSubmit={submit} noValidate aria-busy={pending}>
      <div className="auth-field"><label htmlFor="email">Email address</label><input {...inputProps('email')} type="email" autoComplete="username" inputMode="email" maxLength={320} autoCapitalize="none" spellCheck={false} placeholder="you@business.com" required />{fieldError('email')}</div>
      <div className="auth-field"><label htmlFor="password">Password</label><div className="auth-password">
        <input {...inputProps('password')} type={visible ? 'text' : 'password'} autoComplete={registration ? 'new-password' : 'current-password'} maxLength={256} required />
        <button type="button" className="auth-eye" aria-label={visible ? 'Hide password' : 'Show password'} aria-pressed={visible} onClick={() => setVisible(!visible)} disabled={pending}>{visible ? <EyeOff size={19} aria-hidden="true" /> : <Eye size={19} aria-hidden="true" />}</button>
      </div><p id="password-help" className="auth-help">{registration ? 'Use 15–128 characters. A memorable passphrase works well.' : 'Use the password you chose when creating your account.'}</p>{fieldError('password')}</div>
      {registration && <div className="auth-field"><label htmlFor="confirmPassword">Confirm password</label><input {...inputProps('confirmPassword')} type={visible ? 'text' : 'password'} autoComplete="new-password" maxLength={256} required />{fieldError('confirmPassword')}</div>}
      <Button type="submit" variant="primary" className="auth-submit" disabled={pending}>{pending ? (registration ? 'Submitting…' : 'Signing in…') : (registration ? 'Create account' : 'Sign in')}<ArrowRight size={17} aria-hidden="true" /></Button>
      <span className="sr-only" role="status">{pending ? 'Please wait. Your request is being processed.' : ''}</span>
    </form>
    <p className="auth-switch">{registration ? 'Already have an account?' : 'New to CashRescue AI?'} <a href={registration ? '#login' : '#register'}>{registration ? 'Sign in' : 'Create an account'}</a></p>
    <p className="auth-footnote">{registration ? 'After submitting, continue to sign in. For privacy, the response is the same for new and existing email addresses.' : 'Your session stays in this browser. Sign out when using a shared device.'}</p>
  </section></AuthFrame>;
}

export function SessionScreen({ phase, error, onRetry }) {
  const heading = useRef(null);
  useEffect(() => { heading.current?.focus(); }, [phase]);
  const busy = ['checking', 'rechecking', 'suspended', 'signing-out'].includes(phase);
  const remote = phase === 'remote-signout';
  return <AuthFrame><section className="auth-card auth-status" aria-labelledby="session-title">
    <span className="auth-status-icon"><ShieldCheck size={26} aria-hidden="true" /></span>
    <h1 id="session-title" ref={heading} tabIndex={-1}>{phase === 'signing-out' ? 'Signing out' : remote ? 'Sign-out in progress' : busy ? 'Checking your session' : phase === 'logout-error' ? 'Sign-out needs a retry' : 'Workspace unavailable'}</h1>
    <p role={error ? 'alert' : 'status'}>{error || (remote ? 'Another tab is signing out. Your workspace has been hidden.' : 'Please wait while we securely prepare your workspace.')}</p>
    {!busy && <Button variant="primary" onClick={onRetry}>{phase === 'logout-error' || remote ? 'Retry sign out' : 'Try again'}</Button>}
  </section></AuthFrame>;
}
