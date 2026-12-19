import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Eye, EyeOff } from 'lucide-react';
import { useAuth } from '../lib/auth';

export const LoginPage = () => {
  const navigate = useNavigate();
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<'login' | 'forgot'>('login');
  const [resetSent, setResetSent] = useState(false);

  const API_URL = (import.meta as any).env?.VITE_API_URL || 'https://api.boufet.com';

  const handleForgot = async () => {
    const clean = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return setError('Enter the email you signed up with');
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`${API_URL}/api/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: clean }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Something went wrong. Please try again.');
      }
      setResetSent(true);
    } catch (err: any) {
      setError(err.message || 'Could not reach Boufet. Check your connection and try again.');
    } finally {
      setLoading(false);
    }
  };

  const switchMode = (m: 'login' | 'forgot') => { setMode(m); setError(''); setResetSent(false); };

  const handleSubmit = async () => {
    if (!email || !password) return setError('Please fill in all fields');
    setLoading(true);
    setError('');
    try {
      await login(email, password);
      // Only same-site paths (e.g. /driver), never another website.
      const next = new URLSearchParams(window.location.search).get('next') || '';
      navigate(/^\/(?!\/)[\w\-/]*$/.test(next) ? next : '/');
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-background flex items-center justify-center px-4">
      <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}
        className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="w-14 h-14 bg-teal-600 rounded-2xl flex items-center justify-center mx-auto mb-4">
            <span className="text-white font-bold text-2xl">B</span>
          </div>
          <h1 className="text-3xl font-bold">{mode === 'login' ? 'Welcome back' : 'Reset your password'}</h1>
          <p className="text-muted-foreground mt-2">{mode === 'login' ? 'Sign in to your Boufet account' : "We'll email you a link to choose a new password"}</p>
        </div>

        <div className="bg-card rounded-2xl p-8 border border-border shadow-sm space-y-4">
          {mode === 'forgot' ? (
            resetSent ? (
              <>
                <div className="p-4 bg-teal-50 border border-teal-200 text-teal-800 rounded-xl text-sm">
                  If an account exists for <strong>{email.trim().toLowerCase()}</strong>, a reset link is on its way. It expires in 1 hour — check your spam folder too.
                </div>
                <button onClick={() => switchMode('login')}
                  className="w-full py-4 bg-teal-600 text-white rounded-2xl font-bold text-lg hover:bg-teal-700 transition-colors">
                  Back to Sign In
                </button>
                <p className="text-center text-sm text-muted-foreground">
                  Didn't get it?{' '}
                  <button onClick={() => setResetSent(false)} className="text-teal-600 font-medium hover:underline">Send again</button>
                </p>
              </>
            ) : (
              <>
                {error && <div className="p-3 bg-red-50 border border-red-200 text-red-600 rounded-xl text-sm">{error}</div>}
                <div>
                  <label className="text-sm font-medium mb-2 block">Email</label>
                  <input type="email" value={email} onChange={e => setEmail(e.target.value)} autoFocus
                    onKeyDown={e => e.key === 'Enter' && handleForgot()}
                    className="w-full px-4 py-3 rounded-xl bg-muted border border-border focus:outline-none focus:ring-2 focus:ring-teal-500"
                    placeholder="you@email.com" />
                </div>
                <button onClick={handleForgot} disabled={loading}
                  className="w-full py-4 bg-teal-600 text-white rounded-2xl font-bold text-lg hover:bg-teal-700 transition-colors disabled:opacity-50">
                  {loading ? 'Sending...' : 'Send Reset Link'}
                </button>
                <p className="text-center text-sm text-muted-foreground">
                  Remembered it?{' '}
                  <button onClick={() => switchMode('login')} className="text-teal-600 font-medium hover:underline">Back to Sign In</button>
                </p>
              </>
            )
          ) : (<>
          {error && <div className="p-3 bg-red-50 border border-red-200 text-red-600 rounded-xl text-sm">{error}</div>}
          <div>
            <label className="text-sm font-medium mb-2 block">Email</label>
            <input type="email" value={email} onChange={e => setEmail(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleSubmit()}
              className="w-full px-4 py-3 rounded-xl bg-muted border border-border focus:outline-none focus:ring-2 focus:ring-teal-500"
              placeholder="you@email.com" />
          </div>
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-sm font-medium">Password</label>
              <button type="button" onClick={() => switchMode('forgot')} className="text-sm text-teal-600 font-medium hover:underline">Forgot password?</button>
            </div>
            <div className="relative">
              <input type={showPassword ? 'text' : 'password'} value={password}
                onChange={e => setPassword(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && handleSubmit()}
                className="w-full px-4 py-3 rounded-xl bg-muted border border-border focus:outline-none focus:ring-2 focus:ring-teal-500 pr-12"
                placeholder="••••••••" />
              <button type="button" onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
              </button>
            </div>
          </div>
          <button onClick={handleSubmit} disabled={loading}
            className="w-full py-4 bg-teal-600 text-white rounded-2xl font-bold text-lg hover:bg-teal-700 transition-colors disabled:opacity-50">
            {loading ? 'Signing in...' : 'Sign In'}
          </button>
          <p className="text-center text-sm text-muted-foreground">
            Do not have an account?{' '}
            <Link to="/signup" className="text-teal-600 font-medium hover:underline">Sign up</Link>
          </p>
          </>)}
        </div>
      </motion.div>
    </div>
  );
};
