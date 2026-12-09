import { io } from 'socket.io-client';
import { useState, useEffect, useCallback } from 'react';
import { motion } from 'framer-motion';
import {
  Globe, GitBranch, AlertCircle, CheckCircle,
  DollarSign, Users, Bike, Package,
  BarChart2, Settings, ChevronRight, RefreshCw,
  Code, Layers, Shield, Cpu, Activity
} from 'lucide-react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
const sf = (n:any) => { const v=Number(n); return isNaN(v)?"0.00":v.toFixed(2); };

/* ============ LIVE DATA (api.boufet.com — no demo numbers) ============ */
const API = 'https://api.boufet.com';
const REPO = 'jrocvideos/biteful';

type Stats = {
  total_orders: number|null; today_delivered: number|null; today_revenue: number|null;
  all_time_orders: number|null; all_time_delivered: number|null; all_time_revenue: number|null;
  orders_active: number|null; active_drivers: number|null; restaurants_signed: number|null;
  restaurant_names: string[]; hourly: { hour: number; orders: number; revenue: number }[];
};
type Commit = { hash: string; message: string; time: string };

const dash = (v: any, fmt: (x: any) => string = String) => (v === null || v === undefined ? '—' : fmt(v));
const money = (v: any) => `$${Number(v).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 60) return `${m}m ago`; const h = Math.round(m / 60); if (h < 48) return `${h}h ago`; return `${Math.round(h / 24)}d ago`;
};
const hourLabel = (h: number) => (h === 0 ? '12am' : h < 12 ? `${h}am` : h === 12 ? '12pm' : `${h - 12}pm`);
const statusDot = (s: string) =>
  ['incoming','pending','pending_payment','confirmed'].includes(s) ? 'bg-red-400 animate-pulse'
  : s === 'preparing' ? 'bg-yellow-400'
  : ['ready','ready_for_pickup'].includes(s) ? 'bg-teal-400'
  : s === 'delivered' ? 'bg-emerald-500'
  : ['cancelled','canceled','rejected'].includes(s) ? 'bg-gray-500' : 'bg-blue-400';

const useCtoData = (enabled: boolean) => {
  const [stats, setStats] = useState<Stats|null>(null);
  const [orders, setOrders] = useState<any[]>([]);
  const [commits, setCommits] = useState<Commit[]|null>(null);
  const [online, setOnline] = useState(false);
  const [error, setError] = useState('');
  const [updated, setUpdated] = useState<Date|null>(null);

  const load = useCallback(async () => {
    try {
      const [s, o] = await Promise.all([
        fetch(`${API}/api/stats`).then(r => { if (!r.ok) throw new Error(`stats ${r.status}`); return r.json(); }),
        fetch(`${API}/api/orders?limit=8`).then(r => { if (!r.ok) throw new Error(`orders ${r.status}`); return r.json(); }),
      ]);
      setStats(s); setOrders(Array.isArray(o) ? o : []); setError(''); setUpdated(new Date());
    } catch (e: any) { setError(e?.message || 'Could not reach api.boufet.com'); }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    load();
    const poll = setInterval(load, 20000);
    const s = io(API, { transports: ['websocket', 'polling'] });
    s.on('connect', () => { setOnline(true); s.emit('join_cgo'); load(); });
    s.on('disconnect', () => setOnline(false));
    s.on('new_order', load); s.on('order_update', load); s.on('job_taken', load);
    fetch(`https://api.github.com/repos/${REPO}/commits?per_page=5`)
      .then(r => (r.ok ? r.json() : Promise.reject()))
      .then((list: any[]) => setCommits(list.map(c => ({ hash: c.sha.slice(0, 7), message: c.commit.message.split('\n')[0], time: ago(c.commit.author.date) }))))
      .catch(() => setCommits([]));
    return () => { clearInterval(poll); s.disconnect(); };
  }, [enabled, load]);

  return { stats, orders, commits, online, error, updated, reload: load };
};

const backlog = [
  { id: 'b1', title: 'Stripe Payments Integration', priority: 'critical', est: '3–4 days', tags: ['payments', 'backend'], notes: 'Wire real card processing. Currently mock UI only. Need Stripe secret key + webhook.' },
  { id: 'b2', title: 'Signed Release APK', priority: 'high', est: '2 hrs', tags: ['mobile', 'android'], notes: 'Build signed APK with keystore. Current debug APK is 2x larger and slower.' },
  { id: 'b3', title: 'Google Maps API — Real Geocoding', priority: 'high', est: '1 day', tags: ['maps', 'frontend'], notes: 'Replace Leaflet hardcoded Vancouver coords with real customer address geocoding.' },
  { id: 'b4', title: 'Driver Vehicle Logic — Gas vs E-Bike', priority: 'high', est: '1 day', tags: ['backend', 'dispatch'], notes: 'Scooter/e-bike: max 1.7km, $1 less per delivery. Gas: no restriction. Wire in dispatch.' },
  { id: 'b5', title: 'Node.js Upgrade — 18 → 20', priority: 'medium', est: '30 min', tags: ['backend', 'devops'], notes: 'Railway showing Node 18 deprecation warning. Upgrade in Railway environment settings.' },
  { id: 'b11', title: 'Real Team Logins — CTO / CGO / Biz', priority: 'high', est: '1 day', tags: ['security', 'backend'], notes: 'CTO password is checked in the browser and ships in the public code. Move to server-side accounts with roles.' },
  { id: 'b12', title: 'Lock Down Public Order Endpoints', priority: 'high', est: '3 hrs', tags: ['security', 'backend'], notes: 'GET /api/orders and debug/seed routes are open to anyone. Require a staff token; move KDS PINs and secrets to env vars.' },
  { id: 'b13', title: 'Verify boufet.com in Resend', priority: 'medium', est: '30 min', tags: ['email', 'dns'], notes: 'Emails work but send from onboarding@resend.dev. Add DNS records, then set FROM_EMAIL=hello@boufet.com.' },
  { id: 'b7', title: 'Stripe Identity — Driver ID Verification', priority: 'medium', est: '2 days', tags: ['payments', 'compliance'], notes: 'Required for vape delivery age verification. Stripe Identity API.' },
  { id: 'b8', title: 'Real-time Order Dispatch to Drivers', priority: 'medium', est: '2 days', tags: ['backend', 'websocket'], notes: 'Socket.io is wired. Need order → driver matching logic by zone + vehicle type.' },
  { id: 'b9', title: 'Restaurant Dashboard — Real Order Mgmt', priority: 'low', est: '3 days', tags: ['frontend', 'backend'], notes: 'RestaurantDashboard.tsx exists but uses mock data. Wire to real orders API.' },
  { id: 'b10', title: 'iOS PWA Manifest + Service Worker', priority: 'low', est: '1 hr', tags: ['mobile', 'pwa'], notes: 'Add manifest.json and sw.js for full PWA install on iPhone. Currently unstyled.' },
];

const priorityConfig: Record<string, { color: string; bg: string }> = {
  critical: { color: 'text-red-400', bg: 'bg-red-500/10 border-red-500/30' },
  high: { color: 'text-orange-400', bg: 'bg-orange-500/10 border-orange-500/30' },
  medium: { color: 'text-yellow-400', bg: 'bg-yellow-500/10 border-yellow-500/30' },
  low: { color: 'text-blue-400', bg: 'bg-blue-500/10 border-blue-500/30' },
};

/* ============ LOGIN ============ */
const LoginScreen = ({ onLogin }: { onLogin: () => void }) => {
  const [pass, setPass] = useState('');
  const [err, setErr] = useState('');
  const attempt = () => {
    if (pass === 'BoufetCTO2026!') { onLogin(); }
    else { setErr('Incorrect password.'); }
  };
  return (
    <div className="min-h-screen bg-gray-950 flex items-center justify-center px-4">
      <div className="w-full max-w-sm text-center">
        <div className="w-16 h-16 rounded-2xl bg-teal-600 flex items-center justify-center font-bold text-3xl mx-auto mb-4">B</div>
        <h1 className="text-2xl font-bold text-white mb-1">Boufet CTO Portal</h1>
        <p className="text-gray-400 text-sm mb-8">Jose — Co-Founder & CTO</p>
        <div className="bg-gray-900 border border-gray-800 rounded-2xl p-6 space-y-4 text-left">
          <div><label className="text-xs text-gray-400 mb-1 block">Password</label>
            <input type="password" value={pass} onChange={e => setPass(e.target.value)} onKeyDown={e => e.key==='Enter' && attempt()} placeholder="Enter your password" className="w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-xl text-white text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/50" />
          </div>
          {err && <p className="text-red-400 text-xs">{err}</p>}
          <button onClick={attempt} className="w-full py-3 bg-teal-600 hover:bg-teal-500 text-white font-bold rounded-xl">Access CTO Dashboard</button>
          <p className="text-center text-xs text-gray-600">Boufet Internal — CTO Access Only</p>
        </div>
      </div>
    </div>
  );
};

/* ============ SYSTEM HEALTH ============ */
const SystemHealth = ({ socketOnline }: { socketOnline: boolean }) => {
  const [checking, setChecking] = useState(false);
  const [apiStatus, setApiStatus] = useState<'up'|'down'|'checking'>('up');

  const checkAPI = async () => {
    setChecking(true);
    setApiStatus('checking');
    try {
      const res = await fetch('https://api.boufet.com/health', { signal: AbortSignal.timeout(5000) });
      setApiStatus(res.ok ? 'up' : 'down');
    } catch {
      setApiStatus('down');
    }
    setChecking(false);
  };

  useEffect(() => { checkAPI(); }, []);

  const services = [
    { name: 'Vercel (Frontend)', status: 'up', url: 'boufet.com', note: 'Auto-deploys on push to main' },
    { name: 'Railway (Backend API)', status: apiStatus, url: 'api.boufet.com', note: 'Node.js + PostgreSQL + Socket.io' },
    { name: 'PostgreSQL Database', status: apiStatus, url: 'Railway managed', note: 'Primary data store' },
    { name: 'Socket.io (live updates)', status: socketOnline ? 'up' : 'down', url: 'api.boufet.com', note: 'Pushes new orders and status changes' },
    { name: 'Email (Resend)', status: 'up', url: 'resend.com', note: 'Sign-up confirmation + password reset — working since Dec 9' },
    { name: 'Stripe', status: 'pending', url: 'stripe.com', note: 'Not connected — test keys only' },
    { name: 'Google Maps API', status: 'pending', url: 'maps.googleapis.com', note: 'Not connected — using Leaflet fallback' },
  ];

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h3 className="font-bold text-lg">System Health</h3>
        <button onClick={checkAPI} disabled={checking} className="flex items-center gap-2 px-3 py-1.5 bg-gray-800 rounded-lg text-xs text-gray-300 hover:bg-gray-700 disabled:opacity-50">
          <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} /> Check All
        </button>
      </div>
      <div className="space-y-2">
        {services.map(s => (
          <div key={s.name} className="flex items-center justify-between p-3 bg-gray-800 rounded-xl">
            <div className="flex items-center gap-3">
              <div className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${s.status==='up' ? 'bg-teal-400 shadow-[0_0_6px_#2dd4bf]' : s.status==='down' ? 'bg-red-400 animate-pulse' : s.status==='checking' ? 'bg-yellow-400 animate-pulse' : 'bg-gray-500'}`} />
              <div>
                <p className="text-sm font-medium">{s.name}</p>
                <p className="text-xs text-gray-500">{s.note}</p>
              </div>
            </div>
            <span className={`text-xs px-2 py-0.5 rounded-full ${s.status==='up' ? 'bg-teal-500/10 text-teal-400' : s.status==='down' ? 'bg-red-500/10 text-red-400' : s.status==='pending' ? 'bg-gray-700 text-gray-400' : 'bg-yellow-500/10 text-yellow-400'}`}>
              {s.status==='up' ? '✓ Online' : s.status==='down' ? '✗ Down' : s.status==='pending' ? 'Not Setup' : 'Checking...'}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};

/* ============ MAIN DASHBOARD ============ */
export const CTODashboard = () => {
  const [authed, setAuthed] = useState(false);
  const live = useCtoData(authed);
  const st = live.stats;
  const [tab, setTab] = useState<'overview'|'technical'|'backlog'|'team'|'drivers'>('overview');
  const [todos, setTodos] = useState(backlog);
  const [filter, setFilter] = useState<'all'|'critical'|'high'|'medium'|'low'>('all');
  const chartData = (() => {
    const now = new Date().getHours();
    const byHour = new Map((st?.hourly || []).map(h => [h.hour, h]));
    const out = [] as { time: string; revenue: number; orders: number }[];
    const first = Math.min(8, now, ...(st?.hourly || []).map(h => h.hour));
    for (let h = first; h <= now; h++) {
      const r = byHour.get(h); out.push({ time: hourLabel(h), revenue: r ? Number(r.revenue) : 0, orders: r ? r.orders : 0 });
    }
    return out;
  })();

  if (!authed) return <LoginScreen onLogin={() => setAuthed(true)} />;

  const filtered = todos.filter(t => filter === 'all' || t.priority === filter);

  const TABS = [
    { id: 'overview', label: 'Overview', icon: BarChart2 },
    { id: 'technical', label: 'Systems', icon: Cpu },
    { id: 'backlog', label: 'Dev Backlog', icon: Code },
    { id: 'team', label: 'Team', icon: Users },
    { id: 'drivers', label: 'Drivers', icon: Bike },
  ];

  return (
    <div className="min-h-screen bg-gray-950 text-white">
      {/* Header */}
      <div className="bg-gray-900 border-b border-gray-800 px-6 py-4">
        <div className="max-w-7xl mx-auto flex items-center justify-between">
          <div className="flex items-center gap-4">
            <div className="w-10 h-10 rounded-xl bg-teal-600 flex items-center justify-center font-bold text-lg">B</div>
            <div>
              <h1 className="font-bold text-lg">Boufet CTO Command</h1>
              <p className="text-xs text-gray-400">Jose Yupangco — Co-Founder & CTO</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <button onClick={live.reload} title="Refresh now" className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border ${live.error ? 'bg-red-500/10 border-red-500/30' : 'bg-teal-500/10 border-teal-500/30'}`}>
              <div className={`w-2 h-2 rounded-full ${live.error ? 'bg-red-400' : live.online ? 'bg-teal-400 animate-pulse' : 'bg-yellow-400'}`} />
              <span className={`text-xs font-medium ${live.error ? 'text-red-400' : 'text-teal-400'}`}>
                {live.error ? 'API unreachable' : live.online ? 'Live' : 'Live (polling)'}{live.updated ? ` · ${live.updated.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}` : ''}
              </span>
            </button>
            <div className="w-10 h-10 rounded-full bg-gradient-to-br from-teal-500 to-teal-700 flex items-center justify-center font-bold">JY</div>
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 py-6">
        {/* Tabs */}
        <div className="flex gap-2 mb-6 overflow-x-auto pb-2">
          {TABS.map(t => <button key={t.id} onClick={() => setTab(t.id as any)} className={`flex items-center gap-2 px-4 py-2.5 rounded-xl font-medium text-sm whitespace-nowrap ${tab===t.id?'bg-teal-600 text-white':'bg-gray-900 text-gray-400 hover:bg-gray-800 border border-gray-800'}`}><t.icon className="w-4 h-4"/>{t.label}</button>)}
        </div>

        {/* OVERVIEW */}
        {tab==='overview' && <motion.div initial={{opacity:0,y:10}} animate={{opacity:1,y:0}} className="space-y-6">
          {/* KPI row */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              { l: "Today's Revenue", v: dash(st?.today_revenue, money), c: 'text-teal-400', I: DollarSign, sub: `Delivered orders · all-time ${dash(st?.all_time_revenue, money)}` },
              { l: 'Orders Today', v: dash(st?.total_orders), c: 'text-blue-400', I: Package, sub: `${dash(st?.orders_active)} active · ${dash(st?.all_time_orders)} all-time` },
              { l: 'Drivers Online', v: dash(st?.active_drivers), c: 'text-yellow-400', I: Bike, sub: 'From driver app check-ins' },
              { l: 'Restaurants Live', v: dash(st?.restaurants_signed), c: 'text-emerald-400', I: Globe, sub: st?.restaurant_names?.length ? st.restaurant_names.slice(0, 3).join(', ') + (st.restaurant_names.length > 3 ? '…' : '') : '—' },
            ].map(({l,v,c,I,sub}) => (
              <div key={l} className="bg-gray-900 border border-gray-800 rounded-2xl p-5">
                <div className="flex justify-between mb-3"><p className="text-xs text-gray-400">{l}</p><I className={`w-4 h-4 ${c}`}/></div>
                <p className={`text-2xl font-bold ${c}`}>{v}</p>
                <p className="text-xs text-gray-500 mt-1">{sub}</p>
              </div>
            ))}
          </div>

          {/* Revenue chart */}
          <div className="bg-gray-900 border border-gray-800 rounded-2xl p-6">
            <h3 className="font-bold mb-4">Today's Revenue by Hour <span className="text-xs text-gray-500 font-normal">(delivered orders, Vancouver time)</span></h3>
            <ResponsiveContainer width="100%" height={200}>
              <AreaChart data={chartData}>
                <defs>
                  <linearGradient id="rev" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="#0d9488" stopOpacity={0.3}/><stop offset="95%" stopColor="#0d9488" stopOpacity={0}/></linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#374151"/>
                <XAxis dataKey="time" stroke="#6b7280" fontSize={11}/>
                <YAxis stroke="#6b7280" fontSize={11}/>
                <Tooltip contentStyle={{background:'#111827',border:'1px solid #374151',borderRadius:12}}/>
                <Area type="monotone" dataKey="revenue" stroke="#0d9488" fillOpacity={1} fill="url(#rev)"/>
              </AreaChart>
            </ResponsiveContainer>
          </div>

          {/* Live order feed */}
          <div className="bg-gray-900 border border-gray-800 rounded-2xl p-5">
            <h3 className="font-bold mb-4 flex items-center gap-2"><Activity className="w-4 h-4 text-teal-400"/>Live Order Feed</h3>
            <div className="space-y-2">
              {live.orders.length === 0 && <p className="text-sm text-gray-500 p-3">{live.error ? 'Could not load orders.' : 'No orders yet.'}</p>}
              {live.orders.map((o: any) => (
                <div key={o.id} className="flex items-center gap-3 p-3 bg-gray-800 rounded-xl">
                  <div className={`w-2 h-2 rounded-full flex-shrink-0 ${statusDot(o.status)}`}/>
                  <span className="text-xs font-mono text-yellow-400">{o.order_number || `#${String(o.id).slice(0, 8)}`}</span>
                  <span className="text-sm flex-1 truncate">{o.customer_name || 'Customer'} · {o.restaurant_name || 'Restaurant'}</span>
                  <span className="text-xs text-gray-500 hidden sm:inline">{o.created_at ? ago(o.created_at) : ''}</span>
                  <span className="text-xs text-gray-400">{String(o.status || '').replace(/_/g, ' ')}</span>
                  <span className="text-xs font-bold text-teal-400">${sf(o.total)}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Recent commits */}
          <div className="bg-gray-900 border border-gray-800 rounded-2xl p-5">
            <h3 className="font-bold mb-4 flex items-center gap-2"><GitBranch className="w-4 h-4 text-teal-400"/>Recent GitHub Commits — main</h3>
            <div className="space-y-2">
              {live.commits === null && <p className="text-sm text-gray-500 p-3">Loading…</p>}
              {live.commits?.length === 0 && <p className="text-sm text-gray-500 p-3">Couldn't load from GitHub (the repo may be private). <a className="text-teal-400" href={`https://github.com/${REPO}/commits/main`} target="_blank" rel="noreferrer">Open on GitHub →</a></p>}
              {live.commits?.map(c => (
                <div key={c.hash} className="flex items-center gap-3 p-3 bg-gray-800 rounded-xl">
                  <CheckCircle className="w-4 h-4 text-teal-400 flex-shrink-0"/>
                  <code className="text-xs text-yellow-400 bg-gray-900 px-2 py-0.5 rounded font-mono flex-shrink-0">{c.hash}</code>
                  <p className="text-sm flex-1 truncate">{c.message}</p>
                  <span className="text-xs text-gray-500 flex-shrink-0">{c.time}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Critical backlog items */}
          <div className="bg-gray-900 border border-gray-800 rounded-2xl p-5">
            <h3 className="font-bold mb-4 flex items-center gap-2"><AlertCircle className="w-4 h-4 text-red-400"/>Critical Items — Fix This Week</h3>
            <div className="space-y-2">
              {backlog.filter(b => b.priority === 'critical' || b.priority === 'high').map(b => (
                <div key={b.id} className={`flex items-center gap-3 p-3 border rounded-xl ${priorityConfig[b.priority].bg}`}>
                  <span className={`text-xs font-bold px-2 py-0.5 rounded ${priorityConfig[b.priority].color} bg-black/20`}>{b.priority.toUpperCase()}</span>
                  <p className="text-sm flex-1">{b.title}</p>
                  <span className="text-xs text-gray-400">{b.est}</span>
                </div>
              ))}
            </div>
          </div>
        </motion.div>}

        {/* TECHNICAL */}
        {tab==='technical' && <motion.div initial={{opacity:0,y:10}} animate={{opacity:1,y:0}} className="space-y-6">
          <SystemHealth socketOnline={live.online} />

          {/* Env vars needed */}
          <div className="bg-gray-900 border border-gray-800 rounded-2xl p-5">
            <h3 className="font-bold mb-4 flex items-center gap-2"><Settings className="w-4 h-4 text-yellow-400"/>Environment Variables — Action Required</h3>
            <div className="space-y-2">
              {[
                { key: 'RESEND_API_KEY', where: 'Railway', status: 'set', note: 'Email over HTTPS (Railway blocks SMTP). Replace the key that was pasted in chat.' },
                { key: 'FROM_EMAIL', where: 'Railway', status: 'placeholder', note: 'Currently onboarding@resend.dev — switch to hello@boufet.com after domain is verified' },
                { key: 'STRIPE_SECRET_KEY', where: 'Railway + Vercel', status: 'placeholder', note: 'Real Stripe key needed for payments to work' },
                { key: 'GOOGLE_MAPS_API_KEY', where: 'Vercel', status: 'missing', note: 'Required for real geocoding + map accuracy' },
                { key: 'JWT_SECRET', where: 'Railway', status: 'set', note: 'Auth token signing — rotated Dec 8' },
                { key: 'DATABASE_URL', where: 'Railway', status: 'set', note: 'PostgreSQL connection string' },
              ].map(e => (
                <div key={e.key} className="flex items-center gap-3 p-3 bg-gray-800 rounded-xl">
                  <code className="text-xs text-teal-300 font-mono flex-shrink-0 bg-gray-900 px-2 py-0.5 rounded">{e.key}</code>
                  <span className="text-xs text-gray-500 flex-shrink-0">{e.where}</span>
                  <p className="text-xs text-gray-400 flex-1">{e.note}</p>
                  <span className={`text-xs px-2 py-0.5 rounded-full flex-shrink-0 ${e.status==='set' ? 'bg-teal-500/10 text-teal-400' : e.status==='missing' ? 'bg-red-500/10 text-red-400' : 'bg-yellow-500/10 text-yellow-400'}`}>
                    {e.status==='set' ? '✓ Set' : e.status==='missing' ? '✗ Missing' : '⚠ Placeholder'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Tech stack */}
          <div className="bg-gray-900 border border-gray-800 rounded-2xl p-5">
            <h3 className="font-bold mb-4 flex items-center gap-2"><Layers className="w-4 h-4 text-blue-400"/>Tech Stack</h3>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
              {[
                ['Frontend', 'React + TypeScript + Tailwind', 'Vercel'],
                ['Backend', 'Node.js + Express', 'Railway'],
                ['Database', 'PostgreSQL', 'Railway managed'],
                ['Real-time', 'Socket.io', 'api.boufet.com'],
                ['Mobile', 'Capacitor (Android + iOS)', 'boufet.com/driver-download'],
                ['Auth', 'JWT + bcrypt', 'api.boufet.com/api/auth'],
                ['Payments', 'Stripe (not wired)', 'Pending'],
                ['Maps', 'Leaflet (fallback)', 'Google Maps pending'],
                ['Repo', 'github.com/jrocvideos/biteful', 'main branch'],
              ].map(([name, tech, host]) => (
                <div key={name} className="bg-gray-800 rounded-xl p-3">
                  <p className="text-xs text-gray-400 mb-1">{name}</p>
                  <p className="text-sm font-medium">{tech}</p>
                  <p className="text-xs text-teal-400 mt-1">{host}</p>
                </div>
              ))}
            </div>
          </div>
        </motion.div>}

        {/* DEV BACKLOG */}
        {tab==='backlog' && <motion.div initial={{opacity:0,y:10}} animate={{opacity:1,y:0}}>
          <div className="flex items-center justify-between mb-5">
            <div>
              <p className="text-gray-400 text-sm">Prioritized development tasks</p>
              <p className="text-xs text-gray-500 mt-1">{todos.filter(t => t.priority==='critical').length} critical · {todos.filter(t => t.priority==='high').length} high · {todos.filter(t => t.priority==='medium').length} medium · {todos.filter(t => t.priority==='low').length} low</p>
            </div>
            <div className="flex gap-2">
              {(['all','critical','high','medium','low'] as const).map(f => (
                <button key={f} onClick={() => setFilter(f)} className={`px-3 py-1.5 rounded-lg text-xs font-medium ${filter===f ? 'bg-teal-600 text-white' : 'bg-gray-900 border border-gray-800 text-gray-400'}`}>{f==='all'?'All':f.charAt(0).toUpperCase()+f.slice(1)}</button>
              ))}
            </div>
          </div>
          <div className="space-y-3">
            {filtered.map(item => (
              <div key={item.id} className={`border rounded-2xl p-5 ${priorityConfig[item.priority].bg}`}>
                <div className="flex items-start justify-between mb-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="font-bold">{item.title}</h3>
                    <span className={`text-xs px-2 py-0.5 rounded-full border ${priorityConfig[item.priority].bg} ${priorityConfig[item.priority].color}`}>{item.priority.toUpperCase()}</span>
                    {item.tags.map(tag => <span key={tag} className="text-xs px-2 py-0.5 rounded-full bg-gray-800 text-gray-400">{tag}</span>)}
                  </div>
                  <span className="text-xs text-gray-400 flex-shrink-0 ml-2">{item.est}</span>
                </div>
                <p className="text-sm text-gray-300">{item.notes}</p>
                <div className="flex gap-2 mt-3">
                  <button onClick={() => setTodos(todos.map(t => t.id===item.id ? {...t, priority: 'low'} : t))} className="px-3 py-1.5 bg-gray-800 rounded-lg text-xs text-gray-400 hover:bg-teal-600 hover:text-white transition-colors">Mark Done ✓</button>
                </div>
              </div>
            ))}
          </div>
        </motion.div>}

        {/* TEAM */}
        {tab==='team' && <motion.div initial={{opacity:0,y:10}} animate={{opacity:1,y:0}} className="space-y-4">
          <p className="text-gray-400 text-sm mb-5">Full overview of all team dashboards and activity.</p>

          {/* Team members */}
          {[
            { name: 'Jose Yupangco', role: 'Co-Founder & CTO', url: 'boufet.com/cto', avatar: 'JY', focus: 'Platform architecture, backend, mobile APK, dev backlog', color: 'from-teal-600 to-teal-800' },
            { name: 'Yolanda Cantu', role: 'Business Development — access paused', url: 'boufet.com/biz', avatar: 'YC', focus: 'Access paused by Jose (Dec 2026). Reassign only on his decision.', color: 'from-gray-600 to-gray-800' },
            { name: 'Peter', role: 'Chief Growth Officer', url: 'boufet.com/cgo', avatar: 'P', focus: 'Market expansion, corporate partnerships, investor KPIs, roadmap', color: 'from-orange-600 to-orange-800' },
          ].map(member => (
            <div key={member.name} className="bg-gray-900 border border-gray-800 rounded-2xl p-5">
              <div className="flex items-center gap-4 mb-4">
                <div className={`w-14 h-14 rounded-2xl bg-gradient-to-br ${member.color} flex items-center justify-center font-bold text-xl`}>{member.avatar}</div>
                <div className="flex-1">
                  <h3 className="font-bold text-lg">{member.name}</h3>
                  <p className="text-sm text-teal-400">{member.role}</p>
                  <a href={`https://${member.url}`} target="_blank" rel="noreferrer" className="text-xs text-gray-500 hover:text-gray-300 flex items-center gap-1 mt-0.5">{member.url} <ChevronRight className="w-3 h-3"/></a>
                </div>
              </div>
              <p className="text-sm text-gray-400 bg-gray-800 rounded-xl px-4 py-3">{member.focus}</p>
            </div>
          ))}

          {/* Combined KPIs */}
          <div className="bg-gray-900 border border-gray-800 rounded-2xl p-5">
            <h3 className="font-bold mb-4 flex items-center gap-2"><Activity className="w-4 h-4 text-teal-400"/>Combined Business KPIs</h3>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
              {[
                ['Restaurants Live', dash(st?.restaurants_signed), 'text-teal-400'],
                ['Drivers Online', dash(st?.active_drivers), 'text-orange-400'],
                ['Orders Today', dash(st?.total_orders), 'text-emerald-400'],
                ['Delivered (all-time)', dash(st?.all_time_delivered), 'text-blue-400'],
                ['Revenue (all-time)', dash(st?.all_time_revenue, money), 'text-yellow-400'],
                ['Active Now', dash(st?.orders_active), 'text-purple-400'],
              ].map(([l,v,c]) => (
                <div key={l as string} className="bg-gray-800 rounded-xl p-4 text-center">
                  <p className="text-xs text-gray-400 mb-1">{l}</p>
                  <p className={`text-2xl font-bold ${c}`}>{v}</p>
                </div>
              ))}
            </div>
          </div>
        </motion.div>}

        {/* DRIVERS */}
        {tab==='drivers' && <motion.div initial={{opacity:0,y:10}} animate={{opacity:1,y:0}} className="space-y-4">
          <div className="flex items-center justify-between mb-2">
            <p className="text-gray-400 text-sm">Driver activity</p>
            <div className="flex items-center gap-2 text-xs text-teal-400"><div className="w-2 h-2 rounded-full bg-teal-400 animate-pulse"/>{dash(st?.active_drivers)} online</div>
          </div>

          <div className="bg-gray-900 border border-gray-800 rounded-2xl p-5">
            <p className="text-sm text-gray-300">Drivers online right now: <span className="font-bold text-teal-400">{dash(st?.active_drivers)}</span></p>
            <p className="text-xs text-gray-500 mt-2">A per-driver list with live GPS needs a staff-only drivers endpoint on the API — it's in the backlog. No sample drivers are shown here.</p>
          </div>

          <div className="bg-gray-900 border border-gray-800 rounded-2xl p-5">
            <h3 className="font-bold mb-3 flex items-center gap-2"><Shield className="w-4 h-4 text-blue-400"/>Driver Vehicle Policy (Active)</h3>
            <div className="space-y-2">
              <div className="flex items-center justify-between p-3 bg-gray-800 rounded-xl"><div><p className="text-sm font-medium">Gas Vehicle</p><p className="text-xs text-gray-400">Car / Motorcycle</p></div><p className="text-sm text-teal-400">Standard pay · No distance limit</p></div>
              <div className="flex items-center justify-between p-3 bg-gray-800 rounded-xl"><div><p className="text-sm font-medium">Scooter / E-Bike</p><p className="text-xs text-gray-400">Electric only</p></div><p className="text-sm text-yellow-400">$1 less/delivery · 1.7km max</p></div>
            </div>
            <div className="mt-3 p-3 bg-orange-500/10 border border-orange-500/30 rounded-xl">
              <p className="text-xs text-orange-400 font-medium">⚠ Not yet wired in dispatch logic — in dev backlog</p>
            </div>
          </div>
        </motion.div>}
      </div>
    </div>
  );
};
