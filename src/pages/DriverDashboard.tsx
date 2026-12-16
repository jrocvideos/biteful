import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { io } from 'socket.io-client';
import { ArrowRight, ShoppingBasket } from 'lucide-react';
import { DriverAccountStatus } from '../components/DriverAccountStatus';
import type { DriverAccountStatus as AccountStatus } from '../components/DriverAccountStatus';
import { useAuth } from '../lib/auth';

const CGO_API_URL = 'https://boufet.com/cgo/api';

interface OrderItem { id: string; name: string; quantity: number; }
interface Order {
  id: string; orderNumber: string; customerName: string; status: string;
  restaurantSlug: string; items: OrderItem[]; total: number; tip: number;
  address: string; orderType: 'delivery' | 'pickup' | 'advanced'; isExpress?: boolean;
}

export function DriverDashboard() {
  const { user } = useAuth();
  const [activeJobs, setActiveJobs] = useState<Order[]>([]);
  // This controls presentation only. Protected APIs must independently verify current driver status.
  const rawAccountStatus = user?.account_status?.trim().toLowerCase();
  const accountStatus: AccountStatus = user?.is_active === false ||
    (rawAccountStatus !== undefined && rawAccountStatus !== 'active' && rawAccountStatus !== 'activated')
    ? 'deactivated'
    : 'activated';
  const deactivated = accountStatus === 'deactivated';

  useEffect(() => {
    if (deactivated) {
      setActiveJobs([]);
      return;
    }
    const s = io('https://api.boufet.com', { transports: ['websocket', 'polling'], reconnection: true });
    s.on('new_order', (order: Order) => { if (order.orderType === 'delivery') setActiveJobs(prev => [order, ...prev]); });
    s.on('order_status_change', ({ id, status }: { id: string; status: string }) => {
      if (status === 'delivered') setActiveJobs(prev => prev.filter(o => o.id !== id));
    });
    return () => { s.disconnect(); };
  }, [deactivated]);

  const acceptJob = async (orderId: string) => {
    if (deactivated) return;
    await fetch(`${CGO_API_URL}/orders/${orderId}/status`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'with_driver', updatedAt: new Date().toISOString() }) });
    setActiveJobs(prev => prev.map(o => o.id === orderId ? { ...o, status: 'with_driver' } : o));
  };
  const markDelivered = async (orderId: string) => {
    if (deactivated) return;
    await fetch(`${CGO_API_URL}/orders/${orderId}/status`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'delivered', updatedAt: new Date().toISOString() }) });
    setActiveJobs(prev => prev.filter(o => o.id !== orderId));
  };

  return (
    <div className="min-h-screen bg-slate-950 text-white">
      <div className="bg-slate-900 px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-sm border-b border-slate-700" style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 sm:gap-4">
          <span className="font-bold text-lg whitespace-nowrap">Boufet Driver</span>
          <span className="text-slate-500 hidden sm:inline">|</span>
          <a href="https://boufet.com/cgo" className="inline-flex min-h-10 items-center px-2 hover:text-blue-400">CGO</a>
          <a href="https://boufet.com/kds" className="inline-flex min-h-10 items-center px-2 hover:text-orange-400">KDS</a>
          <a href="https://boufet.com" className="inline-flex min-h-10 items-center px-2 hover:text-purple-400">Main</a>
        </div>
        <div className={`ml-auto inline-flex items-center gap-2 text-xs font-semibold ${deactivated ? 'text-red-400' : 'text-emerald-400'}`}>
          <span className={`h-2 w-2 rounded-full ${deactivated ? 'bg-red-400' : 'bg-emerald-400'}`} />
          {deactivated ? 'Deactivated' : 'Activated'}
        </div>
      </div>
      <div className="mx-auto max-w-4xl space-y-6 p-4 sm:p-6">
        <DriverAccountStatus
          status={accountStatus}
          driverId={deactivated ? user?.id : undefined}
          reason={user?.deactivation_reason}
          effectiveAt={user?.deactivated_at}
          appealStatus={user?.appeal_status}
        />

        {!deactivated && (
          <>
            <section className="rounded-2xl border border-emerald-700/50 bg-emerald-950/20 p-5 sm:p-6" aria-labelledby="shopping-workspace-title">
              <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-center">
                <div className="flex items-start gap-3">
                  <ShoppingBasket className="mt-1 h-7 w-7 shrink-0 text-emerald-400" aria-hidden="true" />
                  <div>
                    <p className="text-xs font-bold uppercase tracking-[0.14em] text-emerald-400">Managed-test workflow</p>
                    <h2 id="shopping-workspace-title" className="mt-1 text-2xl font-bold">Shop + Deliver workspace</h2>
                    <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-300">Accept shopping lists, enter actual prices, propose replacements, record receipts, and complete managed-test deliveries. No live payment or driver offer is created.</p>
                  </div>
                </div>
                <Link to="/driver/shopping" className="inline-flex min-h-12 shrink-0 items-center justify-center gap-2 rounded-lg bg-emerald-400 px-5 text-sm font-bold text-slate-950 hover:bg-emerald-300">Open shopping<ArrowRight className="h-4 w-4" aria-hidden="true" /></Link>
              </div>
            </section>

            <section aria-labelledby="active-deliveries-title">
            <h2 id="active-deliveries-title" className="mb-4 text-2xl font-bold">Active Deliveries</h2>
            {activeJobs.length === 0 && <div className="py-20 text-center text-slate-500">No active delivery jobs. Waiting for orders...</div>}
            <div className="space-y-3">
              {activeJobs.map(job => (
                <div key={job.id} className="rounded-lg border border-slate-700 bg-slate-800 p-4">
                  <div className="mb-2 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-lg font-bold">{job.orderNumber}</div>
                      <div className="text-sm text-slate-400">{job.customerName}</div>
                      <div className="mt-1 break-words text-sm text-orange-400">{job.address}</div>
                    </div>
                    <div className="flex-shrink-0 text-right">
                      <div className="text-2xl font-bold">${job.total.toFixed(2)}</div>
                      <div className="text-sm text-green-400">Tip: ${job.tip.toFixed(2)}</div>
                      {job.isExpress && <span className="mt-1 inline-block rounded bg-red-600 px-2 py-1 text-xs">EXPRESS</span>}
                    </div>
                  </div>
                  <div className="mb-3 text-sm text-slate-300">{job.items.map(i => `${i.quantity}x ${i.name}`).join(', ')}</div>
                  <div className="flex flex-wrap gap-2">
                    {job.status === 'incoming' && <button onClick={() => acceptJob(job.id)} className="min-h-11 flex-1 rounded bg-green-600 py-2 font-semibold hover:bg-green-500">Accept Delivery</button>}
                    {job.status === 'with_driver' && <button onClick={() => markDelivered(job.id)} className="min-h-11 flex-1 rounded bg-blue-600 py-2 font-semibold hover:bg-blue-500">Mark Delivered</button>}
                    <button className="min-h-11 bg-slate-700 px-4 rounded hover:bg-slate-600">Call</button>
                  </div>
                </div>
              ))}
            </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
