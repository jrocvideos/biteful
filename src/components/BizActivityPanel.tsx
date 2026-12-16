import { useEffect, useState } from 'react';

const API = 'https://api.boufet.com';

type Activity = { id: number; prospect_name: string; action: string; changes: Record<string, { from: unknown; to: unknown }> | null; actor_name: string; actor_email: string; created_at: string };
type Overview = { total: number; by_status: Record<string, number>; by_person: { name: string; email: string; changes_7d: number; signed: number; last_active: string | null }[]; follow_ups_overdue: number };

const STATUS_LABEL: Record<string, string> = { contacted: 'Contacted', meeting_booked: 'Meeting booked', signed: 'Signed', declined: 'Declined' };
const FIELD_LABEL: Record<string, string> = { name: 'Name', owner_name: 'Owner', phone: 'Phone', email: 'Email', address: 'Address', cuisine: 'Cuisine', status: 'Status', follow_up_date: 'Follow-up', notes: 'Notes', est_monthly_orders: 'Est. orders/mo' };
const show = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : String(v).length > 60 ? `${String(v).slice(0, 60)}…` : String(v));

// Read-only view of the Business Hub (/biz) for the CTO and CGO pages: every change, by whom and when.
// The data lives on Boufet's server; nobody on the Biz page can edit or delete this history.
export function BizActivityPanel({ accent = 'teal' }: { accent?: 'teal' | 'orange' }) {
  const [rows, setRows] = useState<Activity[]>([]);
  const [ov, setOv] = useState<Overview | null>(null);
  const [com, setCom] = useState<{ rows: { restaurant: string; rep: string; status: string; total_earned: number; flat_bonus_earned: number; commission_earned: number }[]; by_rep: { rep: string; signed: number; earning: number; total_earned: number }[] } | null>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(true);
  const load = async () => {
    setErr('');
    try {
      const token = localStorage.getItem('boufet_token') || '';
      const h = { Authorization: `Bearer ${token}` };
      const [a, o] = await Promise.all([fetch(`${API}/api/biz/activity?limit=100`, { headers: h }), fetch(`${API}/api/biz/overview`, { headers: h })]);
      if (!a.ok || !o.ok) throw new Error((await a.json().catch(() => ({}))).error || 'Could not load the Business Hub activity.');
      setRows(await a.json()); setOv(await o.json());
      const c = await fetch(`${API}/api/biz/commissions`, { headers: h }); if (c.ok) setCom(await c.json());
    } catch (e) { setErr((e as Error).message); } finally { setLoading(false); }
  };
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, []);
  const chip = accent === 'orange' ? 'text-orange-400' : 'text-teal-400';
  if (loading) return <p className="text-sm text-gray-400">Loading Business Hub activity…</p>;
  if (err) return <div className="text-sm text-red-400">{err} <button onClick={load} className="underline ml-2">Retry</button></div>;
  return (
    <div className="space-y-4">
      {ov && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <div className="bg-gray-900 border border-gray-800 rounded-xl p-3"><p className="text-xs text-gray-400">Restaurants in pipeline</p><p className="text-xl font-bold">{ov.total}</p></div>
          {['contacted', 'meeting_booked', 'signed', 'declined'].map((s) => (
            <div key={s} className="bg-gray-900 border border-gray-800 rounded-xl p-3"><p className="text-xs text-gray-400">{STATUS_LABEL[s]}</p><p className={`text-xl font-bold ${s === 'signed' ? chip : ''}`}>{ov.by_status[s] || 0}</p></div>
          ))}
        </div>
      )}
      {ov && ov.follow_ups_overdue > 0 && <p className="text-sm text-amber-400">{ov.follow_ups_overdue} follow-up{ov.follow_ups_overdue === 1 ? ' is' : 's are'} overdue.</p>}
      {ov && ov.by_person.length > 0 && (
        <div className="bg-gray-900 border border-gray-800 rounded-xl p-4">
          <p className="font-semibold mb-2 text-sm">Team (last 7 days)</p>
          {ov.by_person.map((p) => (
            <div key={p.email} className="flex flex-wrap justify-between text-sm py-1 border-t border-gray-800 first:border-0">
              <span>{p.name} <span className="text-gray-500">{p.email}</span></span>
              <span className="text-gray-400">{p.changes_7d} changes · {p.signed} signed · last active {p.last_active ? new Date(p.last_active).toLocaleString() : 'never'}</span>
            </div>
          ))}
        </div>
      )}
      {com && com.rows.length > 0 && (
        <div className="bg-gray-900 border border-gray-800 rounded-xl p-4">
          <p className="font-semibold text-sm mb-2">Signing credit and commission owed</p>
          {com.by_rep.map((r) => <div key={r.rep} className="flex justify-between text-sm py-1"><span>{r.rep}</span><span className="text-gray-400">{r.signed} signed · {r.earning} taking orders · <b className={chip}>${r.total_earned.toFixed(2)}</b></span></div>)}
          <div className="mt-2 divide-y divide-gray-800">
            {com.rows.map((r) => <div key={r.restaurant + r.rep} className="flex flex-wrap justify-between text-xs py-1.5 text-gray-400"><span>{r.restaurant} — <span className="text-gray-200">{r.rep}</span></span><span>{r.status} · bonus ${r.flat_bonus_earned.toFixed(2)} · commission ${r.commission_earned.toFixed(2)}</span></div>)}
          </div>
        </div>
      )}
      <div className="bg-gray-900 border border-gray-800 rounded-xl p-4">
        <div className="flex justify-between items-center mb-2"><p className="font-semibold text-sm">Every change on the Business Hub</p><button onClick={load} className="text-xs text-gray-400 hover:text-white underline">Refresh</button></div>
        {rows.length === 0 && <p className="text-sm text-gray-500">No activity yet.</p>}
        <div className="divide-y divide-gray-800">
          {rows.map((r) => (
            <div key={r.id} className="py-2 text-sm">
              <div className="flex flex-wrap justify-between gap-2">
                <span><b>{r.actor_name || r.actor_email}</b> {({ created: 'added', archived: 'removed', reassigned: 'reassigned', linked: 'linked to the live restaurant' } as Record<string, string>)[r.action] || 'updated'} <b>{r.prospect_name}</b></span>
                <span className="text-gray-500 text-xs">{new Date(r.created_at).toLocaleString()}</span>
              </div>
              {r.changes && Object.keys(r.changes).length > 0 && (
                <ul className="mt-1 text-xs text-gray-400 space-y-0.5">
                  {Object.entries(r.changes).map(([k, v]) => (
                    <li key={k}>{FIELD_LABEL[k] || k}: <span className="line-through text-gray-600">{show(k === 'status' ? STATUS_LABEL[String(v.from)] ?? v.from : v.from)}</span> → <span className="text-gray-200">{show(k === 'status' ? STATUS_LABEL[String(v.to)] ?? v.to : v.to)}</span></li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
