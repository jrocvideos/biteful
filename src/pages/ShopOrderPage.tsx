import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  MapPin,
  RefreshCw,
  ShoppingBag,
  Store,
  X,
} from 'lucide-react';
import { useAuth } from '../lib/auth';
import {
  money,
  shopRequest,
  substitutionLabel,
  type ShopOrderEvent,
  type ShopOrderItem,
  type ShopOrderPayload,
  type ShopOrderStatus,
} from '../lib/shopApi';

const statusSteps: Array<{ value: ShopOrderStatus; label: string }> = [
  { value: 'awaiting_driver', label: 'Requested' },
  { value: 'shopping', label: 'Shopping' },
  { value: 'purchased', label: 'Purchased' },
  { value: 'out_for_delivery', label: 'On the way' },
  { value: 'delivered', label: 'Delivered' },
];

const statusTitles: Record<ShopOrderStatus, string> = {
  awaiting_driver: 'Finding a shopper',
  shopping: 'Your order is being shopped',
  purchased: 'Store purchase recorded',
  out_for_delivery: 'Your order is on the way',
  delivered: 'Delivered',
  cancelled: 'Order cancelled',
};

const itemStatusLabels: Record<ShopOrderItem['status'], string> = {
  pending: 'Not shopped yet',
  picked: 'Picked',
  replacement_pending: 'Replacement needs your decision',
  replacement_approved: 'Replacement approved',
  replacement_rejected: 'Replacement rejected — shopper can revise',
  refunded: 'Unavailable — removed from purchase total',
};

const eventLabels: Record<string, string> = {
  order_created: 'Shopping order created',
  driver_accepted: 'Shopper accepted the order',
  item_picked: 'An item was picked',
  replacement_proposed: 'A replacement was proposed',
  replacement_approved: 'You approved a replacement',
  replacement_rejected: 'You rejected a replacement',
  item_refunded: 'An unavailable item was removed',
  store_purchase_recorded: 'Store purchase recorded — receipt only',
  delivery_started: 'Delivery started',
  delivered: 'Order delivered',
};

const formatDate = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
};

const resolvedUnitPrice = (item: ShopOrderItem) => {
  if (item.status === 'picked') return Number(item.actual_unit_price || 0);
  if (item.status === 'replacement_approved') return Number(item.replacement_unit_price || 0);
  return 0;
};

const eventTime = (event: ShopOrderEvent) => formatDate(event.created_at);

export const ShopOrderPage = () => {
  const { id = '' } = useParams();
  const { token, loading: authLoading } = useAuth();
  const [payload, setPayload] = useState<ShopOrderPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [decisionId, setDecisionId] = useState('');

  const loadOrder = useCallback(async (silent = false) => {
    if (!token || !id) {
      setLoading(false);
      return;
    }
    if (silent) setRefreshing(true);
    else setLoading(true);
    try {
      const next = await shopRequest<ShopOrderPayload>(`/api/shop/orders/${encodeURIComponent(id)}`, { token });
      setPayload(next);
      setError('');
    } catch (requestError: any) {
      setError(requestError.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [id, token]);

  useEffect(() => {
    if (!authLoading) loadOrder();
  }, [authLoading, loadOrder]);

  useEffect(() => {
    if (!payload || ['delivered', 'cancelled'].includes(payload.order.status)) return;
    const timer = window.setInterval(() => loadOrder(true), 10000);
    return () => window.clearInterval(timer);
  }, [loadOrder, payload]);

  const decideReplacement = async (item: ShopOrderItem, approved: boolean) => {
    if (!token) return;
    setDecisionId(item.id);
    setError('');
    try {
      const next = await shopRequest<ShopOrderPayload>(`/api/shop/orders/${encodeURIComponent(id)}/items/${encodeURIComponent(item.id)}/substitution`, {
        token,
        method: 'POST',
        body: { approved },
      });
      setPayload(next);
    } catch (requestError: any) {
      setError(requestError.message);
    } finally {
      setDecisionId('');
    }
  };

  const pendingReplacements = useMemo(() => payload?.items.filter((item) => item.status === 'replacement_pending') || [], [payload]);
  const resolvedTotal = useMemo(() => payload?.items.reduce((sum, item) => sum + resolvedUnitPrice(item) * item.quantity, 0) || 0, [payload]);

  if (authLoading || loading) {
    return <main className="min-h-screen bg-[#EEF0F2] px-4 pb-16 pt-28 text-[#121317]"><p className="mx-auto max-w-3xl py-20 text-center" role="status">Loading your shopping order…</p></main>;
  }

  if (!token) {
    return (
      <main className="min-h-screen bg-[#EEF0F2] px-4 pb-16 pt-28 text-[#121317]">
        <section className="mx-auto max-w-xl border-y border-[#121317]/15 py-12 text-center">
          <ShoppingBag className="mx-auto h-9 w-9 text-[#005d71]" aria-hidden="true" />
          <h1 className="mt-5 text-3xl font-extrabold tracking-[-0.03em]">Sign in to view this shopping order</h1>
          <p className="mt-3 leading-7 text-[#121317]/65">Order details and replacement decisions are private to the customer and assigned shopper.</p>
          <Link to="/login" className="mt-6 inline-flex min-h-12 items-center justify-center rounded-lg bg-[#005d71] px-6 font-bold text-white">Sign in</Link>
        </section>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-white px-4 pb-16 pt-24 text-[#121317] sm:px-6 md:bg-[#EEF0F2] lg:px-8" style={{ fontFamily: "Inter, 'Plus Jakarta Sans', sans-serif" }}>
      <div className="mx-auto max-w-6xl">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link to="/shop" className="inline-flex min-h-11 items-center gap-2 text-sm font-bold text-[#005d71] hover:underline"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Shop + Deliver</Link>
          <button type="button" onClick={() => loadOrder(true)} disabled={refreshing} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[#121317]/15 bg-white px-4 text-sm font-bold hover:border-[#005d71] disabled:opacity-60">
            <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />{refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>

        {error && (
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border border-red-200 bg-red-50 p-4 text-sm text-red-800" role="alert">
            <p className="flex items-start gap-2"><AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />{error}</p>
            <button type="button" onClick={() => loadOrder()} className="font-bold underline">Try again</button>
          </div>
        )}

        {!payload && !error && <p className="py-20 text-center">Shopping order not found.</p>}

        {payload && (
          <>
            <section className="mt-4 border-y border-[#121317]/15 py-7">
              <div className="flex flex-col justify-between gap-5 md:flex-row md:items-start">
                <div>
                  <p className="text-xs font-bold uppercase tracking-[0.15em] text-[#005d71]">Managed-test shopping order</p>
                  <h1 className="mt-2 text-3xl font-extrabold tracking-[-0.035em] sm:text-4xl">{statusTitles[payload.order.status]}</h1>
                  <p className="mt-3 flex items-center gap-2 text-sm font-semibold"><Store className="h-4 w-4 text-[#005d71]" aria-hidden="true" />{payload.order.store_name}</p>
                  <p className="mt-1 break-all text-xs text-[#121317]/50">Order {payload.order.id}</p>
                </div>
                <div className="max-w-sm border-l-2 border-[#005d71] pl-4 text-sm leading-6 text-[#121317]/65">
                  {payload.order.driver_first_name ? `Your shopper is ${payload.order.driver_first_name} ${payload.order.driver_last_name || ''}.` : 'A shopper has not accepted this managed-test order yet.'}
                  <span className="mt-1 block">No customer charge, live retailer purchase, or driver reimbursement is executed.</span>
                </div>
              </div>

              {payload.order.status !== 'cancelled' && (
                <ol className="mt-8 grid grid-cols-3 gap-y-5 sm:grid-cols-5" aria-label="Order progress">
                  {statusSteps.map((step, index) => {
                    const currentIndex = statusSteps.findIndex((candidate) => candidate.value === payload.order.status);
                    const complete = index <= currentIndex;
                    return (
                      <li key={step.value} className="relative text-center" aria-current={index === currentIndex ? 'step' : undefined}>
                        {index > 0 && <span className={`absolute left-[-50%] right-1/2 top-4 hidden h-0.5 sm:block ${index <= currentIndex ? 'bg-[#005d71]' : 'bg-[#121317]/15'}`} aria-hidden="true" />}
                        {index < statusSteps.length - 1 && <span className={`absolute left-1/2 right-[-50%] top-4 hidden h-0.5 sm:block ${index < currentIndex ? 'bg-[#005d71]' : 'bg-[#121317]/15'}`} aria-hidden="true" />}
                        <span className={`relative mx-auto flex h-8 w-8 items-center justify-center rounded-full border-2 text-xs font-extrabold ${complete ? 'border-[#005d71] bg-[#005d71] text-white' : 'border-[#121317]/20 bg-white text-[#121317]/50'}`}>
                          {index < currentIndex ? <Check className="h-4 w-4" aria-hidden="true" /> : index + 1}
                        </span>
                        <span className={`mt-2 block text-xs font-bold ${complete ? 'text-[#005d71]' : 'text-[#121317]/50'}`}>{step.label}</span>
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>

            {pendingReplacements.length > 0 && (
              <section className="mt-7 bg-[#D5EFEF] p-5 sm:p-7" aria-labelledby="replacement-decisions-title">
                <div className="flex items-start gap-3">
                  <Clock className="mt-1 h-6 w-6 shrink-0 text-[#005d71]" aria-hidden="true" />
                  <div>
                    <p className="text-xs font-bold uppercase tracking-[0.14em] text-[#005d71]">Action needed</p>
                    <h2 id="replacement-decisions-title" className="mt-1 text-2xl font-extrabold tracking-[-0.02em]">Review {pendingReplacements.length === 1 ? 'this replacement' : 'these replacements'}</h2>
                    <p className="mt-2 text-sm leading-6 text-[#121317]/70">The shopper cannot record the store purchase until every replacement decision is resolved.</p>
                  </div>
                </div>
                <div className="mt-5 space-y-4">
                  {pendingReplacements.map((item) => (
                    <article key={item.id} className="border-t border-[#005d71]/20 pt-5">
                      <div className="grid gap-5 md:grid-cols-[1fr_auto] md:items-end">
                        <div>
                          <p className="text-sm text-[#121317]/65">Instead of {item.quantity} × {item.name}</p>
                          <h3 className="mt-1 text-xl font-extrabold">{item.replacement_name}</h3>
                          <p className="mt-1 font-bold text-[#005d71]">{money(item.replacement_unit_price)} each · {money(Number(item.replacement_unit_price) * item.quantity)} total</p>
                          <p className="mt-2 text-sm leading-6"><span className="font-bold">Shopper’s reason:</span> {item.replacement_reason}</p>
                        </div>
                        <div className="flex flex-col gap-2 sm:flex-row">
                          <button type="button" onClick={() => decideReplacement(item, false)} disabled={decisionId === item.id} className="inline-flex min-h-12 items-center justify-center gap-2 rounded-lg border border-[#121317]/25 bg-white px-5 text-sm font-bold hover:border-red-600 hover:text-red-700 disabled:opacity-50"><X className="h-4 w-4" aria-hidden="true" />Reject</button>
                          <button type="button" onClick={() => decideReplacement(item, true)} disabled={decisionId === item.id} className="inline-flex min-h-12 items-center justify-center gap-2 rounded-lg bg-[#005d71] px-5 text-sm font-bold text-white hover:bg-[#004b5b] disabled:opacity-50"><Check className="h-4 w-4" aria-hidden="true" />{decisionId === item.id ? 'Saving…' : 'Approve replacement'}</button>
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            )}

            <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_340px]">
              <section aria-labelledby="shopping-items-title">
                <div className="flex items-end justify-between border-b border-[#121317]/15 pb-4">
                  <div>
                    <p className="text-xs font-bold uppercase tracking-[0.14em] text-[#005d71]">Your list</p>
                    <h2 id="shopping-items-title" className="mt-1 text-2xl font-extrabold tracking-[-0.02em]">Shopping items</h2>
                  </div>
                  <p className="text-sm text-[#121317]/60">{payload.items.length} {payload.items.length === 1 ? 'line item' : 'line items'}</p>
                </div>
                <div>
                  {payload.items.map((item) => {
                    const lineTotal = resolvedUnitPrice(item) * item.quantity;
                    const isResolved = ['picked', 'replacement_approved', 'refunded'].includes(item.status);
                    return (
                      <article key={item.id} className="border-b border-[#121317]/10 py-6">
                        <div className="flex items-start justify-between gap-4">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-extrabold text-[#005d71]">{item.quantity} ×</span>
                              <h3 className="text-lg font-extrabold">{item.name}</h3>
                            </div>
                            <p className="mt-1 text-sm text-[#121317]/55">{item.brand ? `${item.brand} · ` : ''}{item.unit_size}</p>
                          </div>
                          <div className="shrink-0 text-right">
                            <p className="font-extrabold">{isResolved ? money(lineTotal) : money(Number(item.estimated_unit_price) * item.quantity)}</p>
                            <p className="mt-1 text-xs text-[#121317]/50">{isResolved ? 'Actual' : 'Estimated'}</p>
                          </div>
                        </div>

                        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-xs">
                          <span className={`font-bold ${item.status === 'replacement_pending' ? 'text-[#005d71]' : item.status === 'replacement_rejected' ? 'text-red-700' : 'text-[#121317]/65'}`}>{itemStatusLabels[item.status]}</span>
                          <span className="text-[#121317]/60">{substitutionLabel(item)}</span>
                        </div>
                        {item.customer_note && <p className="mt-3 text-sm leading-6 text-[#121317]/65"><span className="font-bold text-[#121317]">Your note:</span> {item.customer_note}</p>}
                        {item.status === 'picked' && <p className="mt-3 text-sm text-[#121317]/65">Picked at {money(item.actual_unit_price)} each.</p>}
                        {item.replacement_name && item.status !== 'replacement_pending' && (
                          <div className="mt-3 border-l-2 border-[#005d71]/40 pl-3 text-sm leading-6">
                            <p><span className="font-bold">Proposed:</span> {item.replacement_name} · {money(item.replacement_unit_price)} each</p>
                            {item.replacement_reason && <p className="text-[#121317]/60">{item.replacement_reason}</p>}
                          </div>
                        )}
                        {item.status === 'refunded' && <p className="mt-3 text-sm leading-6 text-[#121317]/65">{item.replacement_reason || 'The item was unavailable.'} No replacement was approved.</p>}
                      </article>
                    );
                  })}
                </div>
              </section>

              <aside className="space-y-7 lg:sticky lg:top-24 lg:h-fit">
                <section className="border-y border-[#121317]/15 py-5" aria-labelledby="order-totals-title">
                  <h2 id="order-totals-title" className="text-xl font-extrabold">Order totals</h2>
                  <dl className="mt-4 space-y-3 text-sm">
                    <div className="flex justify-between gap-4"><dt className="text-[#121317]/60">Estimated items</dt><dd className="font-bold">{money(payload.order.estimated_item_total)}</dd></div>
                    <div className="flex justify-between gap-4"><dt className="text-[#121317]/60">{payload.order.actual_item_total !== null ? 'Actual items' : 'Resolved items so far'}</dt><dd className="font-bold">{money(payload.order.actual_item_total ?? resolvedTotal)}</dd></div>
                    {payload.order.purchase_status === 'recorded_only' && (
                      <>
                        <div className="flex justify-between gap-4"><dt className="text-[#121317]/60">Store tax</dt><dd className="font-bold">{money(payload.order.store_tax)}</dd></div>
                        <div className="flex justify-between gap-4"><dt className="text-[#121317]/60">Deposits</dt><dd className="font-bold">{money(payload.order.deposit)}</dd></div>
                        <div className="flex justify-between gap-4 border-t border-[#121317]/15 pt-3 text-lg"><dt className="font-extrabold">Receipt total</dt><dd className="font-extrabold text-[#005d71]">{money(payload.order.receipt_total)}</dd></div>
                      </>
                    )}
                  </dl>
                  <p className="mt-4 text-xs leading-5 text-[#121317]/55">Actual totals include picked items and approved replacements only. Unavailable items are excluded. This receipt record is not proof of a customer charge or driver payout.</p>
                </section>

                <section aria-labelledby="delivery-details-title">
                  <h2 id="delivery-details-title" className="flex items-center gap-2 text-xl font-extrabold"><MapPin className="h-5 w-5 text-[#005d71]" aria-hidden="true" />Delivery details</h2>
                  <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-6">{payload.order.delivery_address}</p>
                  {payload.order.delivery_instructions && <p className="mt-3 text-sm leading-6 text-[#121317]/65"><span className="font-bold text-[#121317]">Instructions:</span> {payload.order.delivery_instructions}</p>}
                </section>
              </aside>
            </div>

            <section className="mt-10 border-t border-[#121317]/15 pt-6" aria-labelledby="order-activity-title">
              <h2 id="order-activity-title" className="flex items-center gap-2 text-xl font-extrabold"><CheckCircle2 className="h-5 w-5 text-[#005d71]" aria-hidden="true" />Order activity</h2>
              {payload.events.length === 0 ? <p className="mt-4 text-sm text-[#121317]/60">No activity has been recorded yet.</p> : (
                <ol className="mt-5 space-y-0">
                  {payload.events.map((event) => (
                    <li key={event.id} className="relative border-l border-[#121317]/15 pb-5 pl-5 last:pb-0">
                      <span className="absolute -left-[5px] top-1 h-2.5 w-2.5 rounded-full bg-[#005d71]" aria-hidden="true" />
                      <p className="text-sm font-bold">{eventLabels[event.event_type] || event.event_type.replaceAll('_', ' ')}</p>
                      <p className="mt-1 text-xs text-[#121317]/50">{eventTime(event)} · {event.actor_role}</p>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </>
        )}
      </div>
    </main>
  );
};
