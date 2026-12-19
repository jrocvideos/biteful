import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  User, Truck, BarChart2, Shield, Settings, HelpCircle, LogOut, ChevronRight, ChevronLeft,
  Mail, Phone, ShoppingBasket, AlertTriangle,
} from 'lucide-react';

const API: string = (import.meta as any).env.VITE_API_URL || 'https://api.boufet.com';
const SUPPORT_EMAIL = 'support@boufet.com';

export interface DriverProfile {
  id: string; email: string; first_name: string; last_name: string; phone: string; member_since: string;
  vehicle: { vehicle_type: string; make_model: string | null; colour: string | null; plate: string | null } | null;
  stats: { delivered_total: number; delivered_30d: number; cancelled_30d: number; completion_rate_30d: number | null; customer_rating: number | null; first_delivery_at: string | null };
}

export interface DriverPrefs { vapeDelivery: boolean; cashOnDelivery: boolean; sound: boolean }

type View = 'menu' | 'profile' | 'vehicle' | 'data' | 'safety' | 'settings' | 'help';

const VEHICLES: [string, string][] = [
  ['car', 'Car'], ['ebike', 'E-bike'], ['bike', 'Bicycle'], ['scooter', 'E-scooter'], ['motorcycle', 'Motorcycle / moped'], ['walk', 'On foot'],
];

interface Props {
  darkMode: boolean;
  setDarkMode: (v: boolean) => void;
  token: string;
  profile: DriverProfile | null;
  onProfileChange: () => void;
  lifetimeEarnings: number;
  tier: { tier: string; deliveries_90d: number; next_tier: string | null; deliveries_for_next: number } | null;
  prefs: DriverPrefs;
  setPrefs: (p: DriverPrefs) => void;
  onLogout: () => void;
}


interface FormProps {
  ui: { muted: string; input: string; card: string; darkMode: boolean };
  token: string;
  profile: DriverProfile | null;
  onProfileChange: () => void;
  Back: (p: { title: string }) => JSX.Element;
}

// ---------- Profile ----------
function ProfileForm({ ui, token, profile, onProfileChange, Back }: FormProps) {
  const { muted, input, darkMode } = ui;
    const [first, setFirst] = useState(profile?.first_name || '');
    const [last, setLast] = useState(profile?.last_name || '');
    const [phone, setPhone] = useState(profile?.phone || '');
    const [msg, setMsg] = useState('');
    const [busy, setBusy] = useState(false);
    const save = async () => {
      setBusy(true); setMsg('');
      const r = await fetch(`${API}/api/drivers/me/profile`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ first_name: first, last_name: last, phone }) }).catch(() => null);
      const d = r ? await r.json().catch(() => ({})) : {};
      setBusy(false);
      if (r?.ok) { setMsg('Saved.'); onProfileChange(); } else setMsg(d.error || 'No connection. Try again.');
    };
    return (
      <div>
        <Back title="Profile" />
        <div className="space-y-4">
          <label className="block"><span className={`text-sm ${muted}`}>First name</span><input className={input} value={first} onChange={(e) => setFirst(e.target.value)} maxLength={100} autoComplete="given-name" /></label>
          <label className="block"><span className={`text-sm ${muted}`}>Last name</span><input className={input} value={last} onChange={(e) => setLast(e.target.value)} maxLength={100} autoComplete="family-name" /></label>
          <label className="block"><span className={`text-sm ${muted}`}>Phone (customers and restaurants may call you about an order)</span><input className={input} value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={20} inputMode="tel" autoComplete="tel" /></label>
          <div className={`text-sm ${muted}`}>Email: <span className={darkMode ? 'text-white' : 'text-gray-900'}>{profile?.email}</span>. To change it, write to {SUPPORT_EMAIL}.</div>
          <button type="button" disabled={busy} onClick={save} className="w-full py-4 rounded-2xl bg-teal-600 text-white font-bold disabled:opacity-60">{busy ? 'Saving…' : 'Save'}</button>
          {msg && <p className={msg === 'Saved.' ? 'text-teal-400 font-semibold' : 'text-red-400 font-semibold'}>{msg}</p>}
        </div>
      </div>
    );
}

// ---------- Vehicle ----------
function VehicleForm({ ui, token, profile, onProfileChange, Back }: FormProps) {
  const { muted, input, card } = ui;
    const v = profile?.vehicle;
    const [type, setType] = useState(v?.vehicle_type || 'car');
    const [model, setModel] = useState(v?.make_model || '');
    const [colour, setColour] = useState(v?.colour || '');
    const [plate, setPlate] = useState(v?.plate || '');
    const [msg, setMsg] = useState('');
    const [busy, setBusy] = useState(false);
    const needsPlate = type === 'car' || type === 'motorcycle';
    const save = async () => {
      setBusy(true); setMsg('');
      const r = await fetch(`${API}/api/drivers/me/vehicle`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ vehicle_type: type, make_model: model, colour, plate }) }).catch(() => null);
      const d = r ? await r.json().catch(() => ({})) : {};
      setBusy(false);
      if (r?.ok) { setMsg('Saved.'); onProfileChange(); } else setMsg(d.error || 'No connection. Try again.');
    };
    return (
      <div>
        <Back title="Vehicle" />
        <p className={`text-sm ${muted} mb-4`}>Restaurants and customers see your vehicle type and colour so they can find you.</p>
        <div className="grid grid-cols-2 gap-2 mb-4">
          {VEHICLES.map(([k, label]) => (
            <button key={k} type="button" onClick={() => setType(k)}
              className={`min-h-12 rounded-xl border font-semibold ${type === k ? 'bg-teal-600 border-teal-600 text-white' : card}`}>{label}</button>
          ))}
        </div>
        <div className="space-y-4">
          {type !== 'walk' && <label className="block"><span className={`text-sm ${muted}`}>Make and model (e.g. Toyota Corolla)</span><input className={input} value={model} onChange={(e) => setModel(e.target.value)} maxLength={80} /></label>}
          {type !== 'walk' && <label className="block"><span className={`text-sm ${muted}`}>Colour</span><input className={input} value={colour} onChange={(e) => setColour(e.target.value)} maxLength={40} /></label>}
          {needsPlate && <label className="block"><span className={`text-sm ${muted}`}>Licence plate</span><input className={input} value={plate} onChange={(e) => setPlate(e.target.value.toUpperCase())} maxLength={20} autoCapitalize="characters" /></label>}
          <p className={`text-xs ${muted}`}>You are responsible for valid licence and insurance for the vehicle you deliver with.</p>
          <button type="button" disabled={busy} onClick={save} className="w-full py-4 rounded-2xl bg-teal-600 text-white font-bold disabled:opacity-60">{busy ? 'Saving…' : 'Save vehicle'}</button>
          {msg && <p className={msg === 'Saved.' ? 'text-teal-400 font-semibold' : 'text-red-400 font-semibold'}>{msg}</p>}
        </div>
      </div>
    );
  }

export function DriverAccount({ darkMode, setDarkMode, token, profile, onProfileChange, lifetimeEarnings, tier, prefs, setPrefs, onLogout }: Props) {
  const [view, setView] = useState<View>('menu');
  const muted = darkMode ? 'text-gray-400' : 'text-gray-500';
  const card = darkMode ? 'bg-gray-900 border-gray-800' : 'bg-white border-gray-200';
  const line = darkMode ? 'border-gray-800' : 'border-gray-100';
  const input = `w-full rounded-xl border px-4 py-3 text-base ${darkMode ? 'bg-gray-800 border-gray-700 text-white' : 'bg-white border-gray-300 text-gray-900'}`;

  const Toggle = ({ value, onChange, label }: { value: boolean; onChange: () => void; label: string }) => (
    <button type="button" role="switch" aria-checked={value} aria-label={label} onClick={onChange}
      className={`w-12 h-7 rounded-full transition-colors flex-shrink-0 relative ${value ? 'bg-teal-600' : darkMode ? 'bg-gray-700' : 'bg-gray-300'}`}>
      <div className={`absolute top-1 w-5 h-5 rounded-full bg-white shadow transition-transform ${value ? 'translate-x-6' : 'translate-x-1'}`} />
    </button>
  );

  const Back = ({ title }: { title: string }) => (
    <div className="flex items-center gap-2 mb-5">
      <button type="button" onClick={() => setView('menu')} className={`p-2 -ml-2 rounded-full ${darkMode ? 'hover:bg-gray-800' : 'hover:bg-gray-100'}`} aria-label="Back to Account">
        <ChevronLeft className="w-6 h-6" />
      </button>
      <h1 className="text-2xl font-bold">{title}</h1>
    </div>
  );

  // ---------- Account data ----------
  const Data = () => {
    const s = profile?.stats;
    const rows: [string, string][] = [
      ['Deliveries (lifetime)', String(s?.delivered_total ?? 0)],
      ['Deliveries (last 30 days)', String(s?.delivered_30d ?? 0)],
      ['Completion rate (30 days)', s?.completion_rate_30d == null ? 'No deliveries yet' : `${s.completion_rate_30d}%`],
      ['Customer rating', s?.customer_rating == null ? 'Not rated yet' : `${s.customer_rating} ★`],
      ['Lifetime earnings', `$${Number(lifetimeEarnings || 0).toFixed(2)}`],
      ['Driver level', tier ? tier.tier.charAt(0).toUpperCase() + tier.tier.slice(1) : 'Green'],
      ['Member since', profile?.member_since ? new Date(profile.member_since).toLocaleDateString('en-CA', { year: 'numeric', month: 'long', day: 'numeric' }) : '—'],
    ];
    return (
      <div>
        <Back title="Account data" />
        <div className={`${card} border rounded-2xl`}>
          {rows.map(([l, v], i) => (
            <div key={l} className={`flex justify-between items-center px-5 py-3 ${i ? `border-t ${line}` : ''}`}>
              <span className={`text-sm ${muted}`}>{l}</span><span className="font-bold text-sm text-right">{v}</span>
            </div>
          ))}
        </div>
        <p className={`text-xs ${muted} mt-4`}>Want a copy of all the data Boufet holds about you, or to close your account? Write to {SUPPORT_EMAIL} and we'll reply within 30 days, as Canadian privacy law requires.</p>
      </div>
    );
  };

  // ---------- Safe driving ----------
  const Safety = () => (
    <div>
      <Back title="Safe driving" />
      <div className="rounded-2xl border border-red-500/50 bg-red-500/10 p-4 mb-4 flex gap-3">
        <AlertTriangle className="w-6 h-6 text-red-400 flex-shrink-0" />
        <div><p className="font-bold">In an emergency, call 911 first.</p><p className={`text-sm ${muted}`}>Then tell Boufet so we can help with the order.</p></div>
      </div>
      <ul className={`${card} border rounded-2xl divide-y ${darkMode ? 'divide-gray-800' : 'divide-gray-100'}`}>
        {[
          ['Phone in a mount, hands off', 'In BC, holding or using a phone while driving is illegal. Accept offers only when stopped.'],
          ['Never rush for an order', 'No order is worth a ticket or a crash. Late is fine; we tell the customer.'],
          ['Bikes and scooters', 'Wear a helmet (required in BC), use lights after dark, and follow bike lanes.'],
          ['Parking', 'Park legally. Hazard lights do not make a no-stopping zone legal.'],
          ['Unsafe drop-off?', 'If a location feels unsafe, leave, keep yourself safe, and contact support. You will not be penalised.'],
          ['Food safety', 'Keep orders in an insulated bag, closed and upright. Never open a sealed bag.'],
        ].map(([t, d]) => (
          <li key={t} className="px-5 py-4"><p className="font-bold">{t}</p><p className={`text-sm ${muted}`}>{d}</p></li>
        ))}
      </ul>
      <a href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Safety incident report')}`} className="mt-4 w-full py-4 rounded-2xl bg-gray-700 text-white font-bold flex items-center justify-center gap-2"><Shield className="w-5 h-5" />Report a safety incident</a>
    </div>
  );

  // ---------- App settings ----------
  const SettingsView = () => (
    <div>
      <Back title="App settings" />
      {[
        { label: 'Dark mode', desc: 'Easier on the eyes at night.', value: darkMode, onChange: () => setDarkMode(!darkMode) },
        { label: 'Sound for new offers', desc: 'Play a chime when an offer arrives.', value: prefs.sound, onChange: () => setPrefs({ ...prefs, sound: !prefs.sound }) },
        { label: 'Vape & tobacco delivery', desc: 'Hand over only to 19+ customers after checking government ID. Needed for Smoke2Snack orders.', value: prefs.vapeDelivery, onChange: () => setPrefs({ ...prefs, vapeDelivery: !prefs.vapeDelivery }) },
        { label: 'Cash on delivery', desc: 'Get offers where the customer pays cash. You keep all tips.', value: prefs.cashOnDelivery, onChange: () => setPrefs({ ...prefs, cashOnDelivery: !prefs.cashOnDelivery }) },
      ].map((o) => (
        <div key={o.label} className={`${card} border rounded-2xl p-5 mb-3 flex items-start justify-between gap-4`}>
          <div><p className="font-bold">{o.label}</p><p className={`text-sm ${muted}`}>{o.desc}</p></div>
          <Toggle value={o.value} onChange={o.onChange} label={o.label} />
        </div>
      ))}
      <p className={`text-xs ${muted}`}>These settings are saved on this phone.</p>
    </div>
  );

  // ---------- Help ----------
  const Help = () => (
    <div>
      <Back title="Help" />
      <div className="space-y-3">
        <a href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Driver help')}`} className={`${card} border rounded-2xl p-5 flex items-center gap-4`}>
          <Mail className="w-6 h-6 text-teal-400" /><div><p className="font-bold">Email support</p><p className={`text-sm ${muted}`}>{SUPPORT_EMAIL}</p></div>
        </a>
        {[
          ['I can\'t go online', 'Check that location is allowed for this site and your account shows Active. Then log out and back in.'],
          ['The restaurant isn\'t ready', 'Wait-time pay starts after 5 minutes. Tap Arrived at Restaurant so it counts.'],
          ['I can\'t reach the customer', 'Call twice, wait 5 minutes at the door, then contact support before leaving.'],
          ['My pay looks wrong', 'Open Earnings and tap a total to see each order. Tips always go 100% to you. Still wrong? Email support with the order number.'],
        ].map(([q, a]) => (
          <details key={q} className={`${card} border rounded-2xl p-5`}>
            <summary className="font-bold cursor-pointer">{q}</summary>
            <p className={`text-sm ${muted} mt-2`}>{a}</p>
          </details>
        ))}
        <a href="tel:911" className="w-full py-4 rounded-2xl bg-red-600 text-white font-bold flex items-center justify-center gap-2"><Phone className="w-5 h-5" />Emergency: call 911</a>
      </div>
    </div>
  );

  useEffect(() => { window.scrollTo?.(0, 0); }, [view]);

  const ui = { muted, input, card, darkMode };
  if (view === 'profile') return <ProfileForm ui={ui} token={token} profile={profile} onProfileChange={onProfileChange} Back={Back} />;
  if (view === 'vehicle') return <VehicleForm ui={ui} token={token} profile={profile} onProfileChange={onProfileChange} Back={Back} />;
  if (view === 'data') return Data();
  if (view === 'safety') return Safety();
  if (view === 'settings') return SettingsView();
  if (view === 'help') return Help();

  const name = [profile?.first_name, profile?.last_name].filter(Boolean).join(' ');
  const rows: [View, string, any, string][] = [
    ['profile', 'Profile', User, name || 'Add your name and phone'],
    ['vehicle', 'Vehicle', Truck, profile?.vehicle ? VEHICLES.find(([k]) => k === profile.vehicle!.vehicle_type)?.[1] || 'Vehicle' : 'Add your vehicle'],
    ['data', 'Account data', BarChart2, `${profile?.stats.delivered_total ?? 0} deliveries`],
    ['safety', 'Safe driving', Shield, 'Rules of the road and emergencies'],
    ['settings', 'App settings', Settings, 'Dark mode, sound, offer types'],
    ['help', 'Help', HelpCircle, 'Answers and support'],
  ];
  return (
    <div>
      <h1 className="text-2xl font-bold mb-6">Account</h1>
      {rows.map(([v, label, Icon, sub]) => (
        <button key={v} type="button" onClick={() => setView(v)} className={`w-full flex items-center justify-between px-4 py-4 border-b text-left ${line} ${darkMode ? 'hover:bg-gray-900' : 'hover:bg-gray-50'}`}>
          <span className="flex items-center gap-4"><Icon className={`w-5 h-5 ${muted}`} /><span><span className="font-medium block">{label}</span><span className={`text-xs ${muted}`}>{sub}</span></span></span>
          <ChevronRight className={`w-4 h-4 ${muted}`} />
        </button>
      ))}
      <Link to="/driver/shopping" className={`w-full flex items-center justify-between px-4 py-4 border-b ${line}`}>
        <span className="flex items-center gap-4"><ShoppingBasket className={`w-5 h-5 ${muted}`} /><span><span className="font-medium block">Shop + Deliver</span><span className={`text-xs ${muted}`}>Grocery shopping jobs (test)</span></span></span>
        <ChevronRight className={`w-4 h-4 ${muted}`} />
      </Link>
      <button type="button" onClick={onLogout} className="flex items-center gap-4 px-4 py-4 text-red-400"><LogOut className="w-5 h-5" /><span className="font-medium">Log out</span></button>
    </div>
  );
}
