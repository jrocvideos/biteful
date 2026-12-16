import { useState, useEffect } from 'react';

/* One sign-in for every Boufet staff page (/cto, /cgo). Uses the person's normal Boufet account;
   what they can open is decided by their role on the server (admin, cgo, bizdev), so access can be
   granted or removed in the database and takes effect immediately. Includes "Forgot password?". */

const API = 'https://api.boufet.com';
export const STAFF_TOKEN_KEY = 'boufet_staff_token';
export type StaffMe = { id: string; email: string; role: string; name: string };

export const staffSignOut = () => { try { localStorage.removeItem(STAFF_TOKEN_KEY); } catch { /* ignore */ } };

const checkStaff = async (token: string): Promise<StaffMe> => {
  const r = await fetch(`${API}/api/staff/me`, { headers: { Authorization: `Bearer ${token}` } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { const e: any = new Error(d.error || `Error ${r.status}`); e.status = r.status; throw e; }
  return d;
};

export const StaffLogin = ({ title, subtitle, allowed, onAuthed }: {
  title: string; subtitle: string; allowed: string[]; onAuthed: (me: StaffMe) => void;
}) => {
  const [mode, setMode] = useState<'login' | 'forgot' | 'sent'>('login');
  const [email, setEmail] = useState('');
  const [pass, setPass] = useState('');
  const [show, setShow] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(true);

  const accept = (me: StaffMe) => {
    if (me.role === 'admin' || allowed.includes(me.role)) { onAuthed(me); return true; }
    setErr("This account doesn't have access to this page. Ask Jose.");
    return false;
  };

  // Already signed in on this device? Re-check with the server.
  useEffect(() => {
    let token = '';
    try { token = localStorage.getItem(STAFF_TOKEN_KEY) || ''; } catch { /* ignore */ }
    if (!token) { setChecking(false); return; }
    checkStaff(token).then(me => { if (!accept(me)) setChecking(false); }).catch(() => { staffSignOut(); setChecking(false); });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const login = async () => {
    if (!email.trim() || !pass) return setErr('Enter your email and password.');
    setBusy(true); setErr('');
    try {
      const r = await fetch(`${API}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: email.trim().toLowerCase(), password: pass }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.token) throw new Error(d.error || 'Could not sign in.');
      const me = await checkStaff(d.token);
      try { localStorage.setItem(STAFF_TOKEN_KEY, d.token); } catch { /* ignore */ }
      accept(me);
    } catch (e: any) {
      setErr(e.status === 403 ? "This account doesn't have staff access. Ask Jose." : e.message || 'Could not sign in.');
    } finally { setBusy(false); }
  };

  const forgot = async () => {
    const clean = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return setErr('Enter the email you sign in with.');
    setBusy(true); setErr('');
    try {
      const r = await fetch(`${API}/api/auth/forgot-password`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: clean }) });
      if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || 'Something went wrong. Please try again.'); }
      setMode('sent');
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const field = 'w-full px-4 py-3.5 bg-gray-800 border border-gray-700 rounded-xl text-white text-base focus:outline-none focus:ring-2 focus:ring-teal-500/50';
  if (checking) return <div className="min-h-[100dvh] bg-gray-950 flex items-center justify-center text-gray-500 text-sm">Checking sign-in…</div>;

  return (
    <div className="min-h-[100dvh] bg-gray-950 flex items-center justify-center px-5 py-10">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <div className="w-16 h-16 rounded-2xl bg-teal-600 flex items-center justify-center font-bold text-3xl text-white mx-auto mb-4">B</div>
          <h1 className="text-2xl font-bold text-white">{mode === 'login' ? title : 'Reset your password'}</h1>
          <p className="text-gray-400 text-sm mt-1">{mode === 'login' ? subtitle : "We'll email you a link to choose a new one"}</p>
        </div>
        <div className="bg-gray-900 border border-gray-800 rounded-2xl p-5 space-y-4">
          {mode === 'sent' ? (<>
            <p className="text-sm text-teal-300 bg-teal-500/10 border border-teal-500/30 rounded-xl p-3">If an account exists for <b>{email.trim().toLowerCase()}</b>, a reset link is on its way. It expires in 1 hour — check spam too.</p>
            <button onClick={() => { setMode('login'); setErr(''); }} className="w-full py-4 bg-teal-600 text-white font-bold rounded-xl">Back to sign in</button>
          </>) : (<>
            <div><label className="text-xs text-gray-400 mb-1 block">Email</label>
              <input type="email" inputMode="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} onKeyDown={e => e.key === 'Enter' && (mode === 'login' ? login() : forgot())} placeholder="you@email.com" className={field} /></div>
            {mode === 'login' && <div><div className="flex justify-between items-center mb-1"><label className="text-xs text-gray-400">Password</label>
                <button type="button" onClick={() => { setMode('forgot'); setErr(''); }} className="text-xs text-teal-400 py-1">Forgot password?</button></div>
              <div className="relative"><input type={show ? 'text' : 'password'} autoComplete="current-password" value={pass} onChange={e => setPass(e.target.value)} onKeyDown={e => e.key === 'Enter' && login()} placeholder="Password" className={`${field} pr-16`} />
                <button type="button" onClick={() => setShow(!show)} className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-gray-400 px-1 py-2">{show ? 'Hide' : 'Show'}</button></div></div>}
            {err && <p className="text-red-400 text-sm">{err}</p>}
            <button onClick={mode === 'login' ? login : forgot} disabled={busy} className="w-full py-4 bg-teal-600 active:bg-teal-700 text-white font-bold rounded-xl disabled:opacity-60">
              {busy ? 'Please wait…' : mode === 'login' ? 'Sign In' : 'Send Reset Link'}</button>
            {mode === 'forgot' && <button onClick={() => { setMode('login'); setErr(''); }} className="w-full text-sm text-teal-400 py-1">Back to sign in</button>}
            <p className="text-center text-xs text-gray-600">Same email and password as your Boufet account.</p>
          </>)}
        </div>
      </div>
    </div>
  );
};
