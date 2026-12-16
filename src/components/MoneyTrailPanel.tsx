import { useEffect, useState } from 'react';

const API = 'https://api.boufet.com';
type Line = { name?: string; rep?: string; restaurant?: string; amount?: number; total?: number; monthly?: string; needs_amount?: boolean; bonus?: number; commission?: number };
type Step = { step: string; amount: number; note?: string; subtotal?: boolean; breakdown?: Record<string, number>; lines?: Line[] };
type Trail = { period: string; orders: number; trail: Step[]; warnings: string[]; per_order: { order_id: string; when: string; restaurant_name: string; status: string; customer_paid: number; tax: number; tip_to_driver: number; restaurant_payout: number; driver_pay: number; card_fee: number; card_fee_estimated: boolean; boufet_gross: number }[] };
type Cost = { name: string; category: string; monthly_amount: string; currency: 'CAD' | 'USD'; active: boolean; notes?: string };

const money = (v: number) => `${v < 0 ? '−' : ''}$${Math.abs(v).toFixed(2)}`;
const isAdmin = () => { try { const t = localStorage.getItem('boufet_token') || ''; return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).role === 'admin'; } catch { return false; } };

// "Where did the money go?" for the CTO and CGO pages. Admins can edit the monthly running costs (every change is logged).
export function MoneyTrailPanel({ accent = 'teal' }: { accent?: 'teal' | 'orange' }) {
  const [period, setPeriod] = useState('month');
  const [data, setData] = useState<Trail | null>(null);
  const [costs, setCosts] = useState<Cost[]>([]);
  const [fx, setFx] = useState(1.38);
  const [err, setErr] = useState('');
  const [showOrders, setShowOrders] = useState(false);
  const [editing, setEditing] = useState(false);
  const admin = isAdmin();
  const h = () => ({ Authorization: `Bearer ${localStorage.getItem('boufet_token') || ''}`, 'Content-Type': 'application/json' });
  const load = async () => {
    setErr('');
    try {
      const [t, c] = await Promise.all([fetch(`${API}/api/admin/money-trail?period=${period}`, { headers: h() }), fetch(`${API}/api/admin/operating-costs`, { headers: h() })]);
      if (!t.ok) throw new Error((await t.json().catch(() => ({}))).error || 'Could not load the money trail.');
      setData(await t.json());
      if (c.ok) { const j = await c.json(); setCosts(j.costs); setFx(j.fx_usd_cad); }
    } catch (e) { setErr((e as Error).message); }
  };
  useEffect(() => { load(); }, [period]); // eslint-disable-line react-hooks/exhaustive-deps
  const saveCost = async (c: Cost) => {
    const r = await fetch(`${API}/api/admin/operating-costs`, { method: 'POST', headers: h(), body: JSON.stringify({ ...c, monthly_amount: Number(c.monthly_amount), fx_usd_cad: fx }) });
    if (!r.ok) { setErr((await r.json().catch(() => ({}))).error || 'Could not save.'); return; }
    load();
  };
  const accentText = accent === 'orange' ? 'text-orange-400' : 'text-teal-400';
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {[['today', 'Today'], ['week', '7 days'], ['month', 'This month'], ['last_month', 'Last month']].map(([k, l]) => (
          <button key={k} onClick={() => setPeriod(k)} className={`px-3 py-1.5 rounded-lg text-sm ${period === k ? 'bg-gray-700 text-white' : 'bg-gray-900 text-gray-400 border border-gray-800'}`}>{l}</button>
        ))}
      </div>
      {err && <p className="text-sm text-red-400">{err}</p>}
      {data && (
        <div className="bg-gray-900 border border-gray-800 rounded-xl p-4">
          <p className="text-sm text-gray-400 mb-3">{data.period} · {data.orders} orders · amounts in CAD</p>
          <div className="divide-y divide-gray-800">
            {data.trail.map((s) => (
              <div key={s.step} className={`py-2 ${s.subtotal ? 'font-bold' : ''}`}>
                <div className="flex justify-between gap-3"><span>{s.step}</span><span className={s.subtotal ? accentText : s.amount < 0 ? 'text-gray-300' : ''}>{money(s.amount)}</span></div>
                {s.breakdown && Object.keys(s.breakdown).length > 0 && <div className="text-xs text-gray-500 mt-0.5">{Object.entries(s.breakdown).map(([k, v]) => `${k} $${v.toFixed(2)}`).join(' · ')}</div>}
                {s.lines && s.lines.length > 0 && (
                  <div className="mt-1 space-y-0.5">{s.lines.map((l, i) => (
                    <div key={i} className="flex justify-between text-xs text-gray-400 pl-3">
                      <span>{l.name || `${l.rep} — ${l.restaurant}`}{l.monthly ? ` (${l.monthly})` : ''}{l.needs_amount ? ' — amount not entered' : ''}</span>
                      <span>{money(-(l.amount ?? l.total ?? 0))}</span>
                    </div>))}
                  </div>
                )}
                {s.note && <p className="text-xs text-gray-500 mt-0.5">{s.note}</p>}
              </div>
            ))}
          </div>
          {data.warnings.map((w) => <p key={w} className="text-xs text-amber-400 mt-2">{w}</p>)}
        </div>
      )}
      <div className="bg-gray-900 border border-gray-800 rounded-xl p-4">
        <div className="flex justify-between items-center"><p className="font-semibold text-sm">Monthly running costs</p>{admin && <button onClick={() => setEditing(!editing)} className="text-xs underline text-gray-400">{editing ? 'Done' : 'Edit'}</button>}</div>
        <div className="mt-2 space-y-2">
          {costs.map((c, i) => (
            <div key={c.name} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="flex-1 min-w-[10rem]">{c.name}</span>
              {editing ? (<>
                <input type="number" min="0" step="0.01" value={c.monthly_amount} onChange={(e) => setCosts(costs.map((x, j) => j === i ? { ...x, monthly_amount: e.target.value } : x))} className="w-24 px-2 py-1 bg-gray-800 border border-gray-700 rounded" />
                <select value={c.currency} onChange={(e) => setCosts(costs.map((x, j) => j === i ? { ...x, currency: e.target.value as 'CAD' | 'USD' } : x))} className="px-2 py-1 bg-gray-800 border border-gray-700 rounded"><option>CAD</option><option>USD</option></select>
                <button onClick={() => saveCost(c)} className="px-2 py-1 bg-gray-700 rounded text-xs">Save</button>
              </>) : <span className="text-gray-400">${Number(c.monthly_amount).toFixed(2)} {c.currency}/month{!c.active ? ' (off)' : ''}</span>}
            </div>
          ))}
          {editing && <AddCost onAdd={saveCost} />}
          {editing && <div className="text-xs text-gray-400">USD → CAD rate: <input type="number" step="0.01" value={fx} onChange={(e) => setFx(Number(e.target.value))} className="w-20 px-2 py-1 bg-gray-800 border border-gray-700 rounded ml-1" /> (saved with the next cost you save)</div>}
        </div>
      </div>
      {data && data.per_order.length > 0 && (
        <div className="bg-gray-900 border border-gray-800 rounded-xl p-4">
          <button onClick={() => setShowOrders(!showOrders)} className="text-sm font-semibold underline">{showOrders ? 'Hide' : 'Show'} the split for each order</button>
          {showOrders && (
            <div className="overflow-x-auto mt-3"><table className="w-full text-xs"><thead className="text-gray-500"><tr>{['When', 'Restaurant', 'Status', 'Paid', 'Tax', 'Tip', 'Restaurant', 'Driver', 'Card', 'Boufet'].map((x) => <th key={x} className="text-left pr-3 pb-1">{x}</th>)}</tr></thead>
              <tbody>{data.per_order.map((o) => (
                <tr key={o.order_id} className="border-t border-gray-800">
                  <td className="pr-3 py-1">{new Date(o.when).toLocaleString()}</td><td className="pr-3">{o.restaurant_name}</td><td className="pr-3">{o.status}</td>
                  <td className="pr-3">${o.customer_paid.toFixed(2)}</td><td className="pr-3">${o.tax.toFixed(2)}</td><td className="pr-3">${o.tip_to_driver.toFixed(2)}</td>
                  <td className="pr-3">${o.restaurant_payout.toFixed(2)}</td><td className="pr-3">${o.driver_pay.toFixed(2)}</td><td className="pr-3">${o.card_fee.toFixed(2)}{o.card_fee_estimated ? '*' : ''}</td>
                  <td className={`pr-3 ${accentText}`}>${o.boufet_gross.toFixed(2)}</td>
                </tr>))}</tbody></table>
              <p className="text-xs text-gray-500 mt-1">* estimated card fee</p></div>
          )}
        </div>
      )}
    </div>
  );
}

function AddCost({ onAdd }: { onAdd: (c: Cost) => void }) {
  const [name, setName] = useState(''); const [amt, setAmt] = useState(''); const [cur, setCur] = useState<'CAD' | 'USD'>('CAD');
  return (
    <div className="flex flex-wrap gap-2 items-center pt-2 border-t border-gray-800">
      <input placeholder="New cost (e.g. Twilio)" value={name} onChange={(e) => setName(e.target.value)} className="flex-1 min-w-[10rem] px-2 py-1 bg-gray-800 border border-gray-700 rounded text-sm" />
      <input type="number" min="0" step="0.01" placeholder="per month" value={amt} onChange={(e) => setAmt(e.target.value)} className="w-24 px-2 py-1 bg-gray-800 border border-gray-700 rounded text-sm" />
      <select value={cur} onChange={(e) => setCur(e.target.value as 'CAD' | 'USD')} className="px-2 py-1 bg-gray-800 border border-gray-700 rounded text-sm"><option>CAD</option><option>USD</option></select>
      <button onClick={() => { if (name.trim()) { onAdd({ name: name.trim(), category: 'software', monthly_amount: amt || '0', currency: cur, active: true }); setName(''); setAmt(''); } }} className="px-2 py-1 bg-gray-700 rounded text-xs">Add</button>
    </div>
  );
}
