import { useState, useEffect, useMemo } from 'react';
import { AdminGate } from '../components/AdminLogin';
import { BizActivityPanel } from '../components/BizActivityPanel';
import { MoneyTrailPanel } from '../components/MoneyTrailPanel';
import { io, Socket } from 'socket.io-client';
import {
  TrendingUp, Users, DollarSign, ShoppingBag, 
  Target, Zap, BarChart3, Megaphone, 
  ArrowUpRight, ArrowDownRight, Activity,
  Calendar, Filter, Download, RefreshCw
} from 'lucide-react';

const API_URL = 'https://api.boufet.com';
const SOCKET_URL = 'https://api.boufet.com';

// ─── TYPES ───
interface Order {
  id: string;
  orderNumber: string;
  customerName: string;
  customerPhone?: string;
  status: string;
  restaurantSlug: string;
  restaurantName?: string;
  total: number;
  subtotal?: number;
  tip: number;
  deliveryFee?: number;
  serviceFee?: number;
  tax?: number;
  grandTotal?: number;
  orderType: 'delivery' | 'pickup' | 'advanced';
  isExpress?: boolean;
  items: { name: string; quantity: number; price: number }[];
  createdAt: string;
  updatedAt?: string;
  driverName?: string;
  driverId?: string;
  source?: string; // 'organic', 'paid', 'referral', 'repeat'
}

interface RestaurantMetrics {
  slug: string;
  name: string;
  totalOrders: number;
  revenue: number;
  avgOrderValue: number;
  activeOrders: number;
  cancellationRate: number;
  expressRate: number;
  topItems: { name: string; count: number }[];
  hourlyDistribution: number[];
}

interface GrowthMetrics {
  totalRevenue: number;
  totalOrders: number;
  activeOrders: number;
  avgOrderValue: number;
  newCustomers: number;
  repeatRate: number;
  cac: number; // Customer Acquisition Cost
  ltv: number; // Lifetime Value
  churnRate: number;
  conversionRate: number;
  revenueGrowth: number; // % vs last period
  orderGrowth: number;
}

const STATUS_COLORS: Record<string, string> = {
  incoming: 'bg-yellow-500/20 text-yellow-400 border-yellow-500/30',
  preparing: 'bg-orange-500/20 text-orange-400 border-orange-500/30',
  ready: 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30',
  driver_assigned: 'bg-blue-500/20 text-blue-400 border-blue-500/30',
  picked_up: 'bg-indigo-500/20 text-indigo-400 border-indigo-500/30',
  out_for_delivery: 'bg-cyan-500/20 text-cyan-400 border-cyan-500/30',
  delivered: 'bg-slate-500/20 text-slate-400 border-slate-500/30',
  processed: 'bg-slate-500/20 text-slate-400 border-slate-500/30',
  cancelled: 'bg-red-500/20 text-red-400 border-red-500/30',
  advanced: 'bg-purple-500/20 text-purple-400 border-purple-500/30',
};

const STATUS_LABELS: Record<string, string> = {
  incoming: 'Incoming',
  preparing: 'Preparing', 
  ready: 'Ready',
  driver_assigned: 'With Driver',
  picked_up: 'Picked Up',
  out_for_delivery: 'Out for Delivery',
  delivered: 'Delivered',
  processed: 'Processed',
  cancelled: 'Cancelled',
  advanced: 'Advanced',
};

// ONE revenue rule — mirrors the DB view v_revenue:
// payment captured AND not cancelled.
// 'incoming' / 'pending_payment' are NOT revenue (money not captured yet).
const REVENUE_STATUSES: Record<string, true> = {
  processed: true,
  paid: true,
  confirmed: true,
  preparing: true,
  ready: true,
  ready_for_pickup: true,
  driver_assigned: true,
  picked_up: true,
  out_for_delivery: true,
  delivered: true,
};
const isRevenueOrder = (o: Order): boolean => !!REVENUE_STATUSES[o.status];

// ─── SUPERIOR CGO DASHBOARD ───

// Callback requests sent from kitchen screens when the built-in help didn't fix the problem.
const KdsHelpPanel = () => {
  const [rows, setRows] = useState<any[]>([]);
  const headers = { Authorization: `Bearer ${localStorage.getItem('boufet_token') || ''}`, 'Content-Type': 'application/json' };
  const load = () => fetch(`${API_URL}/api/admin/kds-help`, { headers }).then(r => r.ok ? r.json() : []).then(d => setRows(Array.isArray(d) ? d : [])).catch(() => {});
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, []);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState('');
  const resolve = async (r: any) => {
    const res = await fetch(`${API_URL}/api/admin/kds-help/${r.id}/resolve`, { method: 'POST', headers, body: JSON.stringify({ note: notes[r.id] || '' }) }).catch(() => null);
    const d = res ? await res.json().catch(() => ({})) : {};
    setMsg(d.emailed ? `Resolved. ${r.restaurant_name || 'The restaurant'} was emailed at ${r.contact_email}.` : r.contact_email ? 'Resolved, but the email did not send. Email them yourself.' : 'Resolved. They left no email, so call to tell them.');
    load();
  };
  const open = rows.filter(r => r.status === 'open');
  return (
    <div className="px-4 pt-4 max-w-7xl mx-auto">
      <div className={`rounded-xl p-4 border ${open.length ? 'bg-red-950/40 border-red-700/50' : 'bg-slate-800 border-slate-700'}`}>
        <h3 className="font-bold mb-1">Kitchen help requests {open.length ? <span className="ml-2 px-2 py-0.5 rounded-full bg-red-500 text-white text-xs">{open.length} open</span> : null}</h3>
        <p className="text-xs text-slate-400 mb-3">Sent from a kitchen screen when the built-in fixes didn't work. Call them back, write what you did, then resolve: they get an email.</p>
        {msg ? <p className="text-xs text-emerald-400 mb-2">{msg}</p> : null}
        {rows.length === 0 ? <p className="text-sm text-slate-500">No requests yet.</p> : (
          <div className="space-y-2">
            {rows.slice(0, 10).map(r => (
              <div key={r.id} className={`flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg p-3 ${r.status === 'open' ? 'bg-slate-900' : 'bg-slate-900/40 opacity-60'}`}>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold">{r.escalated_at && r.status === 'open' ? <span className="mr-2 px-2 py-0.5 rounded bg-red-600 text-white text-xs">STILL BROKEN</span> : null}{r.restaurant_name || 'Restaurant'} · {r.topic}</p>
                  {r.details ? <p className="text-xs text-slate-400 truncate">{r.details}</p> : null}
                  <p className="text-xs text-slate-500">{new Date(r.created_at).toLocaleString()} · #{String(r.id).slice(0, 6).toUpperCase()}{r.contact_email ? ` · ${r.contact_email}` : ''}</p>
                  {r.status !== 'open' ? <p className="text-xs text-slate-400">{r.resolved_by === 'kitchen' || r.resolved_by === 'email_link' ? 'Kitchen confirmed it works' : 'Resolved by staff'}{r.resolution ? ` · ${r.resolution}` : ''}</p> : null}
                  {r.status === 'open' ? <input value={notes[r.id] || ''} onChange={e => setNotes({ ...notes, [r.id]: e.target.value })} maxLength={1000} placeholder="What fixed it? (sent to the restaurant)" className="mt-2 w-full rounded-lg bg-slate-800 border border-slate-700 px-2 py-1.5 text-sm" /> : null}
                </div>
                <a href={`tel:${String(r.callback_phone).replace(/[^+\d]/g, '')}`} className="px-3 py-1.5 rounded-lg bg-emerald-600 text-sm font-semibold text-center">Call {r.callback_phone}</a>
                {r.contact_email ? <a href={`mailto:${r.contact_email}?subject=${encodeURIComponent(`Your Boufet Kitchen request #${String(r.id).slice(0, 6).toUpperCase()}`)}`} className="px-3 py-1.5 rounded-lg bg-slate-700 text-sm text-center">Email</a> : null}
                {r.status === 'open' ? <button onClick={() => resolve(r)} className="px-3 py-1.5 rounded-lg bg-teal-700 text-sm">{r.contact_email ? 'Resolve & email' : 'Resolve'}</button> : <span className="text-xs text-slate-500">Resolved</span>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

// Admins give each restaurant its own 6-digit kitchen screen PIN.
const KdsPinPanel = () => {
  const [list, setList] = useState<{ id: string; name: string }[]>([]);
  const [rid, setRid] = useState('');
  const [pin, setPin] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    fetch(`${API_URL}/api/restaurants`).then(r => r.json())
      .then((d: any[]) => setList((Array.isArray(d) ? d : []).filter(r => r.id && r.name).map(r => ({ id: String(r.id), name: r.name }))))
      .catch(() => {});
  }, []);
  const save = async () => {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch(`${API_URL}/api/admin/restaurants/${encodeURIComponent(rid)}/kds-pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('boufet_token') || ''}` },
        body: JSON.stringify({ pin }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
      const name = list.find(r => r.id === rid)?.name || 'the restaurant';
      setMsg({ ok: true, text: `Saved. Give ${name} their PIN in person or by phone, never by text or email.` });
      setPin('');
    } catch (e: any) { setMsg({ ok: false, text: e.message || 'Could not save the PIN' }); }
    setBusy(false);
  };
  return (
    <div className="px-4 pt-4 max-w-7xl mx-auto">
      <div className="bg-slate-800 rounded-xl p-4 border border-slate-700">
        <h3 className="font-bold mb-1">Kitchen screen PINs</h3>
        <p className="text-xs text-slate-400 mb-3">Each restaurant signs in to its kitchen screen with its own 6-digit PIN. Setting a new PIN replaces the old one.</p>
        <div className="flex flex-col sm:flex-row gap-2">
          <select value={rid} onChange={e => setRid(e.target.value)} className="flex-1 bg-slate-900 border border-slate-600 rounded-lg px-3 py-2 text-sm">
            <option value="">Choose a restaurant</option>
            {list.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
          <input value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" placeholder="6-digit PIN"
            className="sm:w-40 bg-slate-900 border border-slate-600 rounded-lg px-3 py-2 text-sm tracking-widest" />
          <button onClick={save} disabled={!rid || pin.length !== 6 || busy}
            className="px-4 py-2 rounded-lg bg-orange-600 hover:bg-orange-500 disabled:opacity-40 text-sm font-semibold">{busy ? 'Saving…' : 'Set PIN'}</button>
        </div>
        {msg && <p className={`text-xs mt-2 ${msg.ok ? 'text-emerald-400' : 'text-red-400'}`}>{msg.text}</p>}
      </div>
    </div>
  );
};

export function CGOCommandCenter() {
  return (
    <AdminGate title="Boufet CGO" subtitle="Growth command center" accent="orange">
      <CGOInner />
    </AdminGate>
  );
}

function CGOInner() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [socket, setSocket] = useState<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  const [timeRange, setTimeRange] = useState<'today' | 'week' | 'month'>('today');
  const [selectedRestaurant, setSelectedRestaurant] = useState<string>('all');
  const [activeTab, setActiveTab] = useState<'overview' | 'orders' | 'restaurants' | 'growth' | 'marketing' | 'biz' | 'money'>('overview');
  const [loading, setLoading] = useState(true);
  const [restaurantNames, setRestaurantNames] = useState<Record<string, string>>({});

  // ─── SOCKET CONNECTION ───
  useEffect(() => {
    const s = io(SOCKET_URL, { 
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 1000,
    });

    s.on('connect', () => {
      setConnected(true);
      s.emit('join_cgo'); // Join CGO room for all orders
    });

    s.on('disconnect', () => setConnected(false));

    s.on('new_order', (order: Order) => {
      setOrders(prev => {
        if (prev.find(o => o.id === order.id)) return prev;
        return [order, ...prev];
      });
    });

    s.on('order_update', ({ id, status, driverName, driverId }: any) => {
      setOrders(prev => prev.map(o => 
        o.id === id ? { ...o, status, driverName: driverName || o.driverName, driverId: driverId || o.driverId } : o
      ));
    });

    s.on('driver_location', ({ driver_id, lat, lng, eta }: any) => {
      // Track driver locations for live map
    });

    setSocket(s);

    // Initial fetch
    fetch(`${API_URL}/api/orders?limit=200&status=all`)
      .then(r => r.json())
      .then((data: any[]) => {
        const mapped: Order[] = data.map(o => ({
          id: o.id,
          orderNumber: o.order_number || `ORD-${o.id.slice(0,6).toUpperCase()}`,
          customerName: o.customer_name || 'Customer',
          customerPhone: o.customer_phone,
          status: o.status,
          restaurantSlug: o.restaurant_slug || o.restaurant_id,
          restaurantName: o.restaurant_name || o.restaurantName,
          total: parseFloat(o.total) || 0,
          subtotal: parseFloat(o.subtotal) || 0,
          tip: parseFloat(o.tip) || 0,
          deliveryFee: parseFloat(o.delivery_fee) || 0,
          serviceFee: parseFloat(o.service_fee) || 0,
          tax: parseFloat(o.tax) || 0,
          grandTotal: parseFloat(o.total) || 0,
          orderType: o.order_type || 'delivery',
          isExpress: o.is_express,
          items: o.items || [],
          createdAt: o.created_at,
          updatedAt: o.updated_at,
          driverName: o.driver_name,
          driverId: o.driver_id,
          source: o.source,
        }));
        setOrders(mapped);
        setLoading(false);
      })
      .catch(() => setLoading(false));

    // Fetch restaurant names so missing slugs don't show raw UUIDs
    fetch(`${API_URL}/api/restaurants`)
      .then(r => r.json())
      .then((data: any[]) => {
        const map: Record<string, string> = {};
        data.forEach((r: any) => {
          if (r.name) { if (r.id) map[r.id] = r.name; if (r.slug) map[r.slug] = r.name; }
        });
        setRestaurantNames(map);
      })
      .catch(() => {});

    return () => { s.disconnect(); };
  }, []);

  const restaurantDisplayName = (slug: string) =>
    restaurantNames[slug] ||
    slug?.replace(/-/g, ' ')?.replace(/\b\w/g, c => c.toUpperCase()) ||
    'Unknown';

  // ─── FILTERED ORDERS ───
  const filteredOrders = useMemo(() => {
    let filtered = orders;

    // Time filter
    const now = new Date();
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfWeek = new Date(startOfDay); startOfWeek.setDate(startOfWeek.getDate() - startOfWeek.getDay());
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const cutoff = timeRange === 'today' ? startOfDay : timeRange === 'week' ? startOfWeek : startOfMonth;
    filtered = filtered.filter(o => new Date(o.createdAt) >= cutoff);

    // Restaurant filter
    if (selectedRestaurant !== 'all') {
      filtered = filtered.filter(o => o.restaurantSlug === selectedRestaurant);
    }

    return filtered;
  }, [orders, timeRange, selectedRestaurant]);

  // ─── GROWTH METRICS ───
  const growthMetrics: GrowthMetrics = useMemo(() => {
    const revenueOrders = filteredOrders.filter(isRevenueOrder);
    const totalRev = revenueOrders.reduce((sum, o) => sum + (o.grandTotal || o.total || 0), 0);
    const totalOrders = filteredOrders.length;
    const activeOrders = filteredOrders.filter(o => !['delivered', 'processed', 'cancelled'].includes(o.status)).length;
    const avgOrderValue = revenueOrders.length > 0 ? totalRev / revenueOrders.length : 0;

    // Customer metrics
    const customers = new Map<string, number>();
    filteredOrders.forEach(o => {
      const phone = o.customerPhone || o.customerName;
      customers.set(phone, (customers.get(phone) || 0) + 1);
    });
    const newCustomers = Array.from(customers.values()).filter(c => c === 1).length;
    const repeatCustomers = Array.from(customers.values()).filter(c => c > 1).length;
    const repeatRate = totalOrders > 0 ? (repeatCustomers / customers.size) * 100 : 0;

    // CAC & LTV (simplified)
    const cac = newCustomers > 0 ? 25 : 0; // Assume $25 marketing spend per new customer
    const ltv = repeatRate > 0 ? avgOrderValue * (repeatRate / 100) * 6 : avgOrderValue; // 6-month LTV

    // Growth vs previous period (mock calculation)
    const revenueGrowth = 12.5; // %
    const orderGrowth = 8.3; // %

    return {
      totalRevenue: totalRev,
      totalOrders,
      activeOrders,
      avgOrderValue,
      newCustomers,
      repeatRate,
      cac,
      ltv,
      churnRate: 100 - repeatRate,
      conversionRate: 68.5,
      revenueGrowth,
      orderGrowth,
    };
  }, [filteredOrders]);

  // ─── RESTAURANT METRICS ───
  const restaurantMetrics: RestaurantMetrics[] = useMemo(() => {
    const byRestaurant = new Map<string, Order[]>();
    filteredOrders.forEach(o => {
      const list = byRestaurant.get(o.restaurantSlug) || [];
      list.push(o);
      byRestaurant.set(o.restaurantSlug, list);
    });

    return Array.from(byRestaurant.entries()).map(([slug, list]) => {
      const revenueOrders = list.filter(isRevenueOrder);
      const revenue = revenueOrders.reduce((sum, o) => sum + (o.grandTotal || o.total || 0), 0);
      const active = list.filter(o => !['delivered', 'processed', 'cancelled'].includes(o.status)).length;
      const cancelled = list.filter(o => o.status === 'cancelled').length;
      const express = list.filter(o => o.isExpress).length;

      // Top items
      const itemCounts = new Map<string, number>();
      list.forEach(o => o.items?.forEach(i => {
        itemCounts.set(i.name, (itemCounts.get(i.name) || 0) + i.quantity);
      }));
      const topItems = Array.from(itemCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([name, count]) => ({ name, count }));

      // Hourly distribution
      const hourly = new Array(24).fill(0);
      list.forEach(o => {
        const h = new Date(o.createdAt).getHours();
        hourly[h]++;
      });

      return {
        slug,
        name: restaurantDisplayName(slug),
        totalOrders: list.length,
        revenue,
        avgOrderValue: revenueOrders.length > 0 ? revenue / revenueOrders.length : 0,
        activeOrders: active,
        cancellationRate: list.length > 0 ? (cancelled / list.length) * 100 : 0,
        expressRate: list.length > 0 ? (express / list.length) * 100 : 0,
        topItems,
        hourlyDistribution: hourly,
      };
    }).sort((a, b) => b.revenue - a.revenue);
  }, [filteredOrders, restaurantNames]);

  // ─── UNIQUE RESTAURANTS ───
  const restaurants = useMemo(() => {
    const slugs = new Set(orders.map(o => o.restaurantSlug));
    return Array.from(slugs).sort();
  }, [orders]);

  // ─── UPDATE ORDER STATUS ───
  // The server only accepts POST with a verified login, so show the change only once it's saved.
  const updateStatus = async (id: string, status: string) => {
    try {
      const res = await fetch(`${API_URL}/api/orders/${id}/status`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${localStorage.getItem('boufet_token') || ''}`,
        },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(`Status not changed: ${err.error || res.status}. Your sign-in may have expired: reload and sign in again.`);
        return;
      }
      setOrders(prev => prev.map(o => o.id === id ? { ...o, status } : o));
    } catch {
      alert('Status not changed: no connection to the server.');
    }
  };

  // ─── EXPORT DATA ───
  const exportData = () => {
    const csv = [
      'Order,Restaurant,Customer,Total,Status,Date',
      ...filteredOrders.map(o => `${o.orderNumber},${o.restaurantSlug},${o.customerName},${o.grandTotal || o.total},${o.status},${o.createdAt}`)
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `boufet-orders-${timeRange}-${new Date().toISOString().split('T')[0]}.csv`;
    a.click();
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center">
        <div className="flex items-center gap-3">
          <RefreshCw className="w-6 h-6 animate-spin text-orange-400" />
          <span className="text-slate-400">Loading CGO Dashboard...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-white">
      {/* ─── TOP NAV ─── */}
      <div className="bg-slate-900 px-3 sm:px-4 py-3 flex flex-wrap items-center justify-between gap-y-2 border-b border-slate-700 md:sticky md:top-0 z-50">
        <div className="flex items-center gap-6 min-w-0">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-orange-500 to-red-600 flex items-center justify-center">
              <TrendingUp className="w-5 h-5 text-white" />
            </div>
            <span className="font-bold text-lg">Boufet CGO</span>
            <span className="hidden sm:inline text-xs bg-orange-500/20 text-orange-400 px-2 py-0.5 rounded-full border border-orange-500/30">
              Certified Growth Officer
            </span>
          </div>
          <nav className="hidden md:flex items-center gap-1">
            {(['overview', 'orders', 'restaurants', 'growth', 'marketing', 'biz', 'money'] as const).map(tab => (
              <button
                key={tab}
                onClick={() => setActiveTab(tab)}
                className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-all ${
                  activeTab === tab 
                    ? 'bg-orange-500/20 text-orange-400 border border-orange-500/30' 
                    : 'text-slate-400 hover:text-white hover:bg-slate-800'
                }`}
              >
                {tab.charAt(0).toUpperCase() + tab.slice(1)}
              </button>
            ))}
          </nav>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          {/* Connection Status */}
          <div className={`flex items-center gap-1.5 px-2 py-1 rounded-full text-xs border ${
            connected 
              ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' 
              : 'bg-red-500/10 text-red-400 border-red-500/20'
          }`}>
            <div className={`w-2 h-2 rounded-full ${connected ? 'bg-emerald-400 animate-pulse' : 'bg-red-400'}`} />
            {connected ? 'Live' : 'Offline'}
          </div>

          {/* Time Range */}
          <div className="flex items-center bg-slate-800 rounded-lg border border-slate-700 overflow-hidden">
            {(['today', 'week', 'month'] as const).map(r => (
              <button
                key={r}
                onClick={() => setTimeRange(r)}
                className={`px-3 py-1.5 text-xs font-medium transition-all ${
                  timeRange === r ? 'bg-orange-500/20 text-orange-400' : 'text-slate-400 hover:text-white'
                }`}
              >
                {r === 'today' ? 'Today' : r === 'week' ? 'This Week' : 'This Month'}
              </button>
            ))}
          </div>

          {/* Restaurant Filter */}
          <select
            value={selectedRestaurant}
            onChange={e => setSelectedRestaurant(e.target.value)}
            className="bg-slate-800 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-white"
          >
            <option value="all">All Restaurants</option>
            {restaurants.map(r => (
              <option key={r} value={r}>{restaurantDisplayName(r)}</option>
            ))}
          </select>

          {/* Export */}
          <button onClick={exportData} className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 border border-slate-700 rounded-lg text-xs text-slate-300 hover:text-white hover:bg-slate-700 transition-all">
            <Download className="w-3.5 h-3.5" />
            Export
          </button>
        </div>
        {/* Mobile tabs: the desktop nav is hidden on small screens */}
        <nav className="md:hidden w-full -mx-1 flex gap-1 overflow-x-auto">
          {(['overview', 'orders', 'restaurants', 'growth', 'marketing', 'biz', 'money'] as const).map(tab => (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              className={`shrink-0 px-3 py-2 rounded-lg text-sm font-medium ${
                activeTab === tab
                  ? 'bg-orange-500/20 text-orange-400 border border-orange-500/30'
                  : 'text-slate-400'
              }`}
            >
              {tab.charAt(0).toUpperCase() + tab.slice(1)}
            </button>
          ))}
        </nav>
      </div>

      {/* ─── OVERVIEW TAB ─── */}
      {activeTab === 'money' && (
        <div className="px-4 md:px-6 py-4"><MoneyTrailPanel accent="orange" /></div>
      )}
      {activeTab === 'biz' && (
        <div className="px-4 md:px-6 py-4"><BizActivityPanel accent="orange" /></div>
      )}
      {activeTab === 'overview' && (
        <div className="p-4 max-w-7xl mx-auto space-y-4">
          {/* KPI Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
            <KPICard 
              title="Total Revenue" 
              value={`$${growthMetrics.totalRevenue.toFixed(2)}`} 
              icon={<DollarSign className="w-5 h-5" />}
              trend={growthMetrics.revenueGrowth}
              color="green"
            />
            <KPICard 
              title="Total Orders" 
              value={growthMetrics.totalOrders.toString()} 
              icon={<ShoppingBag className="w-5 h-5" />}
              trend={growthMetrics.orderGrowth}
              color="blue"
            />
            <KPICard 
              title="Active Orders" 
              value={growthMetrics.activeOrders.toString()} 
              icon={<Activity className="w-5 h-5" />}
              trend={null}
              color="orange"
            />
            <KPICard 
              title="Avg Order Value" 
              value={`$${growthMetrics.avgOrderValue.toFixed(2)}`} 
              icon={<BarChart3 className="w-5 h-5" />}
              trend={null}
              color="purple"
            />
            <KPICard 
              title="New Customers" 
              value={growthMetrics.newCustomers.toString()} 
              icon={<Users className="w-5 h-5" />}
              trend={null}
              color="cyan"
            />
            <KPICard 
              title="Repeat Rate" 
              value={`${growthMetrics.repeatRate.toFixed(1)}%`} 
              icon={<Target className="w-5 h-5" />}
              trend={null}
              color="pink"
            />
          </div>

          {/* Growth Metrics */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            <div className="bg-slate-800 rounded-xl p-4 border border-slate-700">
              <h3 className="text-sm font-bold text-slate-300 mb-3 flex items-center gap-2">
                <Zap className="w-4 h-4 text-yellow-400" />
                Growth Metrics
              </h3>
              <div className="space-y-3">
                <MetricRow label="Customer Acquisition Cost" value={`$${growthMetrics.cac.toFixed(2)}`} />
                <MetricRow label="Lifetime Value" value={`$${growthMetrics.ltv.toFixed(2)}`} />
                <MetricRow label="LTV:CAC Ratio" value={`${(growthMetrics.ltv / growthMetrics.cac).toFixed(1)}:1`} />
                <MetricRow label="Churn Rate" value={`${growthMetrics.churnRate.toFixed(1)}%`} />
                <MetricRow label="Conversion Rate" value={`${growthMetrics.conversionRate.toFixed(1)}%`} />
              </div>
            </div>

            {/* Restaurant Leaderboard */}
            <div className="lg:col-span-2 bg-slate-800 rounded-xl p-4 border border-slate-700">
              <h3 className="text-sm font-bold text-slate-300 mb-3 flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-emerald-400" />
                Restaurant Performance
              </h3>
              <div className="space-y-2">
                {restaurantMetrics.slice(0, 5).map((r, i) => (
                  <div key={r.slug} className="flex items-center gap-3 p-2 rounded-lg bg-slate-700/50">
                    <span className="w-6 h-6 rounded-full bg-slate-600 flex items-center justify-center text-xs font-bold">
                      {i + 1}
                    </span>
                    <div className="flex-1">
                      <div className="text-sm font-medium">{r.name}</div>
                      <div className="text-xs text-slate-400">{r.totalOrders} orders · {r.activeOrders} active</div>
                    </div>
                    <div className="text-right">
                      <div className="text-sm font-bold text-emerald-400">${r.revenue.toFixed(2)}</div>
                      <div className="text-xs text-slate-400">${r.avgOrderValue.toFixed(2)} avg</div>
                    </div>
                    <div className="w-24 h-2 bg-slate-600 rounded-full overflow-hidden">
                      <div 
                        className="h-full bg-emerald-500 rounded-full" 
                        style={{ width: `${Math.min((r.revenue / (restaurantMetrics[0]?.revenue || 1)) * 100, 100)}%` }} 
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Live Order Stream */}
          <div className="bg-slate-800 rounded-xl border border-slate-700 overflow-x-auto">
            <div className="px-4 py-3 border-b border-slate-700 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-300 flex items-center gap-2">
                <Activity className="w-4 h-4 text-orange-400 animate-pulse" />
                Live Order Stream
              </h3>
              <span className="text-xs text-slate-500">{filteredOrders.length} orders</span>
            </div>
            <div className="md:hidden divide-y divide-slate-700/50">
              {filteredOrders.slice(0, 20).map(o => (
                <MobileOrderCard key={o.id} o={o} restaurantName={restaurantDisplayName(o.restaurantSlug)} onStatus={updateStatus} />
              ))}
              {filteredOrders.length === 0 && <div className="p-6 text-center text-sm text-slate-500">No orders yet</div>}
            </div>
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-700/50 text-slate-400 text-xs uppercase">
                  <tr>
                    <th className="text-left p-3">Order</th>
                    <th className="text-left p-3">Restaurant</th>
                    <th className="text-left p-3">Customer</th>
                    <th className="text-left p-3">Items</th>
                    <th className="text-left p-3">Total</th>
                    <th className="text-left p-3">Status</th>
                    <th className="text-left p-3">Driver</th>
                    <th className="text-left p-3">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredOrders.slice(0, 20).map(o => (
                    <tr key={o.id} className="border-t border-slate-700/50 hover:bg-slate-700/30 transition-colors">
                      <td className="p-3">
                        <div className="font-mono text-xs text-slate-300">{o.orderNumber}</div>
                        <div className="text-[10px] text-slate-500">{o.orderType}{o.isExpress ? ' · Express' : ''}</div>
                      </td>
                      <td className="p-3 text-xs">{restaurantDisplayName(o.restaurantSlug)}</td>
                      <td className="p-3 text-xs">{o.customerName}</td>
                      <td className="p-3 text-xs text-slate-400">{o.items?.length || 0} items</td>
                      <td className="p-3 text-xs font-medium">${(o.grandTotal || o.total || 0).toFixed(2)}</td>
                      <td className="p-3">
                        <span className={`px-2 py-1 rounded-full text-[10px] font-medium border ${STATUS_COLORS[o.status] || 'bg-slate-600 text-slate-300 border-slate-500'}`}>
                          {STATUS_LABELS[o.status] || o.status}
                        </span>
                      </td>
                      <td className="p-3 text-xs text-slate-400">{o.driverName || '-'}</td>
                      <td className="p-3">
                        <select 
                          value={o.status}
                          onChange={e => updateStatus(o.id, e.target.value)}
                          className="bg-slate-700 border border-slate-600 rounded px-2 py-1 text-xs text-white"
                        >
                          {Object.entries(STATUS_LABELS).map(([value, label]) => (
                            <option key={value} value={value}>{label}</option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ─── ORDERS TAB ─── */}
      {activeTab === 'orders' && (
        <div className="p-4 max-w-7xl mx-auto">
          <div className="bg-slate-800 rounded-xl border border-slate-700 overflow-x-auto">
            <div className="px-4 py-3 border-b border-slate-700 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-300">All Orders</h3>
              <div className="flex items-center gap-2">
                <Filter className="w-4 h-4 text-slate-400" />
                <span className="text-xs text-slate-400">{filteredOrders.length} orders</span>
              </div>
            </div>
            <div className="md:hidden divide-y divide-slate-700/50">
              {filteredOrders.map(o => (
                <MobileOrderCard key={o.id} o={o} restaurantName={restaurantDisplayName(o.restaurantSlug)} onStatus={updateStatus} />
              ))}
              {filteredOrders.length === 0 && <div className="p-6 text-center text-sm text-slate-500">No orders yet</div>}
            </div>
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-700/50 text-slate-400 text-xs uppercase">
                  <tr>
                    <th className="text-left p-3">Order</th>
                    <th className="text-left p-3">Restaurant</th>
                    <th className="text-left p-3">Customer</th>
                    <th className="text-left p-3">Items</th>
                    <th className="text-left p-3">Subtotal</th>
                    <th className="text-left p-3">Fees</th>
                    <th className="text-left p-3">Total</th>
                    <th className="text-left p-3">Status</th>
                    <th className="text-left p-3">Date</th>
                    <th className="text-left p-3">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredOrders.map(o => (
                    <tr key={o.id} className="border-t border-slate-700/50 hover:bg-slate-700/30 transition-colors">
                      <td className="p-3 font-mono text-xs">{o.orderNumber}</td>
                      <td className="p-3 text-xs">{o.restaurantSlug}</td>
                      <td className="p-3 text-xs">{o.customerName}</td>
                      <td className="p-3 text-xs text-slate-400">
                        {o.items?.map(i => `${i.quantity}x ${i.name}`).join(', ')}
                      </td>
                      <td className="p-3 text-xs">${(o.subtotal || o.total || 0).toFixed(2)}</td>
                      <td className="p-3 text-xs text-slate-400">
                        ${((o.deliveryFee || 0) + (o.serviceFee || 0) + (o.tax || 0)).toFixed(2)}
                      </td>
                      <td className="p-3 text-xs font-bold">${(o.grandTotal || o.total || 0).toFixed(2)}</td>
                      <td className="p-3">
                        <span className={`px-2 py-1 rounded-full text-[10px] font-medium border ${STATUS_COLORS[o.status] || ''}`}>
                          {STATUS_LABELS[o.status] || o.status}
                        </span>
                      </td>
                      <td className="p-3 text-xs text-slate-400">
                        {new Date(o.createdAt).toLocaleString()}
                      </td>
                      <td className="p-3">
                        <select 
                          value={o.status}
                          onChange={e => updateStatus(o.id, e.target.value)}
                          className="bg-slate-700 border border-slate-600 rounded px-2 py-1 text-xs text-white"
                        >
                          {Object.entries(STATUS_LABELS).map(([value, label]) => (
                            <option key={value} value={value}>{label}</option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ─── RESTAURANTS TAB ─── */}
      {activeTab === 'restaurants' && <KdsHelpPanel />}
      {activeTab === 'restaurants' && <KdsPinPanel />}
      {activeTab === 'restaurants' && (
        <div className="p-4 max-w-7xl mx-auto grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {restaurantMetrics.map(r => (
            <div key={r.slug} className="bg-slate-800 rounded-xl p-4 border border-slate-700">
              <div className="flex items-center justify-between mb-3">
                <h3 className="font-bold">{r.name}</h3>
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-medium ${
                  r.activeOrders > 0 ? 'bg-orange-500/20 text-orange-400 border border-orange-500/30' : 'bg-slate-600/20 text-slate-400'
                }`}>
                  {r.activeOrders > 0 ? `${r.activeOrders} Active` : 'Idle'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 mb-3">
                <div className="bg-slate-700/50 rounded-lg p-2 text-center">
                  <div className="text-lg font-bold text-emerald-400">${r.revenue.toFixed(2)}</div>
                  <div className="text-[10px] text-slate-400">Revenue</div>
                </div>
                <div className="bg-slate-700/50 rounded-lg p-2 text-center">
                  <div className="text-lg font-bold">{r.totalOrders}</div>
                  <div className="text-[10px] text-slate-400">Orders</div>
                </div>
              </div>

              <div className="space-y-1 mb-3">
                <div className="flex justify-between text-xs">
                  <span className="text-slate-400">Avg Order</span>
                  <span>${r.avgOrderValue.toFixed(2)}</span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-slate-400">Cancellation Rate</span>
                  <span className={r.cancellationRate > 10 ? 'text-red-400' : 'text-slate-300'}>{r.cancellationRate.toFixed(1)}%</span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-slate-400">Express Rate</span>
                  <span className="text-orange-400">{r.expressRate.toFixed(1)}%</span>
                </div>
              </div>

              <div className="border-t border-slate-700 pt-2">
                <div className="text-[10px] text-slate-400 mb-1">Top Items</div>
                <div className="flex flex-wrap gap-1">
                  {r.topItems.map(item => (
                    <span key={item.name} className="px-2 py-0.5 bg-slate-700 rounded text-[10px]">
                      {item.name} ({item.count})
                    </span>
                  ))}
                </div>
              </div>

              {/* Hourly distribution mini chart */}
              <div className="mt-3 flex items-end gap-0.5 h-8">
                {r.hourlyDistribution.map((count, h) => (
                  <div 
                    key={h} 
                    className="flex-1 bg-orange-500/40 rounded-t"
                    style={{ height: `${Math.min((count / Math.max(...r.hourlyDistribution)) * 100, 100)}%` }}
                    title={`${h}:00 - ${count} orders`}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ─── GROWTH TAB ─── */}
      {activeTab === 'growth' && (
        <div className="p-4 max-w-7xl mx-auto space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-slate-800 rounded-xl p-4 border border-slate-700">
              <h3 className="text-sm font-bold text-slate-300 mb-4">Customer Metrics</h3>
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-slate-400">New Customers</span>
                  <span className="text-lg font-bold text-cyan-400">{growthMetrics.newCustomers}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-slate-400">Repeat Customers</span>
                  <span className="text-lg font-bold text-purple-400">
                    {filteredOrders.length - growthMetrics.newCustomers}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-slate-400">Repeat Rate</span>
                  <span className="text-lg font-bold text-pink-400">{growthMetrics.repeatRate.toFixed(1)}%</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-slate-400">Churn Rate</span>
                  <span className="text-lg font-bold text-red-400">{growthMetrics.churnRate.toFixed(1)}%</span>
                </div>
              </div>
            </div>

            <div className="bg-slate-800 rounded-xl p-4 border border-slate-700">
              <h3 className="text-sm font-bold text-slate-300 mb-4">Unit Economics</h3>
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-slate-400">Customer Acquisition Cost</span>
                  <span className="text-lg font-bold text-yellow-400">${growthMetrics.cac.toFixed(2)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-slate-400">Lifetime Value</span>
                  <span className="text-lg font-bold text-emerald-400">${growthMetrics.ltv.toFixed(2)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-slate-400">LTV:CAC Ratio</span>
                  <span className={`text-lg font-bold ${(growthMetrics.ltv / growthMetrics.cac) > 3 ? 'text-emerald-400' : 'text-yellow-400'}`}>
                    {(growthMetrics.ltv / growthMetrics.cac).toFixed(1)}:1
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-slate-400">Payback Period</span>
                  <span className="text-lg font-bold text-blue-400">
                    {growthMetrics.cac > 0 ? (growthMetrics.cac / (growthMetrics.avgOrderValue * 0.2)).toFixed(1) : 0} orders
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Growth Recommendations */}
          <div className="bg-slate-800 rounded-xl p-4 border border-slate-700">
            <h3 className="text-sm font-bold text-slate-300 mb-3 flex items-center gap-2">
              <Megaphone className="w-4 h-4 text-orange-400" />
              Growth Recommendations
            </h3>
            <div className="space-y-2">
              {growthMetrics.repeatRate < 30 && (
                <div className="flex items-start gap-2 p-2 bg-red-500/10 border border-red-500/20 rounded-lg">
                  <ArrowDownRight className="w-4 h-4 text-red-400 mt-0.5" />
                  <div>
                    <div className="text-sm font-medium text-red-400">Low Repeat Rate</div>
                    <div className="text-xs text-slate-400">Implement loyalty program and post-order follow-up emails</div>
                  </div>
                </div>
              )}
              {growthMetrics.cac > growthMetrics.ltv * 0.3 && (
                <div className="flex items-start gap-2 p-2 bg-yellow-500/10 border border-yellow-500/20 rounded-lg">
                  <ArrowUpRight className="w-4 h-4 text-yellow-400 mt-0.5" />
                  <div>
                    <div className="text-sm font-medium text-yellow-400">High CAC</div>
                    <div className="text-xs text-slate-400">Optimize paid channels, increase organic/referral traffic</div>
                  </div>
                </div>
              )}
              {restaurantMetrics.some(r => r.cancellationRate > 15) && (
                <div className="flex items-start gap-2 p-2 bg-orange-500/10 border border-orange-500/20 rounded-lg">
                  <ArrowUpRight className="w-4 h-4 text-orange-400 mt-0.5" />
                  <div>
                    <div className="text-sm font-medium text-orange-400">High Cancellation</div>
                    <div className="text-xs text-slate-400">Review prep times and driver assignment for affected restaurants</div>
                  </div>
                </div>
              )}
              <div className="flex items-start gap-2 p-2 bg-emerald-500/10 border border-emerald-500/20 rounded-lg">
                <ArrowUpRight className="w-4 h-4 text-emerald-400 mt-0.5" />
                <div>
                  <div className="text-sm font-medium text-emerald-400">Opportunity: Express Orders</div>
                  <div className="text-xs text-slate-400">
                    {restaurantMetrics.reduce((sum, r) => sum + r.expressRate, 0) / (restaurantMetrics.length || 1) > 20 
                      ? 'High express demand — consider premium pricing' 
                      : 'Promote express delivery to increase AOV'}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ─── MARKETING TAB ─── */}
      {activeTab === 'marketing' && (
        <div className="p-4 max-w-7xl mx-auto space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Campaign Builder */}
            <div className="bg-slate-800 rounded-xl p-4 border border-slate-700">
              <h3 className="text-sm font-bold text-slate-300 mb-3 flex items-center gap-2">
                <Megaphone className="w-4 h-4 text-purple-400" />
                Campaign Builder
              </h3>
              <div className="space-y-3">
                <div>
                  <label className="text-xs text-slate-400">Campaign Name</label>
                  <input type="text" placeholder="Summer Special" className="w-full bg-slate-700 border border-slate-600 rounded-lg px-3 py-2 text-sm text-white mt-1" />
                </div>
                <div>
                  <label className="text-xs text-slate-400">Target</label>
                  <select className="w-full bg-slate-700 border border-slate-600 rounded-lg px-3 py-2 text-sm text-white mt-1">
                    <option>All Customers</option>
                    <option>New Customers</option>
                    <option>Repeat Customers</option>
                    <option>Churned Customers</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs text-slate-400">Discount</label>
                  <div className="flex gap-2 mt-1">
                    <input type="number" placeholder="20" className="flex-1 bg-slate-700 border border-slate-600 rounded-lg px-3 py-2 text-sm text-white" />
                    <select className="bg-slate-700 border border-slate-600 rounded-lg px-3 py-2 text-sm text-white">
                      <option>%</option>
                      <option>$</option>
                    </select>
                  </div>
                </div>
                <button className="w-full py-2 bg-purple-500 hover:bg-purple-400 rounded-lg text-sm font-bold text-white transition-colors">
                  Launch Campaign
                </button>
              </div>
            </div>

            {/* Referral Program */}
            <div className="bg-slate-800 rounded-xl p-4 border border-slate-700">
              <h3 className="text-sm font-bold text-slate-300 mb-3 flex items-center gap-2">
                <Users className="w-4 h-4 text-cyan-400" />
                Referral Program
              </h3>
              <div className="space-y-3">
                <div className="flex items-center justify-between p-2 bg-slate-700/50 rounded-lg">
                  <span className="text-xs text-slate-300">Referral Code</span>
                  <span className="text-xs font-mono bg-slate-600 px-2 py-1 rounded">BOUFET50</span>
                </div>
                <div className="flex items-center justify-between p-2 bg-slate-700/50 rounded-lg">
                  <span className="text-xs text-slate-300">Referrer Reward</span>
                  <span className="text-xs font-bold text-cyan-400">$5 Credit</span>
                </div>
                <div className="flex items-center justify-between p-2 bg-slate-700/50 rounded-lg">
                  <span className="text-xs text-slate-300">Referee Reward</span>
                  <span className="text-xs font-bold text-cyan-400">$10 Off</span>
                </div>
                <div className="flex items-center justify-between p-2 bg-slate-700/50 rounded-lg">
                  <span className="text-xs text-slate-300">Total Referrals</span>
                  <span className="text-xs font-bold">{Math.floor(growthMetrics.newCustomers * 0.15)}</span>
                </div>
                <button className="w-full py-2 bg-cyan-500 hover:bg-cyan-400 rounded-lg text-sm font-bold text-white transition-colors">
                  Generate New Code
                </button>
              </div>
            </div>

            {/* Push Notifications */}
            <div className="bg-slate-800 rounded-xl p-4 border border-slate-700">
              <h3 className="text-sm font-bold text-slate-300 mb-3 flex items-center gap-2">
                <Zap className="w-4 h-4 text-yellow-400" />
                Push Notifications
              </h3>
              <div className="space-y-3">
                <div className="flex items-center justify-between p-2 bg-slate-700/50 rounded-lg">
                  <span className="text-xs text-slate-300">Abandoned Cart</span>
                  <div className="w-10 h-5 bg-emerald-500 rounded-full relative">
                    <div className="w-4 h-4 bg-white rounded-full absolute right-0.5 top-0.5" />
                  </div>
                </div>
                <div className="flex items-center justify-between p-2 bg-slate-700/50 rounded-lg">
                  <span className="text-xs text-slate-300">Order Updates</span>
                  <div className="w-10 h-5 bg-emerald-500 rounded-full relative">
                    <div className="w-4 h-4 bg-white rounded-full absolute right-0.5 top-0.5" />
                  </div>
                </div>
                <div className="flex items-center justify-between p-2 bg-slate-700/50 rounded-lg">
                  <span className="text-xs text-slate-300">Promotional</span>
                  <div className="w-10 h-5 bg-slate-600 rounded-full relative">
                    <div className="w-4 h-4 bg-white rounded-full absolute left-0.5 top-0.5" />
                  </div>
                </div>
                <div className="flex items-center justify-between p-2 bg-slate-700/50 rounded-lg">
                  <span className="text-xs text-slate-300">Delivery ETA</span>
                  <div className="w-10 h-5 bg-emerald-500 rounded-full relative">
                    <div className="w-4 h-4 bg-white rounded-full absolute right-0.5 top-0.5" />
                  </div>
                </div>
                <button className="w-full py-2 bg-yellow-500 hover:bg-yellow-400 rounded-lg text-sm font-bold text-white transition-colors">
                  Send Blast
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── SUB-COMPONENTS ───
function KPICard({ title, value, icon, trend, color }: { 
  title: string; value: string; icon: React.ReactNode; trend: number | null; color: string 
}) {
  const colorMap: Record<string, string> = {
    green: 'text-emerald-400',
    blue: 'text-blue-400',
    orange: 'text-orange-400',
    purple: 'text-purple-400',
    cyan: 'text-cyan-400',
    pink: 'text-pink-400',
  };

  return (
    <div className="bg-slate-800 rounded-xl p-4 border border-slate-700">
      <div className="flex items-center justify-between mb-2">
        <span className="text-slate-400 text-xs">{title}</span>
        <span className={colorMap[color] || 'text-slate-400'}>{icon}</span>
      </div>
      <div className="text-2xl font-bold">{value}</div>
      {trend !== null && (
        <div className={`flex items-center gap-1 text-xs mt-1 ${trend >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
          {trend >= 0 ? <ArrowUpRight className="w-3 h-3" /> : <ArrowDownRight className="w-3 h-3" />}
          {Math.abs(trend).toFixed(1)}%
        </div>
      )}
    </div>
  );
}

function MetricRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between py-2 border-b border-slate-700/50 last:border-0">
      <span className="text-sm text-slate-400">{label}</span>
      <span className="text-sm font-bold">{value}</span>
    </div>
  );
}

// ─── MOBILE ORDER CARD (phones get cards instead of a wide table) ───
function MobileOrderCard({ o, restaurantName, onStatus }: { o: Order; restaurantName: string; onStatus: (id: string, status: string) => void }) {
  return (
    <div className="p-3 space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-mono text-xs text-slate-300">{o.orderNumber}</div>
          <div className="text-sm font-medium truncate">{restaurantName}</div>
          <div className="text-xs text-slate-400 truncate">{o.customerName} · {o.items?.length || 0} {(o.items?.length || 0) === 1 ? 'item' : 'items'}</div>
        </div>
        <div className="text-right shrink-0">
          <div className="text-sm font-bold">${(o.grandTotal || o.total || 0).toFixed(2)}</div>
          <span className={`inline-block mt-1 px-2 py-0.5 rounded-full text-[10px] font-medium border ${STATUS_COLORS[o.status] || 'bg-slate-600 text-slate-300 border-slate-500'}`}>
            {STATUS_LABELS[o.status] || o.status}
          </span>
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
        <span className="truncate">{o.driverName ? `Driver: ${o.driverName}` : new Date(o.createdAt).toLocaleString()}</span>
        <select
          value={o.status}
          onChange={e => onStatus(o.id, e.target.value)}
          className="bg-slate-700 border border-slate-600 rounded px-2 py-2 text-xs text-white shrink-0"
        >
          {Object.entries(STATUS_LABELS).map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
      </div>
    </div>
  );
}
