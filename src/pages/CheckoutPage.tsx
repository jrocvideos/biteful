import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { MapPin, CreditCard, Clock, ChevronRight, Minus, Plus, Trash2, Tag, Bike } from 'lucide-react';
import { CartItem } from '../types';
import { useAuth } from '../lib/auth';
const sf = (n:any) => { const v=Number(n); return isNaN(v)?"0.00":v.toFixed(2); };

interface CheckoutPageProps {
  items: CartItem[];
  total: number;
  onUpdateQuantity: (menuItemId: string, restaurantId: string, quantity: number) => void;
  onRemove: (menuItemId: string, restaurantId: string) => void;
  onClearCart: () => void;
}

type QuoteLine = { key: string; label: string; amount: number; kind: 'fee' | 'tax' | 'tip' | 'discount' };
type Quote = {
  province: string; region: string; subtotal: number; lines: QuoteLine[]; total: number; tip: number;
  options: Record<'asap' | 'standard' | 'schedule', { fee: number; label: string | null }>;
  promo_applied: string | null; promo_error: string | null;
};

const API_BASE: string = (import.meta as any).env.VITE_API_URL || 'https://api.boufet.com';

export const CheckoutPage = ({ items, total, onUpdateQuantity, onRemove, onClearCart }: CheckoutPageProps) => {
  const navigate = useNavigate();
  const { token, user } = useAuth();
  const [step, setStep] = useState<'cart' | 'delivery' | 'payment'>('cart');
  const [address, setAddress] = useState('');
  const [apt, setApt] = useState('');
  const [allergies, setAllergies] = useState('');
  const [orderNote, setOrderNote] = useState('');
  const [deliveryTime, setDeliveryTime] = useState<'asap' | 'standard' | 'schedule'>('asap');
  const [scheduledTime, setScheduledTime] = useState('');
  const [tip, setTip] = useState(0.15);
  const [promoCode, setPromoCode] = useState('');
  const [appliedPromo, setAppliedPromo] = useState('');
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<'card' | 'apple' | 'google'>('card');
  const [loading, setLoading] = useState(false);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [ageVerified, setAgeVerified] = useState(false);
  const [showAgeGate, setShowAgeGate] = useState(false);

  useEffect(() => {
    if (!user || !token) {
      navigate('/login');
    }
  }, [user, token]);

  const subtotal = total;
  const hasSmoke2Snack = items.some(item => item.restaurantName === 'Smoke2Snack');
  const tipAmount = Math.round(subtotal * tip * 100) / 100;
  const quoteRestaurantId = items[0]?.restaurantId || '';
  // One restaurant per order. Old carts may still hold several, so say so instead of failing at the end.
  const cartRestaurants = Array.from(new Map(items.map(i => [i.restaurantId, i.restaurantName])).entries());

  // Real ordering opens per province only after the driver-pay rule there is professionally approved.
  const [ordering, setOrdering] = useState<{ open: boolean; province: string } | null>(null);
  useEffect(() => {
    fetch(`${API_BASE}/api/ordering-status?province=BC`).then(r => (r.ok ? r.json() : null)).then(d => { if (d && typeof d.open === 'boolean') setOrdering(d); }).catch(() => {});
  }, []);
  const orderingClosed = ordering?.open === false;

  // All prices come from the server (per province). This page only shows them.
  useEffect(() => {
    if (!quoteRestaurantId || subtotal <= 0) { setQuote(null); return; }
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      const qs = new URLSearchParams({
        restaurant_id: quoteRestaurantId, subtotal: String(subtotal), delivery_time: deliveryTime,
        tip: String(tipAmount), promo: appliedPromo,
      });
      fetch(`${API_BASE}/api/pricing/quote?${qs}`, { signal: ctrl.signal })
        .then(async r => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`); return d; })
        .then((d: Quote) => { setQuote(d); setQuoteError(null); })
        .catch(e => { if (e.name !== 'AbortError') { setQuote(null); setQuoteError(e.message || "Couldn't load prices"); } });
    }, 250);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [quoteRestaurantId, subtotal, deliveryTime, tipAmount, appliedPromo]);

  const finalTotal = quote?.total ?? 0;
  const optionFee = (k: 'asap' | 'standard' | 'schedule') => quote?.options?.[k]?.fee ?? 0;

  const restaurantGroups = items.reduce((acc, item) => {
    if (!acc[item.restaurantId]) acc[item.restaurantId] = [];
    acc[item.restaurantId].push(item);
    return acc;
  }, {} as Record<string, CartItem[]>);


  const handlePlaceOrder = async () => {
    setLoading(true);
    setOrderError(null);
    try {
      // One restaurant per order (first restaurant in the cart)
      const restaurantId = Object.keys(restaurantGroups)[0];
      const orderItems = items.map(item => ({
        menu_item_id: item.id,
        name: item.name,
        quantity: item.quantity,
        unit_price: item.price,
      }));

      const res = await fetch(`${API_BASE}/api/orders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          restaurant_id: restaurantId,
          items: orderItems,
          tip: tipAmount,
          promo_code: appliedPromo || undefined,
          customer_address: address + (apt ? `, ${apt}` : ''),
          delivery_type: deliveryTime,
          customer_name: user?.first_name || user?.email || 'Customer',
          special_instructions: orderNote.trim() || undefined,
          allergies: allergies.trim() || undefined,
        }),
      });

      // Read the reply once, as text, so a non-JSON error page can't crash us
      const raw = await res.text();
      let data: any = null;
      try { data = raw ? JSON.parse(raw) : null; } catch { data = null; }

      if (!res.ok && ['JURISDICTION_REVIEW_REQUIRED', 'EXTERNAL_SIDE_EFFECTS_DISABLED'].includes(data?.code)) {
        setOrdering({ open: false, province: 'BC' });
        setOrderError("Ordering isn't open yet. Your cart is saved, and you have not been charged.");
        return;
      }
      if (!res.ok) {
        const reason = data?.error || data?.message || raw.slice(0, 200) || `HTTP ${res.status}`;
        console.error('[checkout] order rejected', res.status, reason);
        setOrderError(`We couldn't place your order (${res.status}): ${reason}. You have not been charged. Please try again.`);
        return; // stay on checkout, cart untouched
      }

      // Only ever use a real ID from the server — never invent one
      const orderId = data?.id || data?.order_id;
      if (!orderId) {
        console.error('[checkout] server replied without an order id', data);
        setOrderError("Your order couldn't be confirmed. You have not been charged. Please try again.");
        return;
      }

      localStorage.setItem(`biteful-order-${orderId}`, JSON.stringify({
        subtotal, tip: tipAmount, total: data?.total ?? finalTotal, lines: data?.lines || quote?.lines || [], items: orderItems,
        // older field names, kept for the order-tracking page
        ...(() => {
          const ls: QuoteLine[] = data?.lines || quote?.lines || [];
          const amt = (k: string) => ls.filter(l => l.key === k).reduce((a, l) => a + l.amount, 0);
          return { deliveryFee: amt('delivery_fee'), asapFee: amt('timing_fee'), adminFee: amt('service_fee') + amt('small_order_fee'), serviceFee: 0,
                   tax: ls.filter(l => l.kind === 'tax').reduce((a, l) => a + l.amount, 0) };
        })(),
      }));

      // Tell the backend payment is done, which pushes the order to the KDS.
      // NOTE: no card is actually charged yet; see launch notes.
      const confirm = await fetch(`${API_BASE}/api/orders/${orderId}/confirm-payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      if (!confirm.ok) {
        console.error('[checkout] confirm-payment failed', confirm.status, await confirm.text());
      }

      onClearCart();
      navigate(`/order/${orderId}`);
    } catch (err) {
      console.error('[checkout] network error', err);
      setOrderError("We couldn't reach Boufet. Check your connection and try again. You have not been charged.");
    } finally {
      setLoading(false);
    }
  };

  if (items.length === 0 && step === 'cart') {
    return (
      <div className="min-h-screen pt-24 pb-12 bg-background flex items-center justify-center">
        <div className="text-center">
          <Bike className="w-16 h-16 text-muted-foreground mx-auto mb-4" />
          <h2 className="text-2xl font-bold mb-2">Your cart is empty</h2>
          <p className="text-muted-foreground mb-6">Add some delicious items to get started</p>
          <button onClick={() => navigate('/restaurants')} className="px-6 py-3 bg-primary text-primary-foreground rounded-xl font-medium">Browse Restaurants</button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen pt-24 pb-12 bg-background">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center gap-1 sm:gap-4 mb-8">
          {['Cart', 'Delivery', 'Payment'].map((s, i) => {
            const steps = ['cart', 'delivery', 'payment'];
            const isActive = steps[i] === step;
            const isDone = steps.indexOf(step) > i;
            return (
              <div key={s} className="flex items-center gap-1 sm:gap-2">
                <div className={`w-7 h-7 sm:w-8 sm:h-8 flex-shrink-0 rounded-full flex items-center justify-center text-xs sm:text-sm font-bold ${isActive ? 'bg-primary text-primary-foreground' : isDone ? 'bg-green-500 text-white' : 'bg-muted text-muted-foreground'}`}>{isDone ? '✓' : i + 1}</div>
                <span className={`text-xs sm:text-sm font-medium ${isActive ? 'text-foreground' : 'text-muted-foreground'}`}>{s}</span>
                {i < 2 && <ChevronRight className="w-4 h-4 text-muted-foreground" />}
              </div>
            );
          })}
        </div>

        <div className="grid lg:grid-cols-5 gap-8">
          <div className="lg:col-span-3 space-y-6">
            {step === 'cart' && (
              <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
                <h1 className="text-2xl font-bold mb-6">Your Cart</h1>
                {Object.entries(restaurantGroups).map(([restaurantId, groupItems]) => (
                  <div key={restaurantId} className="bg-card rounded-2xl border border-border p-4 sm:p-6 mb-4">
                    <h3 className="font-bold text-lg mb-4">{groupItems[0].restaurantName}</h3>
                    <div className="space-y-4">
                      {groupItems.map((item) => (
                        <div key={`${item.id}-${item.restaurantId}`} className="flex flex-wrap items-center gap-3 sm:gap-4">
                          <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-xl bg-muted overflow-hidden flex-shrink-0">
                            <img src={item.image} alt={item.name} className="w-full h-full object-cover" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <h4 className="font-semibold truncate">{item.name}</h4>
                            <p className="text-sm text-muted-foreground">${sf(item.price)} each</p>
                          </div>
                          <div className="order-last w-full flex items-center justify-end gap-3 sm:order-none sm:w-auto">
                            <button type="button" aria-label={`Decrease ${item.name} quantity`} onClick={() => onUpdateQuantity(item.id, item.restaurantId, item.quantity - 1)} className="w-11 h-11 sm:w-9 sm:h-9 rounded-full border border-border flex items-center justify-center hover:bg-muted"><Minus className="w-4 h-4" /></button>
                            <span className="w-8 text-center font-semibold">{item.quantity}</span>
                            <button type="button" aria-label={`Increase ${item.name} quantity`} onClick={() => onUpdateQuantity(item.id, item.restaurantId, item.quantity + 1)} className="w-11 h-11 sm:w-9 sm:h-9 rounded-full border border-border flex items-center justify-center hover:bg-muted"><Plus className="w-4 h-4" /></button>
                          </div>
                          <div className="text-right min-w-[64px] sm:min-w-[80px]">
                            <p className="font-bold">${sf((item.price * item.quantity))}</p>
                            <button type="button" aria-label={`Remove ${item.name} from cart`} onClick={() => onRemove(item.id, item.restaurantId)} className="inline-flex h-11 w-11 items-center justify-center text-red-500 hover:text-red-600"><Trash2 className="w-4 h-4" /></button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
                {orderingClosed && (
                  <div className="rounded-xl border border-primary/30 bg-primary/5 p-4">
                    <p className="font-semibold">Ordering opens soon in {ordering?.province || 'BC'}.</p>
                    <p className="text-sm text-muted-foreground mt-1">We're finishing the approval of fair pay for our drivers before taking real orders. Browse menus and keep your cart: it will be here when we open.</p>
                  </div>
                )}
                {cartRestaurants.length > 1 && (
                  <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-900">
                    <p className="font-semibold mb-2">One restaurant per order. Your cart has items from {cartRestaurants.length} restaurants.</p>
                    <div className="flex flex-wrap gap-2">
                      {cartRestaurants.map(([rid, rname]) => (
                        <button key={rid} type="button" onClick={() => items.filter(i => i.restaurantId !== rid).forEach(i => onRemove(i.id, i.restaurantId))}
                          className="min-h-11 rounded-lg bg-white border border-amber-300 px-3 text-sm font-semibold">Keep only {rname || 'this restaurant'}</button>
                      ))}
                    </div>
                  </div>
                )}
                <button
                  disabled={cartRestaurants.length > 1 || subtotal <= 0 || orderingClosed}
                  onClick={() => { if (hasSmoke2Snack && !ageVerified) { setShowAgeGate(true); } else { setStep('delivery'); } }}
                  className="w-full py-4 bg-primary text-primary-foreground rounded-xl font-bold text-lg hover:bg-primary/90 transition-colors disabled:opacity-50"
                >Proceed to Delivery →</button>
              </motion.div>
            )}

            {step === 'delivery' && (
              <motion.div initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }}>
                <h1 className="text-2xl font-bold mb-6">Delivery Details</h1>
                <div className="bg-card rounded-2xl border border-border p-6 space-y-6">
                  <div>
                    <label className="block text-sm font-semibold mb-2">Delivery Address</label>
                    <div className="relative">
                      <MapPin className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-muted-foreground" />
                      <input type="text" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Enter your street address" className="w-full pl-10 pr-4 py-3 rounded-xl bg-muted border border-border focus:outline-none focus:ring-2 focus:ring-primary/50" />
                    </div>
                    <input type="text" value={apt} onChange={(e) => setApt(e.target.value)} placeholder="Apt, suite, floor (optional)" className="w-full mt-3 px-4 py-3 rounded-xl bg-muted border border-border focus:outline-none focus:ring-2 focus:ring-primary/50" />
                    <label className="block mt-4 text-sm font-semibold">Food allergies? <span className="font-normal text-muted-foreground">(the kitchen must confirm they've read this)</span></label>
                    <input type="text" value={allergies} onChange={(e) => setAllergies(e.target.value)} maxLength={300} placeholder="e.g. peanuts, shellfish (leave blank if none)" className="w-full mt-1 px-4 py-3 rounded-xl bg-muted border border-border focus:outline-none focus:ring-2 focus:ring-primary/50" />
                    <input type="text" value={orderNote} onChange={(e) => setOrderNote(e.target.value)} maxLength={300} placeholder="Note for the kitchen (optional)" className="w-full mt-3 px-4 py-3 rounded-xl bg-muted border border-border focus:outline-none focus:ring-2 focus:ring-primary/50" />
                  </div>
                  <div>
                    <label className="block text-sm font-semibold mb-3">Delivery Time</label>
                    <div className="grid grid-cols-3 gap-3">
                      <button onClick={() => setDeliveryTime('asap')} className={`p-4 rounded-xl border-2 text-center transition-colors ${deliveryTime === 'asap' ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted'}`}>
                        <Clock className="w-6 h-6 mx-auto mb-2 text-primary" />
                        <p className="font-semibold">ASAP</p>
                        <p className="text-xs text-muted-foreground">~25–35 min</p>
                        <p className="text-xs font-semibold text-primary mt-1">{optionFee('asap') > 0 ? `+$${sf(optionFee('asap'))}` : 'No extra fee'}</p>
                        {quote?.options?.asap?.label && <p className="text-[10px] text-orange-500 mt-0.5">{quote.options.asap.label}</p>}
                      </button>
                      <button onClick={() => setDeliveryTime('standard')} className={`p-4 rounded-xl border-2 text-center transition-colors ${deliveryTime === 'standard' ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted'}`}>
                        <Clock className="w-6 h-6 mx-auto mb-2 text-primary" />
                        <p className="font-semibold">Standard</p>
                        <p className="text-xs text-muted-foreground">~45–60 min</p>
                        <p className="text-xs font-semibold text-primary mt-1">+${sf(optionFee('standard'))}</p>
                        <p className="text-[10px] text-muted-foreground mt-0.5">Shared delivery</p>
                      </button>
                      <button onClick={() => setDeliveryTime('schedule')} className={`p-4 rounded-xl border-2 text-center transition-colors ${deliveryTime === 'schedule' ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted'}`}>
                        <Clock className="w-6 h-6 mx-auto mb-2 text-primary" />
                        <p className="font-semibold">Schedule</p>
                        <p className="text-xs text-muted-foreground">Pick a time</p>
                      </button>
                    </div>
                    {deliveryTime === 'schedule' && <input type="datetime-local" value={scheduledTime} onChange={(e) => setScheduledTime(e.target.value)} className="w-full mt-3 px-4 py-3 rounded-xl bg-muted border border-border focus:outline-none focus:ring-2 focus:ring-primary/50" />}
                  </div>
                  <div>
                    <label className="block text-sm font-semibold mb-1">Driver Tip</label>
                    <p className="text-xs text-muted-foreground mb-3">100% goes directly to your driver</p>
                    <div className="grid grid-cols-4 gap-2">
                      {[0.10, 0.15, 0.20, 0.25].map((t) => (
                        <button key={t} onClick={() => setTip(t)} className={`py-2 rounded-xl text-sm font-medium border transition-colors ${tip === t ? 'bg-primary text-primary-foreground border-primary' : 'bg-muted border-border hover:bg-muted/80'}`}>
                          {Math.round(t * 100)}%
                        </button>
                      ))}
                    </div>
                    <p className="text-xs text-muted-foreground mt-2">Tip: ${sf(tipAmount)}</p>
                  </div>
                </div>
                <div className="flex gap-3 mt-6">
                  <button onClick={() => setStep('cart')} className="flex-1 py-3 border border-border rounded-xl font-medium hover:bg-muted">← Back</button>
                  <button onClick={() => setStep('payment')} disabled={!address} className="flex-1 py-3 bg-primary text-primary-foreground rounded-xl font-bold hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed">Continue to Payment →</button>
                </div>
              </motion.div>
            )}

            {step === 'payment' && (
              <motion.div initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }}>
                <h1 className="text-2xl font-bold mb-6">Payment</h1>
                <div className="bg-card rounded-2xl border border-border p-6 space-y-6">
                  <div className="grid grid-cols-3 gap-3">
                    {[{ id: 'card', icon: CreditCard, label: 'Card' }, { id: 'apple', icon: CreditCard, label: 'Apple Pay' }, { id: 'google', icon: CreditCard, label: 'Google Pay' }].map((m) => (
                      <button key={m.id} onClick={() => setPaymentMethod(m.id as any)} className={`p-4 rounded-xl border-2 text-center transition-colors ${paymentMethod === m.id ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted'}`}>
                        <m.icon className="w-6 h-6 mx-auto mb-2 text-primary" />
                        <p className="font-semibold text-sm">{m.label}</p>
                      </button>
                    ))}
                  </div>
                  {paymentMethod === 'card' && (
                    <div className="space-y-4">
                      <div>
                        <label className="block text-sm font-semibold mb-2">Card Number</label>
                        <input type="text" placeholder="1234 5678 9012 3456" className="w-full px-4 py-3 rounded-xl bg-muted border border-border focus:outline-none focus:ring-2 focus:ring-primary/50" />
                      </div>
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <label className="block text-sm font-semibold mb-2">Expiry</label>
                          <input type="text" placeholder="MM/YY" className="w-full px-4 py-3 rounded-xl bg-muted border border-border focus:outline-none focus:ring-2 focus:ring-primary/50" />
                        </div>
                        <div>
                          <label className="block text-sm font-semibold mb-2">CVC</label>
                          <input type="text" placeholder="123" className="w-full px-4 py-3 rounded-xl bg-muted border border-border focus:outline-none focus:ring-2 focus:ring-primary/50" />
                        </div>
                      </div>
                    </div>
                  )}
                  <div className="p-3 bg-yellow-500/10 border border-yellow-500/30 rounded-xl">
                    <p className="text-sm text-yellow-700">Test mode: cards are not charged yet. Online payment is being connected.</p>
                  </div>
                </div>
                {orderError && (
                  <div role="alert" className="mt-6 p-4 rounded-xl border border-red-500/40 bg-red-500/10 text-sm text-red-600">
                    {orderError}
                  </div>
                )}
                <div className="flex gap-3 mt-6">
                  <button onClick={() => setStep('delivery')} className="flex-1 py-3 border border-border rounded-xl font-medium hover:bg-muted">← Back</button>
                  <button onClick={handlePlaceOrder} disabled={loading || !quote} className="flex-1 py-4 bg-primary text-primary-foreground rounded-xl font-bold text-lg hover:bg-primary/90 transition-colors disabled:opacity-70">
                    {loading ? 'Placing Order...' : `Place Order • $${sf(finalTotal)}`}
                  </button>
                </div>
              </motion.div>
            )}
          </div>

          <div className="lg:col-span-2">
            <div className="sticky top-28 bg-card rounded-2xl border border-border p-6">
              <h3 className="font-bold text-lg mb-4">Order Summary</h3>
              <div className="mb-4">
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <Tag className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                    <input type="text" value={promoCode} onChange={(e) => setPromoCode(e.target.value)} placeholder="Promo code" className="w-full pl-9 pr-3 py-2 rounded-lg bg-muted border border-border text-sm focus:outline-none focus:ring-2 focus:ring-primary/50" />
                  </div>
                  <button onClick={() => setAppliedPromo(promoCode.trim().toUpperCase())} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium">Apply</button>
                </div>
                {quote?.promo_applied && <p className="text-xs text-green-600 mt-1">✓ {quote.promo_applied} applied</p>}
                {appliedPromo && quote?.promo_error && <p className="text-xs text-red-500 mt-1">{quote.promo_error}</p>}
              </div>
              <div className="space-y-3 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Item Subtotal</span>
                  <span>${sf(subtotal)}</span>
                </div>
                {(quote?.lines || []).map(l => (
                  <div key={l.key} className={`flex justify-between ${l.kind === 'discount' ? 'text-green-600' : ''}`}>
                    <span className={l.kind === 'discount' ? '' : 'text-muted-foreground'}>{l.label}</span>
                    <span className={l.kind === 'fee' ? 'font-medium' : ''}>{l.amount < 0 ? `-$${sf(-l.amount)}` : `$${sf(l.amount)}`}</span>
                  </div>
                ))}
                {!quote && !quoteError && subtotal > 0 && <p className="text-xs text-muted-foreground">Calculating fees…</p>}
                {quoteError && <p className="text-xs text-red-500">{quoteError}</p>}
                <div className="border-t border-border pt-3 flex justify-between font-bold text-lg">
                  <span>Total</span>
                  <span>{quote ? `$${sf(finalTotal)}` : '—'}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      {/* Age Verification Modal */}
      {showAgeGate && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-card rounded-3xl p-8 max-w-sm w-full shadow-2xl border border-border">
            <div className="text-center mb-6">
              <div className="w-16 h-16 bg-primary/10 rounded-2xl flex items-center justify-center mx-auto mb-4">
                <span className="text-3xl">🔞</span>
              </div>
              <h2 className="text-2xl font-bold mb-2">Age Verification</h2>
              <p className="text-muted-foreground text-sm">Your cart contains products from Smoke2Snack. You must be 19 or older to purchase vape and tobacco products in BC.</p>
            </div>
            <div className="space-y-3">
              <button
                onClick={() => { setAgeVerified(true); setShowAgeGate(false); setStep('delivery'); }}
                className="w-full py-4 bg-primary text-primary-foreground rounded-xl font-bold hover:bg-primary/90 transition-colors"
              >
                ✓ I am 19 or older
              </button>
              <button
                onClick={() => setShowAgeGate(false)}
                className="w-full py-3 border border-border rounded-xl font-medium hover:bg-muted transition-colors text-sm"
              >
                Cancel
              </button>
            </div>
            <p className="text-center text-xs text-muted-foreground mt-4">By confirming, you agree that you are of legal age. False confirmation may result in order cancellation.</p>
          </div>
        </div>
      )}
    </div>
  );
};
