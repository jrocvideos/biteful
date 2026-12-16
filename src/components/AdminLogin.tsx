import { useState, type ReactNode } from 'react';

const API = 'https://api.boufet.com';

// Reads the saved login token and checks it is an unexpired admin token.
// The server re-checks the token on every protected call; this only decides what to show.
export function hasAdminToken(): boolean {
  try {
    const token = localStorage.getItem('boufet_token');
    if (!token) return false;
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (payload.exp && payload.exp * 1000 < Date.now()) return false;
    return payload.role === 'admin';
  } catch {
    return false;
  }
}

export function signOutAdmin() {
  localStorage.removeItem('boufet_token');
  window.location.reload();
}

// Team sign-in for internal pages (CTO, CGO). Uses the real account system,
// so no password lives in the website's code.
export function AdminLogin({ title, subtitle, accent = 'teal', onLogin }: {
  title: string; subtitle: string; accent?: 'teal' | 'orange'; onLogin: () => void;
}) {
  const [email, setEmail] = useState('');
  const [pass, setPass] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [resetMsg, setResetMsg] = useState('');
  const btn = accent === 'orange' ? 'bg-orange-600 hover:bg-orange-500' : 'bg-teal-600 hover:bg-teal-500';
  const badge = accent === 'orange' ? 'bg-orange-600' : 'bg-teal-600';

  const attempt = async () => {
    setErr(''); setBusy(true);
    try {
      const res = await fetch(`${API}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password: pass }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.token) { setErr(data.error || 'Incorrect email or password.'); return; }
      if (data.user?.role !== 'admin') { setErr('This account is not a Boufet admin.'); return; }
      localStorage.setItem('boufet_token', data.token);
      onLogin();
    } catch {
      setErr('Could not reach the server. Check your connection.');
    } finally {
      setBusy(false);
    }
  };

  // Forgot password: the server emails a one-hour reset link (it answers the same way for unknown emails).
  const forgot = async () => {
    setErr(''); setResetMsg('');
    if (!email.trim()) { setErr('Type your email above first, then tap "Forgot password?".'); return; }
    try {
      await fetch(`${API}/api/auth/forgot-password`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: email.trim() }) });
      setResetMsg('If that email has a Boufet account, a reset link is on its way. Check your inbox (and spam).');
    } catch {
      setErr('Could not reach the server. Check your connection.');
    }
  };

  return (
    <div className="min-h-screen bg-gray-950 text-white flex items-center justify-center px-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <div className={`w-16 h-16 rounded-2xl ${badge} flex items-center justify-center font-bold text-2xl mx-auto mb-4`}>B</div>
          <h1 className="text-2xl font-bold">{title}</h1>
          <p className="text-sm text-gray-400 mt-1">{subtitle}</p>
        </div>
        <form onSubmit={e => { e.preventDefault(); attempt(); }} className="bg-gray-900 border border-gray-800 rounded-2xl p-6 space-y-4">
          <div>
            <label className="text-xs text-gray-400 mb-1 block">Email</label>
            <input type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} placeholder="you@boufet.com"
              className="w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-xl text-white text-base focus:outline-none focus:ring-2 focus:ring-teal-500/50" />
          </div>
          <div>
            <label className="text-xs text-gray-400 mb-1 block">Password</label>
            <input type="password" autoComplete="current-password" value={pass} onChange={e => setPass(e.target.value)} placeholder="Your Boufet password"
              className="w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-xl text-white text-base focus:outline-none focus:ring-2 focus:ring-teal-500/50" />
          </div>
          <div className="text-right -mt-2">
            <button type="button" onClick={forgot} className="text-xs text-gray-400 hover:text-white underline">Forgot password?</button>
          </div>
          {err && <p className="text-sm text-red-400">{err}</p>}
          {resetMsg && <p className="text-sm text-teal-400">{resetMsg}</p>}
          <button type="submit" disabled={busy || !email || !pass} className={`w-full py-3 rounded-xl font-bold disabled:opacity-50 ${btn}`}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
          <p className="text-xs text-gray-600 text-center">Boufet team only. Admin accounts.</p>
        </form>
      </div>
    </div>
  );
}

// Wraps a page so only a signed-in admin sees it.
export function AdminGate({ title, subtitle, accent, children }: {
  title: string; subtitle: string; accent?: 'teal' | 'orange'; children: ReactNode;
}) {
  const [ok, setOk] = useState(hasAdminToken());
  if (!ok) return <AdminLogin title={title} subtitle={subtitle} accent={accent} onLogin={() => setOk(true)} />;
  return <>{children}</>;
}
