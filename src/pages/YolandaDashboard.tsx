import { useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { StaffLogin } from '../components/StaffLogin';
import { BarChart2, Users, FileText, Calculator, Phone, Mail, MapPin, Plus, Search, CheckCircle, Clock, Calendar, TrendingUp, X, Save, AlertCircle, Zap, LogOut, Copy, Archive, RefreshCw } from 'lucide-react';

/* Boufet Business Hub (/biz) — mobile-first.
   Sign-in uses a normal Boufet account; access is granted per person in the database
   (users.role = 'bizdev' or 'admin'). The pipeline lives on the server, so every phone and
   computer sees the same list and every change is saved for everyone. No revenue figures here. */

const API = 'https://api.boufet.com';
const TOKEN_KEY = 'boufet_staff_token';

type PipelineStatus = 'contacted' | 'meeting_booked' | 'signed' | 'declined';
interface Restaurant { id: string; name: string; ownerName: string; phone: string; email: string; address: string; cuisine: string; status: PipelineStatus; followUpDate: string; notes: string; avgMonthlyOrders: number; dateAdded: string; updatedBy?: string; updatedAt?: string; assignedTo?: string; signedBy?: string; mine?: boolean; canEdit?: boolean; }
type Me = { id: string; email: string; role: string; name: string };

const SC = { contacted: { label: 'Contacted', color: 'bg-blue-500/10 text-blue-400 border-blue-500/30', dot: 'bg-blue-400' }, meeting_booked: { label: 'Meeting Booked', color: 'bg-yellow-500/10 text-yellow-400 border-yellow-500/30', dot: 'bg-yellow-400' }, signed: { label: 'Signed', color: 'bg-teal-500/10 text-teal-400 border-teal-500/30', dot: 'bg-teal-400' }, declined: { label: 'Declined', color: 'bg-red-500/10 text-red-400 border-red-500/30', dot: 'bg-red-400' } };

const STATUSES: PipelineStatus[] = ['contacted', 'meeting_booked', 'signed', 'declined'];

const SCRIPTS = [
  { id: 1, title: 'The Opening Line', tag: 'At the door', color: 'from-teal-600 to-teal-800', content: `"Hi, is the owner or manager available? I'm not here to sell you anything — I just want to show you how local restaurants are getting a Vancouver delivery partner with their first 30 days commission-free. Takes 2 minutes."` },
  { id: 2, title: 'The Core Pitch', tag: 'When they say yes', color: 'from-violet-600 to-violet-800', content: `"My name is {rep}, I'm with Boufet. We're a local delivery app, built here in Vancouver. Your first 30 days are commission-free, then it's 20% per order, with nothing hidden on top. You get a real person to call, drivers who keep 100% of their tips, and your own kitchen screen. It's free to join for our founding partner restaurants."` },
  { id: 3, title: 'Already on DoorDash', tag: 'Objection handler', color: 'from-orange-600 to-orange-800', content: `"Perfect. Keep DoorDash. Add us as a second channel. Boufet is an extra channel: more orders from your neighbourhood, a month commission-free to try it, and no contract to lock you in."` },
  { id: 4, title: 'Too Busy Right Now', tag: 'Objection handler', color: 'from-rose-600 to-rose-800', content: `"Our founding partner restaurants join free and lock in our lowest commission rate. As we grow in this neighbourhood, you'll be the restaurant people already know. The ones who wait may pay a sign-up fee later."` },
  { id: 5, title: 'Need to Think About It', tag: 'Objection handler', color: 'from-slate-600 to-slate-800', content: `"Totally fair. I'll send you a one-page breakdown today and follow up in exactly 3 days. If it's still a no, I'll never bother you again. Deal?"` },
  { id: 6, title: 'The Closing Line', tag: 'Always end with this', color: 'from-emerald-600 to-emerald-800', content: `"I'm signing restaurants in this neighbourhood this week. The ones on Boufet first are the ones their neighbours order from first. I'd love that to be you. What do you say?"` },
];

// Email templates. {restaurant} {owner} {rep} {rep_email} are filled in automatically.
// Every email says who it's from and gives an easy way to say no (Canada's anti-spam law, CASL).
const EMAILS = [
  { id: 'intro', title: 'First email', when: 'Day 1',
    subject: 'Lower delivery fees for {restaurant}',
    body: `Hi {owner},

My name is {rep}, and I work with Boufet, a food delivery app built here in Vancouver.

Boufet is a local delivery partner: your first 30 days are commission-free, then it's 20% per order with no extra fees, and you can call a real person here in Vancouver.

Our founding partner restaurants join free: no sign-up fee. Drivers keep 100% of their tips, and you get your own kitchen screen to manage orders.

Could I stop by for 10 minutes this week to show you how it works? You can keep DoorDash or Uber Eats; Boufet is an extra channel.

Thanks,
{rep}
Boufet | boufet.com | {rep_email}

If you'd rather not hear from me again, just reply "no thanks" and I won't email again.` },
  { id: 'follow', title: 'Follow-up', when: '3 days later',
    subject: 'Re: Lower delivery fees for {restaurant}',
    body: `Hi {owner},

Just following up on my note about Boufet. Quick version: 30 days commission-free, then 20% per order, free to join as a founding partner, and a local team you can actually call.

Is there a good day this week for a 10-minute visit? If now's not the right time, tell me and I'll check back in a couple of months.

Thanks,
{rep}
Boufet | boufet.com | {rep_email}

Reply "no thanks" anytime and I'll stop emailing.` },
  { id: 'meeting', title: 'After the meeting', when: 'Same day',
    subject: 'Great meeting you, {owner}: next steps for {restaurant}',
    body: `Hi {owner},

Thanks for your time today. As promised, here's the short version:

- Commission: 0% for the first 30 days, then 20% per order
- Sign-up: free for founding partner restaurants
- You keep DoorDash/Uber Eats if you want; Boufet is an extra channel
- Kitchen screen included to accept and manage orders

To get {restaurant} live, I'll need:
1. Your current menu with prices
2. A few photos of your best dishes (phone photos are fine)
3. Your hours and the best contact for orders

Reply with those whenever you're ready and I'll take care of the rest.

Thanks,
{rep}
Boufet | boufet.com | {rep_email}` },
  { id: 'welcome', title: 'Welcome aboard', when: 'After they sign',
    subject: 'Welcome to Boufet, {restaurant}!',
    body: `Hi {owner},

Welcome to Boufet! We're excited to have {restaurant} as one of our founding partner restaurants.

What happens next:
1. We set up your menu and photos and send you a preview to check.
2. We set up your kitchen screen and show your team how to accept orders.
3. You go live, and we let customers in your area know.

If anything comes up, reply to this email or call me. I'm your contact at Boufet.

Thanks,
{rep}
Boufet | boufet.com | {rep_email}` },
];
const fillTemplate = (t: string, r: Partial<Restaurant> | null, me: { name?: string; email?: string } | null) =>
  t.replace(/\{restaurant\}/g, r?.name || 'your restaurant').replace(/\{owner\}/g, (r?.ownerName || '').split(' ')[0] || 'there')
   .replace(/\{rep\}/g, me?.name || 'the Boufet team').replace(/\{rep_email\}/g, me?.email || '');
const mailtoFor = (e: typeof EMAILS[number], r: Partial<Restaurant>, me: { name?: string; email?: string } | null) =>
  `mailto:${encodeURIComponent(r.email || '')}?subject=${encodeURIComponent(fillTemplate(e.subject, r, me))}&body=${encodeURIComponent(fillTemplate(e.body, r, me))}`;

const Calc = () => {
  const [orders, setOrders] = useState(30);
  const [avg, setAvg] = useState(45);
  const gmv = orders * avg * 30;
  const saved = gmv * 0.20;
  return (
    <div className="bg-gray-900 border border-gray-800 rounded-2xl p-5">
      <h3 className="font-bold text-lg mb-6 text-white">First-Month Savings Calculator</h3>
      <div className="space-y-5 mb-6">
        <div><div className="flex justify-between mb-2"><span className="text-sm text-gray-400">Orders per day</span><span className="font-bold text-teal-400">{orders}</span></div><input type="range" min={5} max={200} value={orders} onChange={e => setOrders(+e.target.value)} className="w-full h-8 accent-teal-500" /></div>
        <div><div className="flex justify-between mb-2"><span className="text-sm text-gray-400">Average order value</span><span className="font-bold text-teal-400">${avg}</span></div><input type="range" min={15} max={150} value={avg} onChange={e => setAvg(+e.target.value)} className="w-full h-8 accent-teal-500" /></div>
      </div>
      <div className="grid grid-cols-2 gap-3 mb-4">
        <div className="bg-gray-800/60 border border-gray-700 rounded-xl p-4 text-center"><p className="text-xs text-gray-400 mb-1">Orders this month</p><p className="font-bold text-white text-lg">${gmv.toLocaleString()}</p></div>
        <div className="bg-teal-950/50 border border-teal-900/50 rounded-xl p-4 text-center"><p className="text-xs text-teal-400 mb-1">Boufet commission, first 30 days</p><p className="font-bold text-teal-400 text-lg">$0</p></div>
      </div>
      <div className="bg-gradient-to-r from-teal-900/50 to-emerald-900/50 border border-teal-700/50 rounded-2xl p-5 text-center">
        <p className="text-teal-300 text-sm mb-1">Kept in the first month, compared with 20% commission</p>
        <p className="text-4xl font-bold text-teal-400">${saved.toLocaleString()}</p>
        <p className="text-teal-300 text-sm mt-1">After 30 days: 20% per order, the same as the BC legal maximum for large apps' basic plans</p>
      </div>
    </div>
  );
};

// Old team login stored accounts in the browser; clear any leftovers.
try { localStorage.removeItem('boufet_team'); } catch { /* storage unavailable */ }

const api = async (path: string, token: string, init: RequestInit = {}) => {
  const res = await fetch(`${API}${path}`, { ...init, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(init.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e: any = new Error(data.error || `Error ${res.status}`); e.status = res.status; throw e; }
  return data;
};

const todayStr = () => new Date().toLocaleDateString('en-CA');
const fmtDate = (d: string) => d ? new Date(`${d}T12:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '';
const telHref = (p: string) => `tel:${p.replace(/[^\d+]/g, '')}`;
const mapHref = (a: string) => `https://maps.google.com/?q=${encodeURIComponent(a)}`;

/* ============ EDIT / ADD SHEET ============ */
const EMPTY: Partial<Restaurant> = { status: 'contacted' };
const ProspectSheet = ({ initial, onClose, onSave, onArchive }: { initial: Partial<Restaurant>; onClose: () => void; onSave: (r: Partial<Restaurant>) => Promise<void>; onArchive?: () => Promise<void> }) => {
  const [r, setR] = useState<Partial<Restaurant>>(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const isNew = !initial.id;
  const set = (k: keyof Restaurant, v: any) => setR(p => ({ ...p, [k]: v }));
  const save = async () => {
    if (!r.name?.trim()) return setErr('Restaurant name is required.');
    setBusy(true); setErr('');
    try { await onSave(r); onClose(); } catch (e: any) { setErr(e.message || 'Could not save.'); } finally { setBusy(false); }
  };
  const field = 'w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-xl text-base text-white focus:outline-none focus:ring-2 focus:ring-teal-500/50';
  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 bg-black/70 z-50 flex items-end sm:items-center justify-center" onClick={onClose}>
      <motion.div initial={{ y: 40 }} animate={{ y: 0 }} exit={{ y: 40 }} onClick={e => e.stopPropagation()}
        className="bg-gray-900 border border-gray-800 rounded-t-3xl sm:rounded-2xl w-full sm:max-w-md max-h-[92dvh] overflow-y-auto p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
        <div className="flex justify-between items-center mb-4">
          <h3 className="font-bold text-lg">{isNew ? 'Add to Pipeline' : 'Edit Restaurant'}</h3>
          <button onClick={onClose} className="p-2 -m-2" aria-label="Close"><X className="w-6 h-6 text-gray-400" /></button>
        </div>
        <div className="space-y-3">
          <div><label className="text-xs text-gray-400 mb-1 block">Status</label>
            <div className="grid grid-cols-2 gap-2">{STATUSES.map(s => (
              <button key={s} type="button" onClick={() => set('status', s)} className={`py-3 rounded-xl text-sm font-medium border ${r.status === s ? SC[s].color : 'border-gray-700 text-gray-400'}`}>{SC[s].label}</button>
            ))}</div></div>
          {([['Restaurant Name', 'name', 'text'], ['Contact Name', 'ownerName', 'text'], ['Phone', 'phone', 'tel'], ['Email', 'email', 'email'], ['Address', 'address', 'text'], ['Cuisine', 'cuisine', 'text'], ['Follow-up Date', 'followUpDate', 'date'], ['Est. Orders / Month', 'avgMonthlyOrders', 'number']] as const).map(([l, f, ty]) => (
            <div key={f}><label className="text-xs text-gray-400 mb-1 block">{l}</label>
              <input type={ty} inputMode={ty === 'number' ? 'numeric' : undefined} value={(r as any)[f] ?? ''} onChange={e => set(f, ty === 'number' ? (e.target.value === '' ? '' : +e.target.value) : e.target.value)} className={field} /></div>
          ))}
          <div><label className="text-xs text-gray-400 mb-1 block">Notes</label>
            <textarea value={r.notes || ''} onChange={e => set('notes', e.target.value)} rows={4} className={`${field} resize-none`} /></div>
          {!isNew && initial.updatedBy && <p className="text-xs text-gray-500">Last updated by {initial.updatedBy}{initial.updatedAt ? ` · ${new Date(initial.updatedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : ''}</p>}
          {err && <p className="text-red-400 text-sm">{err}</p>}
        </div>
        <div className="flex gap-3 mt-5">
          <button onClick={onClose} className="flex-1 py-3.5 rounded-xl bg-gray-800 text-gray-300 font-medium">Cancel</button>
          {initial.canEdit === false && <p className="text-xs text-yellow-400 w-full">This is {initial.assignedTo}'s restaurant — view only.</p>}
          <button onClick={save} disabled={busy || initial.canEdit === false} className="flex-1 py-3.5 rounded-xl bg-teal-600 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-60"><Save className="w-4 h-4" />{busy ? 'Saving…' : isNew ? 'Add' : 'Save'}</button>
        </div>
        {onArchive && <button onClick={async () => { if (!window.confirm(`Remove ${initial.name} from the pipeline?`)) return; setBusy(true); try { await onArchive(); onClose(); } catch (e: any) { setErr(e.message); setBusy(false); } }}
          className="w-full mt-3 py-3 rounded-xl text-red-400 text-sm flex items-center justify-center gap-2"><Archive className="w-4 h-4" />Remove from pipeline</button>}
      </motion.div>
    </motion.div>
  );
};

/* ============ MAIN ============ */
type Tab = 'kpi' | 'pipeline' | 'scripts' | 'calculator' | 'contacts';
const TABS: { id: Tab; label: string; icon: any }[] = [
  { id: 'kpi', label: 'Today', icon: BarChart2 }, { id: 'pipeline', label: 'Pipeline', icon: TrendingUp },
  { id: 'contacts', label: 'Contacts', icon: Users }, { id: 'scripts', label: 'Scripts', icon: FileText },
  { id: 'calculator', label: 'Calculator', icon: Calculator },
];

export const YolandaDashboard = () => {
  const [token, setToken] = useState<string>(() => { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; } });
  const [me, setMe] = useState<Me | null>(null);
  const [notice, setNotice] = useState('');
  const [tab, setTab] = useState<Tab>('kpi');
  const [rests, setRests] = useState<Restaurant[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadErr, setLoadErr] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<PipelineStatus | 'all'>('all');
  const [sheet, setSheet] = useState<Partial<Restaurant> | null>(null);
  const [toast, setToast] = useState('');
  const [copied, setCopied] = useState<number | null>(null);

  const signOut = useCallback((msg = '') => {
    try { localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
    setToken(''); setMe(null); setRests([]); setNotice(msg);
  }, []);

  const [mailFor, setMailFor] = useState<Restaurant | null>(null);
  const [earn, setEarn] = useState<{ total: number; signed: number; earning: number } | null>(null);
  const load = useCallback(async (tok = token) => {
    if (!tok) return;
    setLoading(true); setLoadErr('');
    try {
      const [m, list] = await Promise.all([api('/api/biz/me', tok), api('/api/biz/prospects', tok)]);
      setMe(m); setRests(list);
      api('/api/biz/commissions', tok).then((c: any) => {
        const rows = c.rows || [];
        setEarn({ total: rows.reduce((a: number, x: any) => a + Number(x.total_earned || 0), 0), signed: rows.length, earning: rows.filter((x: any) => x.status === 'earning').length });
      }).catch(() => {});
    } catch (e: any) {
      if (e.status === 401) signOut('Please sign in again.');
      else if (e.status === 403) signOut("This account doesn't have Business Hub access. Ask Jose.");
      else setLoadErr(e.message || "Couldn't load the pipeline.");
    } finally { setLoading(false); }
  }, [token, signOut]);

  useEffect(() => { if (token) load(token); }, [token]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 2500); return () => clearTimeout(t); }, [toast]);

  if (!token) return (
    <>
      {notice && <div className="fixed top-0 inset-x-0 z-50 bg-yellow-500/15 text-yellow-300 text-sm text-center px-4 py-2">{notice}</div>}
      <StaffLogin title="Boufet Business Hub" subtitle="Team sign-in" allowed={['bizdev']}
        onAuthed={(m) => { setNotice(''); setMe(m as Me); try { setToken(localStorage.getItem(TOKEN_KEY) || ''); } catch { /* ignore */ } }} />
    </>
  );

  const saveProspect = async (r: Partial<Restaurant>) => {
    const body = JSON.stringify({ name: r.name, ownerName: r.ownerName, phone: r.phone, email: r.email, address: r.address, cuisine: r.cuisine, status: r.status, followUpDate: r.followUpDate || '', notes: r.notes, avgMonthlyOrders: r.avgMonthlyOrders || 0 });
    if (r.id) {
      const updated: Restaurant = await api(`/api/biz/prospects/${r.id}`, token, { method: 'PATCH', body });
      setRests(prev => [updated, ...prev.filter(x => x.id !== updated.id)]);
      setToast('Saved');
    } else {
      const created: Restaurant = await api('/api/biz/prospects', token, { method: 'POST', body });
      setRests(prev => [created, ...prev]);
      setToast('Added to pipeline');
    }
  };
  const setStatus = async (r: Restaurant, status: PipelineStatus) => {
    const before = rests;
    setRests(prev => prev.map(x => x.id === r.id ? { ...x, status } : x));
    try { const u: Restaurant = await api(`/api/biz/prospects/${r.id}`, token, { method: 'PATCH', body: JSON.stringify({ status }) }); setRests(prev => prev.map(x => x.id === u.id ? u : x)); setToast(`${r.name}: ${SC[status].label}`); }
    catch (e: any) { setRests(before); setToast(e.message || "Couldn't save"); }
  };
  const archive = async (r: Partial<Restaurant>) => {
    await api(`/api/biz/prospects/${r.id}`, token, { method: 'DELETE' });
    setRests(prev => prev.filter(x => x.id !== r.id)); setToast('Removed');
  };

  const signed = rests.filter(r => r.status === 'signed');
  const meetings = rests.filter(r => r.status === 'meeting_booked');
  const contacted = rests.filter(r => r.status === 'contacted');
  const open = rests.filter(r => r.followUpDate && r.status !== 'signed' && r.status !== 'declined').sort((a, b) => a.followUpDate.localeCompare(b.followUpDate));
  const today = todayStr();
  const overdue = open.filter(r => r.followUpDate < today);
  const dueToday = open.filter(r => r.followUpDate === today);
  const upcoming = open.filter(r => r.followUpDate > today).slice(0, 5);
  const q = search.trim().toLowerCase();
  const filtered = rests.filter(r => (filter === 'all' || r.status === filter) && (!q || [r.name, r.ownerName, r.address, r.cuisine].some(v => (v || '').toLowerCase().includes(q))));
  const sortedContacts = [...rests].sort((a, b) => a.name.localeCompare(b.name));
  const firstName = (me?.name || '').split(' ')[0] || 'there';
  const initials = (me?.name || me?.email || '?').split(/[\s@]/).filter(Boolean).map(n => n[0]).join('').slice(0, 2).toUpperCase();

  const FollowRow = ({ r, tone }: { r: Restaurant; tone: string }) => (
    <button onClick={() => setSheet(r)} className="w-full flex justify-between items-center gap-3 p-3.5 bg-gray-800 rounded-xl text-left active:bg-gray-700">
      <div className="min-w-0"><p className="font-medium text-sm truncate">{r.name}</p><p className="text-xs text-gray-400 truncate">{r.ownerName}{r.phone ? ` · ${r.phone}` : ''}</p></div>
      <span className={`text-xs px-2 py-1 rounded-full flex-shrink-0 ${tone}`}>{fmtDate(r.followUpDate)}</span>
    </button>
  );

  return (
    <div className="min-h-[100dvh] bg-gray-950 text-white">
      {/* Header */}
      <header className="sticky top-0 z-30 bg-gray-900/95 backdrop-blur border-b border-gray-800 px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3">
        <div className="max-w-5xl mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-teal-600 flex items-center justify-center font-bold flex-shrink-0">B</div>
            <div className="min-w-0"><h1 className="font-bold leading-tight truncate">Business Hub</h1><p className="text-xs text-gray-400 truncate">{me ? me.name : 'Loading…'}</p></div>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={() => load()} className="p-2.5 rounded-xl bg-gray-800 active:bg-gray-700" aria-label="Refresh"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /></button>
            <div className="w-9 h-9 rounded-full bg-gradient-to-br from-teal-500 to-teal-700 flex items-center justify-center font-bold text-sm">{initials}</div>
            <button onClick={() => signOut()} className="p-2.5 rounded-xl bg-gray-800 active:bg-gray-700" aria-label="Sign out"><LogOut className="w-4 h-4" /></button>
          </div>
        </div>
        {/* Desktop tabs */}
        <nav className="hidden sm:flex max-w-5xl mx-auto gap-2 mt-3">
          {TABS.map(t => <button key={t.id} onClick={() => setTab(t.id)} className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium ${tab === t.id ? 'bg-teal-600 text-white' : 'bg-gray-800 text-gray-400 hover:bg-gray-700'}`}><t.icon className="w-4 h-4" />{t.label}</button>)}
        </nav>
      </header>

      <main className="max-w-5xl mx-auto px-4 pt-4 pb-28 sm:pb-10">
        {loadErr && <div className="mb-4 p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-sm text-red-300 flex items-center justify-between gap-3"><span>{loadErr}</span><button onClick={() => load()} className="underline flex-shrink-0">Retry</button></div>}
        {loading && !rests.length && <p className="text-gray-500 text-sm py-10 text-center">Loading pipeline…</p>}

        {tab === 'kpi' && me && <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="space-y-4">
          <p className="text-gray-300">Hi {firstName} 👋 {overdue.length + dueToday.length > 0 ? `You have ${overdue.length + dueToday.length} follow-up${overdue.length + dueToday.length === 1 ? '' : 's'} to do.` : 'No follow-ups due today.'}</p>
          <div className="grid grid-cols-3 gap-3">
            {[{ l: 'Signed', v: signed.length, c: 'text-teal-400', I: CheckCircle, f: 'signed' }, { l: 'Meetings', v: meetings.length, c: 'text-yellow-400', I: Calendar, f: 'meeting_booked' }, { l: 'To Follow', v: contacted.length, c: 'text-blue-400', I: Phone, f: 'contacted' }].map(({ l, v, c, I, f }) => (
              <button key={l} onClick={() => { setFilter(f as PipelineStatus); setTab('pipeline'); }} className="bg-gray-900 border border-gray-800 rounded-2xl p-4 text-left active:bg-gray-800">
                <I className={`w-4 h-4 ${c} mb-2`} /><p className={`text-2xl font-bold ${c}`}>{v}</p><p className="text-xs text-gray-400">{l}</p>
              </button>
            ))}
          </div>
          <div className="bg-gradient-to-r from-teal-900/40 to-gray-900 border border-teal-800/40 rounded-2xl p-5">
            <div className="flex justify-between items-end mb-3"><div><h3 className="font-bold">Launch goal</h3><p className="text-gray-400 text-sm">Sign 10 restaurants</p></div><p className="text-2xl font-bold text-teal-400">{signed.length}/10</p></div>
            <div className="w-full bg-gray-800 rounded-full h-3"><div className="bg-gradient-to-r from-teal-500 to-emerald-400 h-3 rounded-full" style={{ width: `${Math.min(100, (signed.length / 10) * 100)}%` }} /></div>
          </div>
          {earn && (
            <div className="bg-gray-900 border border-gray-800 rounded-2xl p-5">
              <div className="flex justify-between items-end"><div><h3 className="font-bold">My commission</h3><p className="text-gray-400 text-sm">{earn.signed} signed by you · {earn.earning} taking orders</p></div><p className="text-2xl font-bold text-emerald-400">${earn.total.toFixed(2)}</p></div>
              <p className="text-xs text-gray-500 mt-2">Bonus is earned when a restaurant you signed completes its first delivery; then you earn a share of Boufet's commission on its orders.</p>
            </div>
          )}
          {(overdue.length > 0 || dueToday.length > 0) && <div className="bg-gray-900 border border-gray-800 rounded-2xl p-4">
            <h3 className="font-bold mb-3 flex items-center gap-2"><AlertCircle className="w-4 h-4 text-red-400" />Due now</h3>
            <div className="space-y-2">{[...dueToday, ...overdue].slice(0, 6).map(r => <FollowRow key={r.id} r={r} tone={r.followUpDate < today ? 'bg-red-500/15 text-red-300' : 'bg-yellow-500/15 text-yellow-300'} />)}</div>
            {overdue.length + dueToday.length > 6 && <button onClick={() => { setFilter('all'); setTab('pipeline'); }} className="w-full mt-3 py-3 rounded-xl bg-gray-800 text-sm text-teal-400">+{overdue.length + dueToday.length - 6} more in Pipeline</button>}
          </div>}
          <div className="bg-gray-900 border border-gray-800 rounded-2xl p-4">
            <h3 className="font-bold mb-3 flex items-center gap-2"><Clock className="w-4 h-4 text-yellow-400" />Coming up</h3>
            {upcoming.length ? <div className="space-y-2">{upcoming.map(r => <FollowRow key={r.id} r={r} tone="bg-gray-700 text-gray-300" />)}</div> : <p className="text-sm text-gray-500">Nothing scheduled. Add follow-up dates in the pipeline.</p>}
          </div>
        </motion.div>}

        {tab === 'pipeline' && <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
          <div className="sticky top-[68px] sm:top-[116px] z-20 bg-gray-950 pb-3 -mx-4 px-4 pt-1">
            <div className="relative mb-3"><Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500" /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search name, area, cuisine…" className="w-full pl-10 pr-4 py-3 bg-gray-900 border border-gray-800 rounded-xl text-base focus:outline-none focus:ring-2 focus:ring-teal-500/50" /></div>
            <div className="flex gap-2 overflow-x-auto no-scrollbar -mx-4 px-4">{(['all', ...STATUSES] as const).map(s => {
              const n = s === 'all' ? rests.length : rests.filter(r => r.status === s).length;
              return <button key={s} onClick={() => setFilter(s)} className={`px-3.5 py-2 rounded-full text-sm font-medium whitespace-nowrap ${filter === s ? 'bg-teal-600 text-white' : 'bg-gray-900 border border-gray-800 text-gray-400'}`}>{s === 'all' ? 'All' : SC[s].label} · {n}</button>;
            })}</div>
          </div>
          <div className="space-y-3">{filtered.map(r => (
            <div key={r.id} className="bg-gray-900 border border-gray-800 rounded-2xl p-4">
              <button onClick={() => setSheet(r)} className="w-full text-left">
                <div className="flex justify-between items-start gap-3">
                  <div className="min-w-0"><h3 className="font-bold leading-snug">{r.name}</h3><p className="text-sm text-gray-400 truncate">{[r.ownerName, r.cuisine].filter(Boolean).join(' · ')}</p>
                    <p className={`text-xs mt-0.5 ${r.mine ? 'text-teal-400' : r.assignedTo ? 'text-gray-500' : 'text-yellow-500'}`}>{r.mine ? 'Yours' : r.assignedTo ? `${r.assignedTo}'s` : 'Open — edit it to claim it'}{r.signedBy ? ` · signed by ${r.signedBy}` : ''}</p></div>
                  <span className={`text-xs px-2 py-1 rounded-full border flex-shrink-0 ${SC[r.status].color}`}>{SC[r.status].label}</span>
                </div>
                {r.address && <p className="text-xs text-gray-500 flex items-center gap-1 mt-1.5"><MapPin className="w-3 h-3 flex-shrink-0" /><span className="truncate">{r.address}</span></p>}
                {r.notes && <p className="text-sm text-gray-300 bg-gray-800 rounded-xl px-3 py-2 mt-3 line-clamp-3">{r.notes}</p>}
                {r.followUpDate && <p className={`text-xs mt-2 flex items-center gap-1 ${r.followUpDate < today && r.status !== 'signed' && r.status !== 'declined' ? 'text-red-400' : 'text-yellow-400'}`}><Clock className="w-3 h-3" />Follow up {fmtDate(r.followUpDate)}</p>}
              </button>
              <div className="grid grid-cols-3 gap-2 mt-3">
                {r.phone ? <a href={telHref(r.phone)} className="flex items-center justify-center gap-1.5 py-3 bg-gray-800 active:bg-gray-700 rounded-xl text-sm"><Phone className="w-4 h-4" />Call</a> : <span className="py-3 bg-gray-800/40 rounded-xl text-sm text-gray-600 text-center">No phone</span>}
                {r.email ? <button onClick={() => setMailFor(r)} className="flex items-center justify-center gap-1.5 py-3 bg-gray-800 active:bg-gray-700 rounded-xl text-sm"><Mail className="w-4 h-4" />Email</button> : <span className="py-3 bg-gray-800/40 rounded-xl text-sm text-gray-600 text-center">No email</span>}
                {r.address ? <a href={mapHref(r.address)} target="_blank" rel="noreferrer" className="flex items-center justify-center gap-1.5 py-3 bg-gray-800 active:bg-gray-700 rounded-xl text-sm"><MapPin className="w-4 h-4" />Map</a> : <span className="py-3 bg-gray-800/40 rounded-xl text-sm text-gray-600 text-center">No address</span>}
              </div>
              <select value={r.status} onChange={e => setStatus(r, e.target.value as PipelineStatus)} className="w-full mt-2 px-3 py-3 bg-gray-800 border border-gray-700 rounded-xl text-sm text-white" aria-label="Change status">
                {STATUSES.map(s => <option key={s} value={s}>Status: {SC[s].label}</option>)}
              </select>
            </div>
          ))}
          {!loading && filtered.length === 0 && <p className="text-center text-gray-500 text-sm py-10">No restaurants match.</p>}
          </div>
        </motion.div>}

        {tab === 'contacts' && <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
          <div className="bg-gray-900 border border-gray-800 rounded-2xl divide-y divide-gray-800">{sortedContacts.map(r => (
            <div key={r.id} className="flex items-center gap-3 p-3.5">
              <button onClick={() => setSheet(r)} className="flex-1 min-w-0 text-left">
                <p className="font-medium text-sm truncate">{r.name}</p>
                <p className="text-xs text-gray-400 truncate">{[r.ownerName, r.phone].filter(Boolean).join(' · ') || '—'}</p>
              </button>
              {r.phone && <a href={telHref(r.phone)} className="p-3 rounded-xl bg-gray-800 active:bg-gray-700" aria-label={`Call ${r.name}`}><Phone className="w-4 h-4 text-teal-400" /></a>}
              {r.email && <a href={`mailto:${r.email}`} className="p-3 rounded-xl bg-gray-800 active:bg-gray-700" aria-label={`Email ${r.name}`}><Mail className="w-4 h-4 text-teal-400" /></a>}
            </div>
          ))}</div>
        </motion.div>}

        {tab === 'scripts' && <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
          <p className="text-gray-400 text-sm mb-4">Use these word for word until you close 20 restaurants.</p>
          <div className="grid md:grid-cols-2 gap-3">{SCRIPTS.map(s => (
            <div key={s.id} className="bg-gray-900 border border-gray-800 rounded-2xl overflow-hidden">
              <div className={`bg-gradient-to-r ${s.color} px-4 py-3`}><span className="text-xs text-white/80 bg-white/10 px-2 py-0.5 rounded-full">{s.tag}</span><h3 className="font-bold text-white mt-1.5">{s.title}</h3></div>
              <div className="p-4"><p className="text-[15px] text-gray-200 leading-relaxed">{fillTemplate(s.content, null, me)}</p>
                <button onClick={() => { navigator.clipboard?.writeText(fillTemplate(s.content, null, me)); setCopied(s.id); setTimeout(() => setCopied(null), 1500); }} className="mt-3 flex items-center gap-1.5 text-sm text-teal-400 py-1"><Copy className="w-4 h-4" />{copied === s.id ? 'Copied' : 'Copy'}</button></div>
            </div>
          ))}</div>
          <h2 className="font-bold text-lg mt-6 mb-1 flex items-center gap-2"><Mail className="w-5 h-5 text-teal-400" />Email templates</h2>
          <p className="text-gray-400 text-sm mb-3">On a restaurant in Pipeline, tap <b>Email</b> to open one of these already filled in with their name and yours.</p>
          <div className="grid md:grid-cols-2 gap-3">{EMAILS.map(e => (
            <div key={e.id} className="bg-gray-900 border border-gray-800 rounded-2xl p-4">
              <div className="flex justify-between items-start gap-2"><h3 className="font-bold">{e.title}</h3><span className="text-xs text-gray-400 bg-gray-800 px-2 py-0.5 rounded-full">{e.when}</span></div>
              <p className="text-sm text-teal-300 mt-2">Subject: {fillTemplate(e.subject, null, me)}</p>
              <pre className="text-[13px] text-gray-300 whitespace-pre-wrap font-sans mt-2 max-h-48 overflow-y-auto">{fillTemplate(e.body, null, me)}</pre>
              <button onClick={() => { navigator.clipboard?.writeText(`Subject: ${fillTemplate(e.subject, null, me)}\n\n${fillTemplate(e.body, null, me)}`); setCopied(1000 + EMAILS.indexOf(e)); setTimeout(() => setCopied(null), 1500); }} className="mt-3 flex items-center gap-1.5 text-sm text-teal-400 py-1"><Copy className="w-4 h-4" />{copied === 1000 + EMAILS.indexOf(e) ? 'Copied' : 'Copy'}</button>
            </div>
          ))}</div>
          <div className="mt-4 bg-gradient-to-r from-teal-900/40 to-gray-900 border border-teal-800/40 rounded-2xl p-4"><h3 className="font-bold mb-2 flex items-center gap-2"><Zap className="w-4 h-4 text-yellow-400" />Customer One-Liner</h3><p className="text-gray-200">"Boufet charges you less, pays drivers more, and was built right here in Vancouver — not in a boardroom in San Francisco."</p></div>
        </motion.div>}

        {tab === 'calculator' && <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}><p className="text-gray-400 text-sm mb-4">Show this on your phone while pitching.</p><Calc /></motion.div>}
      </main>

      {/* Add button */}
      {(tab === 'pipeline' || tab === 'kpi') && me && <button onClick={() => setSheet({ ...EMPTY })} className="fixed right-4 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] sm:bottom-6 z-30 flex items-center gap-2 px-5 py-4 bg-teal-600 active:bg-teal-700 rounded-full font-bold shadow-xl shadow-black/40"><Plus className="w-5 h-5" />Add</button>}

      {/* Mobile bottom tabs */}
      <nav className="sm:hidden fixed bottom-0 inset-x-0 z-30 bg-gray-900/95 backdrop-blur border-t border-gray-800 flex pb-[env(safe-area-inset-bottom)]">
        {TABS.map(t => <button key={t.id} onClick={() => setTab(t.id)} className={`flex-1 flex flex-col items-center gap-1 py-2.5 ${tab === t.id ? 'text-teal-400' : 'text-gray-500'}`}><t.icon className="w-5 h-5" /><span className="text-[11px]">{t.label}</span></button>)}
      </nav>

      {mailFor && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-end md:items-center justify-center p-3" onClick={() => setMailFor(null)}>
          <div className="w-full max-w-md bg-gray-900 border border-gray-700 rounded-2xl p-4" onClick={(ev) => ev.stopPropagation()}>
            <div className="flex justify-between items-center mb-3"><h3 className="font-bold">Email {mailFor.name}</h3><button onClick={() => setMailFor(null)} aria-label="Close"><X className="w-5 h-5 text-gray-400" /></button></div>
            <div className="space-y-2">{EMAILS.map(e => (
              <a key={e.id} href={mailtoFor(e, mailFor, me)} onClick={() => setMailFor(null)} className="block p-3 rounded-xl bg-gray-800 active:bg-gray-700">
                <div className="flex justify-between"><span className="font-semibold">{e.title}</span><span className="text-xs text-gray-400">{e.when}</span></div>
                <p className="text-xs text-gray-400 mt-0.5 truncate">{fillTemplate(e.subject, mailFor, me)}</p>
              </a>))}
            </div>
            <a href={`mailto:${mailFor.email}`} onClick={() => setMailFor(null)} className="block text-center text-sm text-gray-400 underline mt-3">Blank email</a>
          </div>
        </div>
      )}
      <AnimatePresence>{sheet && <ProspectSheet key={sheet.id || 'new'} initial={sheet} onClose={() => setSheet(null)} onSave={saveProspect} onArchive={sheet.id ? () => archive(sheet) : undefined} />}</AnimatePresence>
      <AnimatePresence>{toast && <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="fixed left-1/2 -translate-x-1/2 bottom-[calc(6rem+env(safe-area-inset-bottom))] sm:bottom-8 z-50 px-4 py-2.5 bg-gray-800 border border-gray-700 rounded-full text-sm shadow-lg">{toast}</motion.div>}</AnimatePresence>
    </div>
  );
};
