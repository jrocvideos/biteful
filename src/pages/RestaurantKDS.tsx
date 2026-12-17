import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { io } from 'socket.io-client';

const API_URL = (import.meta as any).env?.VITE_API_URL || 'https://api.boufet.com';
const TOKEN_KEY = 'boufet_kds_session';
const CACHE_KEY = 'boufet_kds_last_orders';

type Item = { id: string; name: string; quantity: number; special_instructions?: string | null };
type KOrder = {
  id: string; status: string; created_at: string; accepted_at?: string | null; customer_name: string; customer_address?: string;
  total: number; tip: number; delivery_type: string; special_instructions?: string | null;
  allergies?: string | null; allergy_flags: string[]; allergy_checked_at?: string | null;
  prep_minutes?: number | null; ready_by?: string | null; items: Item[];
};
type Session = { token: string; restaurant_id: string; name: string };

const store = {
  get(): Session | null { try { return JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null'); } catch { return null; } },
  set(s: Session | null) { try { if (s) localStorage.setItem(TOKEN_KEY, JSON.stringify(s)); else localStorage.removeItem(TOKEN_KEY); } catch { /* private mode */ } },
};
const shortId = (id: string) => `#${id.replace(/-/g, '').slice(0, 4).toUpperCase()}`;
const mins = (ms: number) => Math.round(ms / 60000);
const NEW = ['pending_payment', 'incoming', 'paid', 'confirmed'];
const WITH_DRIVER = ['driver_assigned', 'picked_up', 'out_for_delivery', 'arrived'];
const DRIVER_LABEL: Record<string, string> = { ready: 'Waiting for driver', ready_for_pickup: 'Waiting for driver', driver_assigned: 'Driver on the way', arrived: 'Driver is here', picked_up: 'Picked up', out_for_delivery: 'Picked up' };

// ---------- PIN sign-in ----------
const PinLogin = ({ onDone }: { onDone: (s: Session) => void }) => {
  const [pin, setPin] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async (p: string) => {
    setBusy(true); setErr('');
    try {
      const r = await fetch(`${API_URL}/api/kds/verify-pin`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: p }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(d.error || 'Wrong PIN'); setPin(''); return; }
      const s = { token: d.token, restaurant_id: d.restaurant_id, name: d.name };
      store.set(s); onDone(s);
    } catch { setErr('No connection. Check the Wi-Fi.'); } finally { setBusy(false); }
  };
  const press = (k: string) => {
    if (busy) return;
    if (k === '⌫') return setPin((p) => p.slice(0, -1));
    if (k === 'OK') { if (pin.length >= 4) go(pin); return; }
    setPin((p) => (p.length < 8 ? p + k : p));
  };
  return (
    <main className="min-h-screen bg-slate-950 text-white flex items-center justify-center p-6">
      <div className="w-full max-w-sm text-center">
        <div className="mx-auto mb-4 h-14 w-14 rounded-2xl bg-teal-500 flex items-center justify-center text-2xl font-black text-slate-950">B</div>
        <h1 className="text-2xl font-bold">Boufet Kitchen</h1>
        <p className="mt-1 text-slate-400">Enter your restaurant's kitchen PIN</p>
        <div className="my-6 flex justify-center gap-3 h-6">
          {Array.from({ length: Math.max(4, pin.length) }).map((_, i) => <span key={i} className={`h-4 w-4 rounded-full ${i < pin.length ? 'bg-teal-400' : 'bg-slate-700'}`} />)}
        </div>
        {err && <p className="mb-4 text-red-400 font-medium">{err}</p>}
        <div className="grid grid-cols-3 gap-3">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', 'OK'].map((k) => (
            <button key={k} onClick={() => press(k)} disabled={busy}
              className={`h-16 rounded-2xl text-2xl font-bold ${k === 'OK' ? 'bg-teal-500 text-slate-950' : 'bg-slate-800 hover:bg-slate-700'} disabled:opacity-50`}>{k}</button>
          ))}
        </div>
        <p className="mt-6 text-xs text-slate-500">Don't have a PIN? Ask Boufet support.</p>
      </div>
    </main>
  );
};

// ---------- One order ticket ----------
const Ticket = ({ o, now, reasons, prepChoices, act }: {
  o: KOrder; now: number; reasons: string[]; prepChoices: number[];
  act: (path: string, body?: any) => Promise<string | null>;
}) => {
  const [rejecting, setRejecting] = useState(false);
  const [other, setOther] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const isNew = NEW.includes(o.status);
  const cooking = o.status === 'preparing';
  const hasAllergy = o.allergy_flags.length > 0;
  const allergyOk = !!o.allergy_checked_at;
  const age = mins(now - new Date(o.created_at).getTime());
  const left = o.ready_by ? mins(new Date(o.ready_by).getTime() - now) : null;
  const late = cooking && left !== null && left < 0;
  const waitingTooLong = isNew && age >= 3;

  const run = async (path: string, body?: any) => {
    setBusy(true); setErr('');
    const e = await act(path, body);
    if (e) setErr(e);
    setBusy(false);
  };

  const border = (hasAllergy && !allergyOk) || late ? 'border-red-500' : isNew ? (waitingTooLong ? 'border-amber-400 animate-pulse' : 'border-amber-400') : cooking ? 'border-sky-500' : 'border-emerald-600';
  return (
    <article className={`rounded-2xl border-2 ${border} bg-slate-900 p-4 flex flex-col gap-3`}>
      <header className="flex items-start justify-between gap-2">
        <div>
          <div className="text-2xl font-black tracking-tight">{shortId(o.id)} <span className="text-lg font-semibold text-slate-300">{o.customer_name}</span></div>
          <div className="text-sm text-slate-400">{o.delivery_type === 'scheduled' ? 'Scheduled' : 'Delivery · ASAP'} · {age < 1 ? 'just now' : `${age} min ago`}</div>
        </div>
        {cooking && left !== null && (
          <div className={`text-right ${late ? 'text-red-400' : left <= 3 ? 'text-amber-300' : 'text-sky-300'}`}>
            <div className="text-3xl font-black tabular-nums">{late ? `+${-left}` : left}<span className="text-base font-bold"> min</span></div>
            <div className="text-xs font-semibold uppercase">{late ? 'late' : 'to ready'}</div>
          </div>
        )}
      </header>

      {hasAllergy && (
        <div className={`rounded-xl p-3 ${allergyOk ? 'bg-red-500/10 border border-red-500/40' : 'bg-red-600 text-white'}`}>
          <div className="font-black uppercase tracking-wide">⚠ Allergy: {o.allergy_flags.join(', ')}</div>
          {o.allergies && <div className="mt-1 font-semibold">"{o.allergies}"</div>}
          {!allergyOk ? (
            <button disabled={busy} onClick={() => run(`/api/kitchen/orders/${o.id}/allergy-checked`)}
              className="mt-2 w-full min-h-12 rounded-lg bg-white text-red-700 font-black">I've read the allergy note</button>
          ) : <div className="mt-1 text-xs text-red-300">Read by the kitchen ✓</div>}
        </div>
      )}

      <ul className="flex flex-col gap-1.5">
        {o.items.map((it) => (
          <li key={it.id}>
            <div className="text-lg"><span className="font-black text-teal-300 mr-2">{it.quantity}×</span><span className="font-semibold">{it.name}</span></div>
            {it.special_instructions && <div className="ml-8 text-amber-300 font-medium">↳ {it.special_instructions}</div>}
          </li>
        ))}
      </ul>
      {o.special_instructions && <div className="rounded-lg bg-amber-400/10 p-2 text-amber-200 font-medium">Note: {o.special_instructions}</div>}

      {err && <div className="text-red-400 text-sm font-medium">{err}</div>}

      {isNew && !rejecting && (
        <div>
          <div className="text-xs font-bold uppercase text-slate-400 mb-1.5">Accept · ready in</div>
          <div className="grid grid-cols-5 gap-1.5">
            {prepChoices.filter((m) => m >= 10 && m <= 45 && m !== 25).map((m) => (
              <button key={m} disabled={busy || (hasAllergy && !allergyOk)} onClick={() => run(`/api/kitchen/orders/${o.id}/accept`, { prep_minutes: m })}
                className="min-h-14 rounded-xl bg-teal-500 text-slate-950 text-xl font-black leading-none disabled:opacity-30">{m}<span className="block text-[10px] font-bold uppercase">min</span></button>
            ))}
          </div>
          {hasAllergy && !allergyOk && <div className="mt-1 text-xs text-red-300">Read the allergy note to accept.</div>}
          <button disabled={busy} onClick={() => setRejecting(true)} className="mt-2 w-full min-h-11 rounded-xl border border-slate-600 text-slate-300 font-semibold">Can't make it</button>
        </div>
      )}

      {isNew && rejecting && (
        <div className="rounded-xl bg-slate-800 p-3">
          <div className="font-bold mb-2">Why can't you make it? The customer gets a full refund.</div>
          <div className="grid grid-cols-2 gap-2">
            {reasons.filter((r) => r !== 'Other').map((r) => (
              <button key={r} disabled={busy} onClick={() => run(`/api/kitchen/orders/${o.id}/reject`, { reason: r })}
                className="min-h-12 rounded-lg bg-slate-700 hover:bg-red-600 font-semibold text-sm">{r}</button>
            ))}
          </div>
          <div className="mt-2 flex gap-2">
            <input value={other} onChange={(e) => setOther(e.target.value)} placeholder="Other reason…" maxLength={200}
              className="flex-1 min-h-12 rounded-lg bg-slate-950 border border-slate-700 px-3" />
            <button disabled={busy || !other.trim()} onClick={() => run(`/api/kitchen/orders/${o.id}/reject`, { reason: 'Other', note: other })}
              className="min-h-12 px-4 rounded-lg bg-red-600 font-bold disabled:opacity-40">Send</button>
          </div>
          <button onClick={() => setRejecting(false)} className="mt-2 w-full min-h-11 rounded-lg text-slate-400">Back</button>
        </div>
      )}

      {cooking && (
        <div className="grid grid-cols-3 gap-2">
          <button disabled={busy} onClick={() => run(`/api/kitchen/orders/${o.id}/more-time`, { minutes: 5 })}
            className="min-h-14 rounded-xl bg-slate-700 font-bold">+5 min</button>
          <button disabled={busy} onClick={() => run(`/api/kitchen/orders/${o.id}/ready`)}
            className="col-span-2 min-h-14 rounded-xl bg-emerald-500 text-slate-950 text-xl font-black">Ready ✓</button>
        </div>
      )}

      {!isNew && !cooking && (
        <div className="min-h-12 rounded-xl bg-emerald-500/10 text-emerald-300 font-bold flex items-center justify-center">{DRIVER_LABEL[o.status] || o.status}</div>
      )}
    </article>
  );
};

const Col = ({ title, list, tone, empty, render }: { title: string; list: KOrder[]; tone: string; empty: string; render: (o: KOrder) => JSX.Element }) => (
  <section className="flex flex-col gap-3 min-w-0">
    <h2 className={`flex items-center justify-between text-lg font-black uppercase tracking-wide ${tone}`}>{title}<span className="rounded-full bg-slate-800 px-3 py-0.5 text-base text-white">{list.length}</span></h2>
    {list.map(render)}
    {!list.length && <div className="rounded-2xl border border-dashed border-slate-700 py-10 text-center text-slate-500">{empty}</div>}
  </section>
);

// ---------- Kitchen screen ----------
export const RestaurantKDS = () => {
  useParams(); // /kds/:slug still opens this; the PIN decides which restaurant
  const [session, setSession] = useState<Session | null>(() => store.get());
  const [orders, setOrders] = useState<KOrder[]>([]);
  const [reasons, setReasons] = useState<string[]>([]);
  const [prepChoices, setPrep] = useState<number[]>([10, 15, 20, 30, 45]);
  const [online, setOnline] = useState(false);
  const [loadErr, setLoadErr] = useState('');
  const [sound, setSound] = useState(true);
  const [now, setNow] = useState(Date.now());
  const known = useRef<Set<string>>(new Set());
  const loaded = useRef(false);
  const reported = useRef<Set<string>>(new Set());
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  const soundRef = useRef(sound); soundRef.current = sound;

  const signOut = useCallback(() => { store.set(null); setSession(null); setOrders([]); known.current = new Set(); loaded.current = false; }, []);

  const load = useCallback(async () => {
    if (!session) return;
    try {
      const r = await fetch(`${API_URL}/api/kitchen/orders`, { headers: { Authorization: `Bearer ${session.token}` } });
      if (r.status === 401 || r.status === 403) { signOut(); return; }
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      const list: KOrder[] = d.orders || [];
      const fresh = list.filter((o) => NEW.includes(o.status) && !known.current.has(o.id));
      if (loaded.current && fresh.length && soundRef.current) new Audio('/sounds/bell.mp3').play().catch(() => {});
      list.forEach((o) => known.current.add(o.id));
      loaded.current = true;
      // Tell Boufet these new orders are on screen (if not, support gets an alarm after 60 s)
      const showing = list.filter((o) => NEW.includes(o.status) && !reported.current.has(o.id)).map((o) => o.id);
      if (showing.length) fetch(`${API_URL}/api/kitchen/seen`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.token}` }, body: JSON.stringify({ order_ids: showing }) })
        .then((x) => { if (x.ok) showing.forEach((id) => reported.current.add(id)); }).catch(() => {});
      try { localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), orders: list })); } catch { /* ignore */ }
      setCachedAt(null);
      setOrders(list); setReasons(d.reject_reasons || []); if (d.prep_choices) setPrep(d.prep_choices); setLoadErr('');
    } catch (e: any) {
      setLoadErr(e.message || 'Could not load orders');
      // Offline: keep showing the last tickets so the line keeps cooking
      try { const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); if (c?.orders) { setOrders((prev) => (prev.length ? prev : c.orders)); setCachedAt(c.at); } } catch { /* ignore */ }
    }
  }, [session, signOut]);

  useEffect(() => {
    if (!session) return;
    load();
    const poll = setInterval(load, 15000);          // backup if the live connection drops
    const tick = setInterval(() => setNow(Date.now()), 15000);
    const socket = io(API_URL, { transports: ['websocket', 'polling'], reconnection: true });
    socket.on('connect', () => { setOnline(true); socket.emit('join_restaurant', session.restaurant_id); load(); });
    socket.on('disconnect', () => setOnline(false));
    socket.on('new_order', load);
    socket.on('order_update', load);
    return () => { clearInterval(poll); clearInterval(tick); socket.disconnect(); };
  }, [session, load]);

  const act = useCallback(async (path: string, body?: any) => {
    if (!session) return 'Signed out';
    try {
      const r = await fetch(`${API_URL}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.token}` }, body: JSON.stringify(body || {}) });
      const d = await r.json().catch(() => ({}));
      await load();
      return r.ok ? null : (d.error || `Error ${r.status}`);
    } catch { return 'No connection. Try again.'; }
  }, [session, load]);

  const cols = useMemo(() => ({
    fresh: orders.filter((o) => NEW.includes(o.status)),
    cooking: orders.filter((o) => o.status === 'preparing').sort((a, b) => new Date(a.ready_by || 0).getTime() - new Date(b.ready_by || 0).getTime()),
    out: orders.filter((o) => ['ready', 'ready_for_pickup', ...WITH_DRIVER].includes(o.status)),
  }), [orders]);

  if (!session) return <PinLogin onDone={setSession} />;

  const lateCount = cols.cooking.filter((o) => o.ready_by && new Date(o.ready_by).getTime() < now).length;
  const render = (o: KOrder) => <Ticket key={o.id} o={o} now={now} reasons={reasons} prepChoices={prepChoices} act={act} />;

  return (
    <div className="min-h-screen bg-slate-950 text-white">
      <header className="sticky top-0 z-10 bg-slate-900/95 backdrop-blur border-b border-slate-800 px-4 py-3 flex flex-wrap items-center gap-3 justify-between">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-10 w-10 rounded-xl bg-teal-500 flex items-center justify-center font-black text-slate-950">B</div>
          <div className="min-w-0">
            <div className="font-black text-lg truncate">{session.name}</div>
            <div className={`text-xs font-semibold ${online ? 'text-emerald-400' : 'text-red-400'}`}>{online ? '● Live' : '● Reconnecting… (checking every 15 s)'}</div>
          </div>
        </div>
        <div className="flex items-center gap-2 text-sm">
          {lateCount > 0 && <span className="rounded-full bg-red-600 px-3 py-1 font-bold">{lateCount} late</span>}
          <span className="text-2xl font-black tabular-nums">{new Date(now).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
          <button onClick={() => setSound((s) => !s)} className="min-h-11 rounded-lg bg-slate-800 px-3 font-semibold">{sound ? '🔔 On' : '🔕 Off'}</button>
          <button onClick={signOut} className="min-h-11 rounded-lg bg-slate-800 px-3 font-semibold">Sign out</button>
        </div>
      </header>
      {loadErr && <div className="bg-red-600 text-white px-4 py-3 font-bold">
        {cachedAt ? `OFFLINE — showing orders from ${new Date(cachedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. Keep cooking; new orders will appear when the internet is back.` : `Couldn't refresh orders: ${loadErr}`}
      </div>}
      <main className="grid gap-4 p-4 md:grid-cols-3">
        <Col title="New" list={cols.fresh} tone="text-amber-300" empty="No new orders" render={render} />
        <Col title="Cooking" list={cols.cooking} tone="text-sky-300" empty="Kitchen is clear" render={render} />
        <Col title="Ready / driver" list={cols.out} tone="text-emerald-300" empty="Nothing waiting" render={render} />
      </main>
    </div>
  );
};
