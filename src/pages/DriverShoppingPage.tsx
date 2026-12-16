import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  MapPin,
  PackageCheck,
  RefreshCw,
  ShoppingBasket,
  Store,
  Truck,
  X,
} from 'lucide-react';
import { DriverAccountStatus, type DriverAccountStatus as AccountStatus } from '../components/DriverAccountStatus';
import { useAuth } from '../lib/auth';
import {
  money,
  shopRequest,
  substitutionLabel,
  type ShopOrder,
  type ShopOrderItem,
  type ShopOrderPayload,
  type ShopOrderSummary,
} from '../lib/shopApi';

interface DriverOrderLists {
  available_orders: ShopOrderSummary[];
  active_orders: ShopOrder[];
  managed_test: boolean;
}

type Mutate = (path: string, body: unknown, successMessage: string) => Promise<boolean>;

const orderStatusLabels: Record<ShopOrder['status'], string> = {
  awaiting_driver: 'Available',
  shopping: 'Shopping',
  purchased: 'Purchase recorded',
  out_for_delivery: 'Out for delivery',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};

const itemStatusLabels: Record<ShopOrderItem['status'], string> = {
  pending: 'Needs a decision',
  picked: 'Picked',
  replacement_pending: 'Waiting for customer',
  replacement_approved: 'Replacement approved',
  replacement_rejected: 'Rejected — revise or refund',
  refunded: 'Refunded / removed',
};

const resolvedStatuses = new Set<ShopOrderItem['status']>(['picked', 'replacement_approved', 'refunded']);

const actualUnitPrice = (item: ShopOrderItem) => {
  if (item.status === 'picked') return Number(item.actual_unit_price || 0);
  if (item.status === 'replacement_approved') return Number(item.replacement_unit_price || 0);
  return 0;
};

const DriverOrderCard = ({ order, available, busy, onAccept }: { order: ShopOrderSummary; available?: boolean; busy: boolean; onAccept: (order: ShopOrderSummary) => void }) => (
  <article className="border-t border-white/10 py-5 first:border-t-0 first:pt-0 last:pb-0">
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <p className="text-xs font-bold uppercase tracking-[0.14em] text-[#00d9a3]">{orderStatusLabels[order.status]}</p>
        <h3 className="mt-2 text-lg font-extrabold text-white">{order.store_name}</h3>
        <p className="mt-1 break-words text-sm leading-6 text-gray-400">{order.store_address}</p>
      </div>
      <div className="shrink-0 text-right">
        <p className="text-xl font-extrabold text-white">{money(order.estimated_item_total)}</p>
        <p className="mt-1 text-xs text-gray-500">estimated items</p>
      </div>
    </div>
    <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-xs text-gray-400">
      <span>{order.item_count || '—'} line items</span>
      <span>{new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(order.created_at))}</span>
    </div>
    {available ? (
      <button type="button" onClick={() => onAccept(order)} disabled={busy} className="mt-4 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-[#00d9a3] px-4 text-sm font-extrabold text-[#07110e] hover:bg-[#27e5b5] disabled:cursor-wait disabled:opacity-50">
        {busy ? 'Accepting…' : 'Accept shopping order'}<ArrowRight className="h-4 w-4" aria-hidden="true" />
      </button>
    ) : (
      <Link to={`/driver/shopping/${order.id}`} className="mt-4 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-white/20 px-4 text-sm font-bold text-white hover:border-[#00d9a3] hover:text-[#00d9a3]">
        Open workspace<ArrowRight className="h-4 w-4" aria-hidden="true" />
      </Link>
    )}
  </article>
);

const DriverShoppingItem = ({ item, canShop, busy, onMutate }: { item: ShopOrderItem; canShop: boolean; busy: boolean; onMutate: Mutate }) => {
  const [actualPrice, setActualPrice] = useState(item.actual_unit_price || item.estimated_unit_price);
  const [replacementName, setReplacementName] = useState(item.preferred_replacement || item.replacement_name || '');
  const [replacementPrice, setReplacementPrice] = useState(item.replacement_unit_price || item.estimated_unit_price);
  const [replacementReason, setReplacementReason] = useState('');
  const [unavailableReason, setUnavailableReason] = useState('');
  const [editor, setEditor] = useState<'replacement' | 'unavailable' | null>(null);

  useEffect(() => {
    setEditor(null);
    setReplacementName(item.preferred_replacement || item.replacement_name || '');
    setReplacementPrice(item.replacement_unit_price || item.estimated_unit_price);
    setReplacementReason('');
    setUnavailableReason('');
  }, [item.id, item.status, item.preferred_replacement, item.replacement_name, item.replacement_unit_price, item.estimated_unit_price]);

  const submit = async (action: 'pick' | 'substitute' | 'unavailable') => {
    const base = `items/${encodeURIComponent(item.id)}`;
    if (action === 'pick') {
      await onMutate(`${base}/pick`, { actual_unit_price: actualPrice }, `${item.name} marked as picked.`);
    } else if (action === 'substitute') {
      await onMutate(`${base}/substitute`, {
        replacement_name: replacementName,
        replacement_unit_price: replacementPrice,
        replacement_reason: replacementReason,
      }, `Replacement sent to the customer for ${item.name}.`);
    } else {
      await onMutate(`${base}/unavailable`, { reason: unavailableReason }, `${item.name} marked unavailable and removed from the purchase total.`);
    }
  };

  return (
    <article className="border-t border-white/10 py-6 first:border-t-0 first:pt-0 last:pb-0">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-extrabold text-[#00d9a3]">{item.quantity} ×</span>
            <h3 className="text-lg font-extrabold text-white">{item.name}</h3>
          </div>
          <p className="mt-1 text-sm text-gray-400">{item.brand ? `${item.brand} · ` : ''}{item.unit_size}</p>
        </div>
        <div className="shrink-0 text-right">
          <p className="font-extrabold text-white">{money(item.estimated_unit_price)}</p>
          <p className="mt-1 text-xs text-gray-500">estimated each</p>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
        <span className={`font-bold ${item.status === 'replacement_pending' ? 'text-amber-300' : item.status === 'replacement_rejected' ? 'text-red-300' : 'text-[#00d9a3]'}`}>{itemStatusLabels[item.status]}</span>
        <span className="text-gray-400">{substitutionLabel(item)}</span>
      </div>
      {item.customer_note && <p className="mt-4 border-l-2 border-[#00d9a3]/60 pl-3 text-sm leading-6 text-gray-300"><span className="font-bold text-white">Customer note:</span> {item.customer_note}</p>}
      {item.status === 'replacement_pending' && (
        <div className="mt-4 rounded-lg border border-amber-400/20 bg-amber-400/5 p-4 text-sm leading-6 text-amber-100">
          <p className="font-bold">Proposed: {item.replacement_name} · {money(item.replacement_unit_price)} each</p>
          <p className="mt-1 text-amber-100/70">{item.replacement_reason}</p>
          <p className="mt-2 flex items-center gap-2 text-xs font-bold"><Clock className="h-4 w-4" aria-hidden="true" />Do not record the purchase until the customer decides.</p>
        </div>
      )}
      {item.status === 'replacement_approved' && <p className="mt-4 text-sm text-gray-300">Approved replacement: <strong className="text-white">{item.replacement_name}</strong> at {money(item.replacement_unit_price)} each.</p>}
      {item.status === 'picked' && <p className="mt-4 text-sm text-gray-300">Actual price: <strong className="text-white">{money(item.actual_unit_price)} each</strong> · {money(Number(item.actual_unit_price) * item.quantity)} total</p>}
      {item.status === 'refunded' && <p className="mt-4 text-sm text-gray-400">{item.replacement_reason || 'Marked unavailable.'} This item contributes $0.00 to the actual total.</p>}

      {canShop && ['pending', 'replacement_rejected'].includes(item.status) && (
        <div className="mt-5">
          <form onSubmit={(event) => { event.preventDefault(); submit('pick'); }} className="flex flex-col gap-2 sm:flex-row">
            <label className="min-w-0 flex-1 text-xs font-bold text-gray-300">Actual unit price
              <span className="relative mt-1 block"><span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400">$</span><input required type="number" min="0.01" max="999999.99" step="0.01" inputMode="decimal" value={actualPrice} onChange={(event) => setActualPrice(event.target.value)} className="min-h-11 w-full rounded-lg border border-white/15 bg-[#0a0a0a] py-2 pl-7 pr-3 text-base text-white outline-none focus:border-[#00d9a3]" /></span>
            </label>
            <button type="submit" disabled={busy} className="inline-flex min-h-11 items-center justify-center gap-2 self-end rounded-lg bg-[#00d9a3] px-5 text-sm font-extrabold text-[#07110e] hover:bg-[#27e5b5] disabled:opacity-50"><Check className="h-4 w-4" aria-hidden="true" />Mark picked</button>
          </form>
          <div className={`mt-2 grid gap-2 ${item.substitution_preference === 'refund' ? '' : 'sm:grid-cols-2'}`}>
            {item.substitution_preference !== 'refund' && <button type="button" onClick={() => setEditor(editor === 'replacement' ? null : 'replacement')} aria-expanded={editor === 'replacement'} className="min-h-11 rounded-lg border border-white/20 px-4 text-sm font-bold text-white hover:border-[#00d9a3]">Propose replacement</button>}
            <button type="button" onClick={() => setEditor(editor === 'unavailable' ? null : 'unavailable')} aria-expanded={editor === 'unavailable'} className="min-h-11 rounded-lg border border-white/20 px-4 text-sm font-bold text-white hover:border-red-400 hover:text-red-300">Mark unavailable</button>
          </div>

          {editor === 'replacement' && (
            <form onSubmit={(event) => { event.preventDefault(); submit('substitute'); }} className="mt-4 space-y-3 rounded-xl border border-white/10 bg-[#0a0a0a] p-4">
              <p className="text-sm font-bold text-white">Send a replacement for customer approval</p>
              <label className="block text-xs font-bold text-gray-300">Replacement name<input required maxLength={200} value={replacementName} onChange={(event) => setReplacementName(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-white/15 bg-[#141414] px-3 text-base font-normal text-white outline-none focus:border-[#00d9a3]" /></label>
              <label className="block text-xs font-bold text-gray-300">Replacement unit price<input required type="number" min="0.01" max="999999.99" step="0.01" inputMode="decimal" value={replacementPrice} onChange={(event) => setReplacementPrice(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-white/15 bg-[#141414] px-3 text-base font-normal text-white outline-none focus:border-[#00d9a3]" /></label>
              <label className="block text-xs font-bold text-gray-300">Why is this the right replacement?<textarea required maxLength={500} rows={2} value={replacementReason} onChange={(event) => setReplacementReason(event.target.value)} placeholder="Original brand unavailable; same size and type." className="mt-1 w-full rounded-lg border border-white/15 bg-[#141414] px-3 py-2 text-base font-normal text-white outline-none focus:border-[#00d9a3]" /></label>
              <button type="submit" disabled={busy} className="min-h-11 w-full rounded-lg bg-[#00d9a3] px-4 text-sm font-extrabold text-[#07110e] disabled:opacity-50">Send for approval</button>
            </form>
          )}

          {editor === 'unavailable' && (
            <form onSubmit={(event) => { event.preventDefault(); submit('unavailable'); }} className="mt-4 space-y-3 rounded-xl border border-red-400/20 bg-red-400/5 p-4">
              <p className="text-sm font-bold text-white">Remove this unavailable item from the actual purchase total</p>
              <label className="block text-xs font-bold text-gray-300">Unavailable reason<textarea required maxLength={500} rows={2} value={unavailableReason} onChange={(event) => setUnavailableReason(event.target.value)} placeholder="Out of stock; no suitable option on the shelf." className="mt-1 w-full rounded-lg border border-white/15 bg-[#141414] px-3 py-2 text-base font-normal text-white outline-none focus:border-red-400" /></label>
              <button type="submit" disabled={busy} className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-red-400/50 px-4 text-sm font-bold text-red-200 disabled:opacity-50"><X className="h-4 w-4" aria-hidden="true" />Confirm unavailable / refund</button>
            </form>
          )}
        </div>
      )}
    </article>
  );
};

const PurchasePanel = ({ payload, busy, onMutate }: { payload: ShopOrderPayload; busy: boolean; onMutate: Mutate }) => {
  const { order, items } = payload;
  const [storeTax, setStoreTax] = useState('0.00');
  const [deposit, setDeposit] = useState('0.00');
  const [receiptTotal, setReceiptTotal] = useState('');
  const actualTotal = useMemo(() => items.reduce((sum, item) => sum + actualUnitPrice(item) * item.quantity, 0), [items]);
  const allResolved = items.length > 0 && items.every((item) => resolvedStatuses.has(item.status));
  const expectedReceipt = Math.round((actualTotal + Number(storeTax || 0) + Number(deposit || 0)) * 100) / 100;

  useEffect(() => {
    setStoreTax('0.00');
    setDeposit('0.00');
    setReceiptTotal('');
  }, [order.id]);

  const recordPurchase = async () => {
    await onMutate('purchase', {
      store_tax: storeTax,
      deposit,
      receipt_total: receiptTotal,
    }, 'Store purchase recorded as a receipt only. No payment or reimbursement was executed.');
  };

  if (order.purchase_status === 'recorded_only') {
    return (
      <section className="rounded-2xl border border-[#00d9a3]/25 bg-[#141414] p-5" aria-labelledby="receipt-record-title">
        <div className="flex items-center gap-2">
          <PackageCheck className="h-6 w-6 text-[#00d9a3]" aria-hidden="true" />
          <h2 id="receipt-record-title" className="text-xl font-extrabold text-white">Receipt recorded</h2>
        </div>
        <dl className="mt-5 space-y-3 text-sm">
          <div className="flex justify-between gap-4"><dt className="text-gray-400">Actual items</dt><dd className="font-bold text-white">{money(order.actual_item_total)}</dd></div>
          <div className="flex justify-between gap-4"><dt className="text-gray-400">Store tax</dt><dd className="font-bold text-white">{money(order.store_tax)}</dd></div>
          <div className="flex justify-between gap-4"><dt className="text-gray-400">Deposits</dt><dd className="font-bold text-white">{money(order.deposit)}</dd></div>
          <div className="flex justify-between gap-4 border-t border-white/10 pt-3 text-lg"><dt className="font-extrabold text-white">Receipt total</dt><dd className="font-extrabold text-[#00d9a3]">{money(order.receipt_total)}</dd></div>
        </dl>
        <p className="mt-4 text-xs leading-5 text-gray-400">Record only. No customer charge, driver card transaction, reimbursement, or payout was executed.</p>
        {order.status === 'purchased' && (
          <button type="button" onClick={() => onMutate('start-delivery', {}, 'Delivery started.')} disabled={busy} className="mt-5 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-[#00d9a3] px-4 text-sm font-extrabold text-[#07110e] disabled:opacity-50"><Truck className="h-5 w-5" aria-hidden="true" />Start delivery</button>
        )}
        {order.status === 'out_for_delivery' && (
          <button type="button" onClick={() => onMutate('deliver', {}, 'Order marked delivered.')} disabled={busy} className="mt-5 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-[#00d9a3] px-4 text-sm font-extrabold text-[#07110e] disabled:opacity-50"><CheckCircle2 className="h-5 w-5" aria-hidden="true" />Mark delivered</button>
        )}
        {order.status === 'delivered' && <p className="mt-5 rounded-lg bg-[#00d9a3]/10 p-3 text-center text-sm font-bold text-[#00d9a3]">Managed-test order complete</p>}
      </section>
    );
  }

  return (
    <section className="rounded-2xl border border-white/10 bg-[#141414] p-5" aria-labelledby="purchase-review-title">
      <p className="text-xs font-bold uppercase tracking-[0.14em] text-[#00d9a3]">Receipt reconciliation</p>
      <h2 id="purchase-review-title" className="mt-2 text-xl font-extrabold text-white">Record store purchase</h2>
      <p className="mt-2 text-sm leading-6 text-gray-400">Resolve every item first. The receipt must equal actual items plus store tax and deposits.</p>
      <dl className="mt-5 space-y-3 text-sm">
        <div className="flex justify-between gap-4"><dt className="text-gray-400">Actual items</dt><dd className="font-bold text-white">{money(actualTotal)}</dd></div>
        <div className="flex justify-between gap-4"><dt className="text-gray-400">Expected receipt</dt><dd className="font-bold text-[#00d9a3]">{money(expectedReceipt)}</dd></div>
      </dl>
      {!allResolved && <p className="mt-4 rounded-lg border border-amber-400/20 bg-amber-400/5 p-3 text-xs leading-5 text-amber-100">{items.filter((item) => !resolvedStatuses.has(item.status)).length} item(s) still need picking, a customer replacement decision, or a refund.</p>}
      <form onSubmit={(event) => { event.preventDefault(); recordPurchase(); }} className="mt-5 space-y-3">
        <label className="block text-xs font-bold text-gray-300">Store tax<input required type="number" min="0" max="999999.99" step="0.01" inputMode="decimal" value={storeTax} onChange={(event) => setStoreTax(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-white/15 bg-[#0a0a0a] px-3 text-base font-normal text-white outline-none focus:border-[#00d9a3]" /></label>
        <label className="block text-xs font-bold text-gray-300">Bottle / container deposits<input required type="number" min="0" max="999999.99" step="0.01" inputMode="decimal" value={deposit} onChange={(event) => setDeposit(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-white/15 bg-[#0a0a0a] px-3 text-base font-normal text-white outline-none focus:border-[#00d9a3]" /></label>
        <label className="block text-xs font-bold text-gray-300">Receipt total<input required type="number" min="0" max="999999.99" step="0.01" inputMode="decimal" value={receiptTotal} onChange={(event) => setReceiptTotal(event.target.value)} placeholder={expectedReceipt.toFixed(2)} className="mt-1 min-h-11 w-full rounded-lg border border-white/15 bg-[#0a0a0a] px-3 text-base font-normal text-white outline-none focus:border-[#00d9a3]" /></label>
        <button type="button" onClick={() => setReceiptTotal(expectedReceipt.toFixed(2))} className="min-h-11 w-full rounded-lg border border-white/20 px-3 text-sm font-bold text-white hover:border-[#00d9a3]">Use calculated receipt total</button>
        <button type="submit" disabled={busy || !allResolved || order.status !== 'shopping'} className="min-h-12 w-full rounded-lg bg-[#00d9a3] px-4 text-sm font-extrabold text-[#07110e] disabled:cursor-not-allowed disabled:opacity-40">Record receipt only</button>
      </form>
      <p className="mt-3 text-center text-xs leading-5 text-gray-500">This does not charge the customer or pay the driver.</p>
    </section>
  );
};

export const DriverShoppingPage = () => {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { user, token, loading: authLoading } = useAuth();
  const [lists, setLists] = useState<DriverOrderLists>({ available_orders: [], active_orders: [], managed_test: true });
  const [payload, setPayload] = useState<ShopOrderPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');

  const rawAccountStatus = user?.account_status?.trim().toLowerCase();
  const accountStatus: AccountStatus = user?.is_active === false ||
    (rawAccountStatus !== undefined && rawAccountStatus !== 'active' && rawAccountStatus !== 'activated')
    ? 'deactivated'
    : 'activated';
  const deactivated = accountStatus === 'deactivated';
  const isDriver = user?.role === 'driver';
  const canUse = Boolean(token && isDriver && !deactivated);

  const load = useCallback(async (silent = false) => {
    if (!canUse) {
      setLoading(false);
      return;
    }
    if (silent) setRefreshing(true);
    else setLoading(true);
    try {
      if (id) {
        const next = await shopRequest<ShopOrderPayload>(`/api/shop/orders/${encodeURIComponent(id)}`, { token });
        setPayload(next);
      } else {
        const next = await shopRequest<DriverOrderLists>('/api/shop/driver/orders', { token });
        setLists(next);
      }
      setError('');
    } catch (requestError: any) {
      setError(requestError.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [canUse, id, token]);

  useEffect(() => {
    if (!authLoading) load();
  }, [authLoading, load]);

  useEffect(() => {
    if (!canUse || payload?.order.status === 'delivered') return;
    const timer = window.setInterval(() => load(true), 10000);
    return () => window.clearInterval(timer);
  }, [canUse, load, payload?.order.status]);

  const mutate: Mutate = async (path, body, successMessage) => {
    if (!token || !id || !canUse) return false;
    setBusy(path);
    setError('');
    setNotice('');
    try {
      const next = await shopRequest<ShopOrderPayload>(`/api/shop/orders/${encodeURIComponent(id)}/${path}`, { token, method: 'POST', body });
      setPayload(next);
      setNotice(successMessage);
      return true;
    } catch (requestError: any) {
      setError(requestError.message);
      return false;
    } finally {
      setBusy('');
    }
  };

  const acceptOrder = async (order: ShopOrderSummary) => {
    if (!token || !canUse) return;
    setBusy(order.id);
    setError('');
    setNotice('');
    try {
      await shopRequest<ShopOrderPayload>(`/api/shop/orders/${encodeURIComponent(order.id)}/accept`, { token, method: 'POST', body: {} });
      navigate(`/driver/shopping/${order.id}`);
    } catch (requestError: any) {
      setError(requestError.message);
      await load(true);
    } finally {
      setBusy('');
    }
  };

  const resolvedCount = payload?.items.filter((item) => resolvedStatuses.has(item.status)).length || 0;
  const progress = payload?.items.length ? Math.round((resolvedCount / payload.items.length) * 100) : 0;

  return (
    <main className="min-h-screen bg-[#0a0a0a] text-white" style={{ fontFamily: "Inter, 'Plus Jakarta Sans', sans-serif" }}>
      <header className="border-b border-white/10 bg-[#0a0a0a]/95 px-4 backdrop-blur sm:px-6" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
        <div className="mx-auto flex min-h-16 max-w-7xl flex-wrap items-center justify-between gap-2 py-2">
          <div className="flex min-w-0 items-center gap-4">
            <Link to="/driver" className="text-lg font-extrabold tracking-tight">Boufet <span className="text-[#00d9a3]">Driver</span></Link>
            <span className="hidden text-xs font-bold uppercase tracking-[0.14em] text-gray-500 sm:inline">Shop + Deliver</span>
          </div>
          <div className="flex items-center gap-3">
            {user && <span className={`text-xs font-bold ${deactivated ? 'text-red-300' : 'text-[#00d9a3]'}`}>{deactivated ? 'Deactivated' : 'Activated'}</span>}
            <Link to="/" className="inline-flex min-h-11 items-center text-sm font-bold text-gray-300 hover:text-white">Boufet.com</Link>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
        {user && (
          <DriverAccountStatus
            status={accountStatus}
            driverId={deactivated ? user.id : undefined}
            reason={user.deactivation_reason}
            effectiveAt={user.deactivated_at}
            appealStatus={user.appeal_status}
            managedTestOnly
          />
        )}

        {!authLoading && !token && (
          <section className="mx-auto mt-8 max-w-xl border-y border-white/15 py-10 text-center">
            <ShoppingBasket className="mx-auto h-9 w-9 text-[#00d9a3]" aria-hidden="true" />
            <h1 className="mt-4 text-3xl font-extrabold">Driver sign-in required</h1>
            <p className="mt-3 leading-7 text-gray-400">Shopping orders are visible only to active driver accounts and the assigned shopper.</p>
            <Link to="/login" className="mt-6 inline-flex min-h-12 items-center rounded-lg bg-[#00d9a3] px-6 font-extrabold text-[#07110e]">Sign in</Link>
          </section>
        )}
        {!authLoading && token && !isDriver && (
          <div className="mt-6 rounded-xl border border-red-400/30 bg-red-400/5 p-5 text-red-100" role="alert"><strong>Driver account required.</strong> This workspace cannot be opened with a customer or restaurant account.</div>
        )}
        {deactivated && isDriver && <p className="mt-5 text-sm leading-6 text-gray-400">Shopping orders and all item, purchase, and delivery controls are unavailable while your account is deactivated.</p>}

        {canUse && (
          <>
            <div className="mt-7 flex items-start gap-3 border-l-2 border-[#00d9a3] pl-4 text-sm leading-6 text-gray-300">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#00d9a3]" aria-hidden="true" />
              <p><strong className="text-white">Managed-test workspace.</strong> Fictional catalog and orders only. Accepting or updating these orders sends no live offer and executes no payment, store-card transaction, reimbursement, or payout.</p>
            </div>

            {error && <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-400/30 bg-red-400/5 p-4 text-sm text-red-100" role="alert"><p>{error}</p><button type="button" onClick={() => load()} className="font-bold underline">Try again</button></div>}
            {notice && <div className="mt-5 flex items-start gap-2 rounded-xl border border-[#00d9a3]/30 bg-[#00d9a3]/5 p-4 text-sm text-[#b9f9e7]" role="status"><CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#00d9a3]" aria-hidden="true" />{notice}</div>}

            {!id && (
              <>
                <div className="mt-8 flex flex-wrap items-end justify-between gap-4 border-b border-white/10 pb-6">
                  <div>
                    <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#00d9a3]">Shopping queue</p>
                    <h1 className="mt-2 text-3xl font-extrabold tracking-[-0.035em] sm:text-4xl">Shop. Confirm. Deliver.</h1>
                    <p className="mt-3 max-w-2xl text-sm leading-6 text-gray-400">Accept a managed-test list, record shelf prices, resolve substitutions with the customer, and reconcile the receipt before delivery.</p>
                  </div>
                  <button type="button" onClick={() => load(true)} disabled={refreshing} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-white/20 px-4 text-sm font-bold hover:border-[#00d9a3] disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />{refreshing ? 'Refreshing…' : 'Refresh queue'}</button>
                </div>

                {loading ? <p className="py-20 text-center text-gray-400" role="status">Loading shopping orders…</p> : (
                  <div className="mt-7 grid gap-7 lg:grid-cols-2">
                    <section className="rounded-2xl border border-white/10 bg-[#141414] p-5 sm:p-6" aria-labelledby="available-shopping-title">
                      <div className="flex items-center justify-between gap-4 pb-5">
                        <div><p className="text-xs font-bold uppercase tracking-[0.14em] text-[#00d9a3]">Unassigned</p><h2 id="available-shopping-title" className="mt-1 text-2xl font-extrabold">Available orders</h2></div>
                        <span className="text-3xl font-extrabold text-white">{lists.available_orders.length}</span>
                      </div>
                      {lists.available_orders.length === 0 ? <p className="border-t border-white/10 py-10 text-center text-sm text-gray-500">No managed-test orders are waiting for a shopper.</p> : lists.available_orders.map((order) => <DriverOrderCard key={order.id} order={order} available busy={busy === order.id} onAccept={acceptOrder} />)}
                    </section>
                    <section className="rounded-2xl border border-white/10 bg-[#141414] p-5 sm:p-6" aria-labelledby="active-shopping-title">
                      <div className="flex items-center justify-between gap-4 pb-5">
                        <div><p className="text-xs font-bold uppercase tracking-[0.14em] text-[#00d9a3]">Assigned to you</p><h2 id="active-shopping-title" className="mt-1 text-2xl font-extrabold">Active shopping</h2></div>
                        <span className="text-3xl font-extrabold text-white">{lists.active_orders.length}</span>
                      </div>
                      {lists.active_orders.length === 0 ? <p className="border-t border-white/10 py-10 text-center text-sm text-gray-500">You have no active managed-test shopping orders.</p> : lists.active_orders.map((order) => <DriverOrderCard key={order.id} order={order} busy={false} onAccept={acceptOrder} />)}
                    </section>
                  </div>
                )}
              </>
            )}

            {id && (
              <>
                <div className="mt-7 flex flex-wrap items-center justify-between gap-3">
                  <Link to="/driver/shopping" className="inline-flex min-h-11 items-center gap-2 text-sm font-bold text-[#00d9a3] hover:underline"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Shopping queue</Link>
                  <button type="button" onClick={() => load(true)} disabled={refreshing} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-white/20 px-4 text-sm font-bold hover:border-[#00d9a3] disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />{refreshing ? 'Refreshing…' : 'Refresh order'}</button>
                </div>
                {loading ? <p className="py-20 text-center text-gray-400" role="status">Loading shopping workspace…</p> : payload && (
                  <>
                    <section className="mt-3 border-y border-white/10 py-6">
                      <div className="flex flex-col justify-between gap-5 md:flex-row md:items-start">
                        <div>
                          <p className="text-xs font-bold uppercase tracking-[0.15em] text-[#00d9a3]">{orderStatusLabels[payload.order.status]}</p>
                          <h1 className="mt-2 text-3xl font-extrabold tracking-[-0.035em]">{payload.order.store_name}</h1>
                          <p className="mt-2 flex items-center gap-2 text-sm text-gray-400"><Store className="h-4 w-4 text-[#00d9a3]" aria-hidden="true" />{payload.order.store_address}</p>
                          <p className="mt-2 text-sm text-gray-300">Customer: <strong className="text-white">{payload.order.customer_first_name} {payload.order.customer_last_name || ''}</strong></p>
                        </div>
                        <div className="md:text-right">
                          <p className="text-3xl font-extrabold text-white">{resolvedCount}/{payload.items.length}</p>
                          <p className="mt-1 text-xs uppercase tracking-[0.12em] text-gray-500">line items resolved</p>
                        </div>
                      </div>
                      <div className="mt-5 h-2 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-label="Shopping progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}><div className="h-full bg-[#00d9a3] transition-[width] duration-300" style={{ width: `${progress}%` }} /></div>
                    </section>

                    <div className="mt-7 grid gap-7 lg:grid-cols-[minmax(0,1fr)_360px]">
                      <section className="rounded-2xl border border-white/10 bg-[#141414] p-5 sm:p-6" aria-labelledby="pick-list-title">
                        <div className="pb-5">
                          <p className="text-xs font-bold uppercase tracking-[0.14em] text-[#00d9a3]">Shelf-by-shelf</p>
                          <h2 id="pick-list-title" className="mt-1 text-2xl font-extrabold">Pick list</h2>
                        </div>
                        {payload.items.map((item) => <DriverShoppingItem key={item.id} item={item} canShop={payload.order.status === 'shopping'} busy={Boolean(busy)} onMutate={mutate} />)}
                      </section>
                      <aside className="space-y-6 lg:sticky lg:top-5 lg:h-fit">
                        <PurchasePanel payload={payload} busy={Boolean(busy)} onMutate={mutate} />
                        <section className="rounded-2xl border border-white/10 bg-[#141414] p-5" aria-labelledby="driver-delivery-title">
                          <h2 id="driver-delivery-title" className="flex items-center gap-2 text-xl font-extrabold"><MapPin className="h-5 w-5 text-[#00d9a3]" aria-hidden="true" />Delivery</h2>
                          <p className="mt-4 whitespace-pre-wrap break-words text-sm leading-6 text-gray-200">{payload.order.delivery_address}</p>
                          {payload.order.delivery_instructions && <p className="mt-3 border-t border-white/10 pt-3 text-sm leading-6 text-gray-400"><strong className="text-white">Instructions:</strong> {payload.order.delivery_instructions}</p>}
                        </section>
                      </aside>
                    </div>
                  </>
                )}
              </>
            )}
          </>
        )}
      </div>
    </main>
  );
};
