import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  Check,
  ChevronDown,
  MapPin,
  Minus,
  Plus,
  Search,
  ShoppingBasket,
  Store,
  X,
} from 'lucide-react';
import { useAuth } from '../lib/auth';
import {
  money,
  shopRequest,
  type CreateShopOrderInput,
  type ShopCatalogItem,
  type ShopOrderPayload,
  type ShopStore,
  type SubstitutionPreference,
} from '../lib/shopApi';

interface CartEntry {
  item: ShopCatalogItem;
  quantity: number;
  preference: SubstitutionPreference;
  preferredReplacement: string;
  note: string;
  editorOpen: boolean;
}

const substitutionOptions: Array<{ value: SubstitutionPreference; title: string; description: string }> = [
  { value: 'best_match', title: 'Best match', description: 'The driver proposes a replacement and you approve or reject it.' },
  { value: 'specific', title: 'Choose my replacement', description: 'Tell the driver exactly which replacement you prefer.' },
  { value: 'refund', title: 'Refund this item', description: 'Do not replace it. Remove it from the actual purchase total.' },
];

export const ShopDeliverPage = () => {
  const navigate = useNavigate();
  const { token } = useAuth();
  const [stores, setStores] = useState<ShopStore[]>([]);
  const [storeId, setStoreId] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('All');
  const [cart, setCart] = useState<Record<string, CartEntry>>({});
  const [address, setAddress] = useState('');
  const [instructions, setInstructions] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    shopRequest<{ stores: ShopStore[] }>('/api/shop/stores')
      .then((data) => {
        setStores(data.stores);
        setStoreId((current) => current || data.stores[0]?.id || '');
      })
      .catch((error) => setLoadError(error.message))
      .finally(() => setLoading(false));
  }, []);

  const store = stores.find((candidate) => candidate.id === storeId) || null;
  const entries = Object.values(cart);
  const itemCount = entries.reduce((sum, entry) => sum + entry.quantity, 0);
  const estimatedTotal = entries.reduce((sum, entry) => sum + Number(entry.item.estimated_unit_price) * entry.quantity, 0);
  const categories = useMemo(() => ['All', ...new Set(store?.catalog_items.map((item) => item.category) || [])], [store]);
  const visibleItems = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (store?.catalog_items || []).filter((item) => {
      const matchesCategory = category === 'All' || item.category === category;
      const matchesQuery = !needle || `${item.name} ${item.brand || ''} ${item.unit_size}`.toLowerCase().includes(needle);
      return matchesCategory && matchesQuery;
    });
  }, [store, query, category]);

  const updateEntry = (id: string, update: Partial<CartEntry>) => {
    setCart((current) => ({ ...current, [id]: { ...current[id], ...update } }));
  };

  const addItem = (item: ShopCatalogItem) => {
    setSubmitError('');
    setCart((current) => {
      const existing = current[item.id];
      return {
        ...current,
        [item.id]: existing
          ? { ...existing, quantity: Math.min(99, existing.quantity + 1) }
          : { item, quantity: 1, preference: 'best_match', preferredReplacement: '', note: '', editorOpen: true },
      };
    });
  };

  const changeQuantity = (entry: CartEntry, quantity: number) => {
    if (quantity < 1) {
      setCart((current) => {
        const next = { ...current };
        delete next[entry.item.id];
        return next;
      });
      return;
    }
    updateEntry(entry.item.id, { quantity: Math.min(99, quantity) });
  };

  const submitOrder = async () => {
    setSubmitError('');
    if (!token) {
      setSubmitError('Sign in to create a managed-test shopping order.');
      return;
    }
    if (!store || entries.length === 0) {
      setSubmitError('Add at least one item before creating the order.');
      return;
    }
    if (!address.trim()) {
      setSubmitError('Enter the delivery address.');
      return;
    }
    const missingReplacement = entries.find((entry) => entry.preference === 'specific' && !entry.preferredReplacement.trim());
    if (missingReplacement) {
      setSubmitError(`Enter a preferred replacement for ${missingReplacement.item.name}, or choose another substitution option.`);
      updateEntry(missingReplacement.item.id, { editorOpen: true });
      return;
    }
    const input: CreateShopOrderInput = {
      store_id: store.id,
      delivery_address: address.trim(),
      delivery_instructions: instructions.trim(),
      items: entries.map((entry) => ({
        catalog_item_id: entry.item.id,
        quantity: entry.quantity,
        substitution_preference: entry.preference,
        ...(entry.preference === 'specific' ? { preferred_replacement: entry.preferredReplacement.trim() } : {}),
        ...(entry.note.trim() ? { customer_note: entry.note.trim() } : {}),
      })),
    };
    setSubmitting(true);
    try {
      const payload = await shopRequest<ShopOrderPayload>('/api/shop/orders', { token, method: 'POST', body: input });
      navigate(`/shop/orders/${payload.order.id}`);
    } catch (error: any) {
      setSubmitError(error.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="min-h-screen bg-white px-4 pb-16 pt-24 text-[#121317] sm:px-6 md:bg-[#EEF0F2] lg:px-8" style={{ fontFamily: "Inter, 'Plus Jakarta Sans', sans-serif" }}>
      <div className="mx-auto max-w-7xl">
        <section className="border-b border-[#121317]/10 pb-8">
          <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
            <div className="max-w-3xl">
              <p className="text-sm font-bold uppercase tracking-[0.16em] text-[#005d71]">Boufet Shop + Deliver</p>
              <h1 className="mt-3 text-4xl font-extrabold leading-[1.05] tracking-[-0.04em] sm:text-5xl">Your list. Shopped your way.</h1>
              <p className="mt-4 max-w-2xl text-base leading-7 text-[#121317]/70">
                Add groceries or everyday items, choose substitutions before shopping begins, and approve proposed replacements from your Boufet account.
              </p>
            </div>
            <div className="max-w-md border-l-2 border-[#005d71] pl-4 text-sm leading-6 text-[#121317]/70">
              <strong className="block text-[#121317]">Managed-test catalog</strong>
              Estimates only. No live retailer inventory, customer charge, driver offer, or reimbursement is created by this preview.
            </div>
          </div>
        </section>

        {loading && <p className="py-20 text-center text-base" role="status">Loading the managed-test catalog…</p>}
        {loadError && (
          <div className="mt-8 flex items-start gap-3 rounded-2xl bg-red-50 p-4 text-sm text-red-800" role="alert">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <p>{loadError}</p>
          </div>
        )}

        {store && (
          <>
            <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_380px] xl:grid-cols-[minmax(0,1fr)_420px]">
              <section aria-labelledby="catalog-title">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="flex items-center gap-2 text-sm font-semibold text-[#005d71]"><Store className="h-4 w-4" aria-hidden="true" />{store.address}</p>
                    <h2 id="catalog-title" className="mt-1 text-2xl font-extrabold tracking-[-0.02em]">{store.name}</h2>
                  </div>
                  {stores.length > 1 && (
                    <label className="text-sm font-semibold">
                      <span className="sr-only">Choose store</span>
                      <select value={storeId} onChange={(event) => { setStoreId(event.target.value); setCart({}); setCategory('All'); }} className="min-h-11 rounded-lg border border-[#121317]/20 bg-white px-3 py-2">
                        {stores.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
                      </select>
                    </label>
                  )}
                </div>

                <label className="relative mt-6 block">
                  <span className="sr-only">Search shopping items</span>
                  <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-[#121317]/50" aria-hidden="true" />
                  <input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Search milk, bread, produce…"
                    className="min-h-12 w-full rounded-full border border-[#121317]/15 bg-white pl-12 pr-4 text-base outline-none transition-colors focus:border-[#005d71] focus:ring-2 focus:ring-[#005d71]/20"
                  />
                </label>

                <div className="hide-scrollbar mt-4 flex gap-2 overflow-x-auto pb-2" aria-label="Item categories">
                  {categories.map((option) => (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={category === option}
                      onClick={() => setCategory(option)}
                      className={`min-h-11 shrink-0 rounded-full border px-4 text-sm font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-[#005d71] ${category === option ? 'border-[#005d71] bg-[#005d71] text-white' : 'border-[#121317]/15 bg-white text-[#121317] hover:border-[#005d71]'}`}
                    >
                      {option}
                    </button>
                  ))}
                </div>

                <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  {visibleItems.map((item) => {
                    const inCart = cart[item.id];
                    return (
                      <article key={item.id} className="flex min-h-56 flex-col rounded-3xl bg-white p-5 shadow-[0_8px_30px_-18px_rgba(18,19,23,0.35)]">
                        <div className="flex items-start justify-between gap-3">
                          <span className="bg-[#D5EFEF] px-2.5 py-1 text-xs font-bold text-[#005d71]">{item.category}</span>
                          {inCart && <span className="flex items-center gap-1 text-xs font-bold text-[#005d71]"><Check className="h-4 w-4" aria-hidden="true" />{inCart.quantity} in cart</span>}
                        </div>
                        <h3 className="mt-4 text-lg font-extrabold leading-6">{item.name}</h3>
                        <p className="mt-1 text-sm text-[#121317]/60">{item.brand ? `${item.brand} · ` : ''}{item.unit_size}</p>
                        <div className="mt-auto flex items-end justify-between gap-3 pt-5">
                          <div>
                            <p className="text-xl font-extrabold">{money(item.estimated_unit_price)}</p>
                            <p className="text-xs text-[#121317]/55">Estimated each</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => addItem(item)}
                            className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[#005d71] px-4 py-2 text-sm font-bold text-white transition-colors hover:bg-[#004b5b] focus:outline-none focus:ring-2 focus:ring-[#005d71] focus:ring-offset-2"
                            aria-label={`Add ${item.name} to shopping list`}
                          >
                            <Plus className="h-4 w-4" aria-hidden="true" />Add
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
                {visibleItems.length === 0 && <p className="mt-8 rounded-2xl bg-white p-8 text-center text-sm text-[#121317]/65">No items match this search. Try another category or search term.</p>}
              </section>

              <aside className="h-fit rounded-[1.875rem] bg-white p-5 shadow-[0_16px_50px_-28px_rgba(18,19,23,0.45)] sm:p-6 lg:sticky lg:top-24" aria-labelledby="shopping-list-title">
                <div className="flex items-center justify-between border-b border-[#121317]/10 pb-5">
                  <div>
                    <p className="text-xs font-bold uppercase tracking-[0.14em] text-[#005d71]">Your order</p>
                    <h2 id="shopping-list-title" className="mt-1 text-2xl font-extrabold tracking-[-0.02em]">Shopping list</h2>
                  </div>
                  <div className="text-right">
                    <p className="text-2xl font-extrabold">{itemCount}</p>
                    <p className="text-xs text-[#121317]/55">items</p>
                  </div>
                </div>

                {entries.length === 0 ? (
                  <div className="py-12 text-center">
                    <ShoppingBasket className="mx-auto h-8 w-8 text-[#005d71]" aria-hidden="true" />
                    <p className="mt-4 font-bold">Start your shopping list</p>
                    <p className="mt-2 text-sm leading-6 text-[#121317]/60">Add an item, then open its substitution preferences.</p>
                  </div>
                ) : (
                  <div className="divide-y divide-[#121317]/10">
                    {entries.map((entry) => (
                      <article key={entry.item.id} className="py-5">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <h3 className="font-extrabold">{entry.item.name}</h3>
                            <p className="mt-1 text-xs text-[#121317]/55">{entry.item.unit_size} · {money(entry.item.estimated_unit_price)} each</p>
                          </div>
                          <button type="button" onClick={() => changeQuantity(entry, 0)} className="flex h-11 w-11 items-center justify-center rounded-lg text-[#121317]/60 hover:bg-red-50 hover:text-red-700 focus:outline-none focus:ring-2 focus:ring-red-600" aria-label={`Remove ${entry.item.name}`}>
                            <X className="h-4 w-4" aria-hidden="true" />
                          </button>
                        </div>
                        <div className="mt-3 flex items-center justify-between gap-3">
                          <div className="flex items-center rounded-full border border-[#121317]/15">
                            <button type="button" onClick={() => changeQuantity(entry, entry.quantity - 1)} className="flex h-11 w-11 items-center justify-center rounded-l-full hover:bg-[#EEF0F2] focus:outline-none focus:ring-2 focus:ring-[#005d71]" aria-label={`Decrease ${entry.item.name} quantity`}><Minus className="h-4 w-4" aria-hidden="true" /></button>
                            <span className="w-8 text-center text-sm font-bold" aria-live="polite">{entry.quantity}</span>
                            <button type="button" onClick={() => changeQuantity(entry, entry.quantity + 1)} className="flex h-11 w-11 items-center justify-center rounded-r-full hover:bg-[#EEF0F2] focus:outline-none focus:ring-2 focus:ring-[#005d71]" aria-label={`Increase ${entry.item.name} quantity`}><Plus className="h-4 w-4" aria-hidden="true" /></button>
                          </div>
                          <p className="font-extrabold">{money(Number(entry.item.estimated_unit_price) * entry.quantity)}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => updateEntry(entry.item.id, { editorOpen: !entry.editorOpen })}
                          aria-expanded={entry.editorOpen}
                          className="mt-3 flex min-h-11 w-full items-center justify-between rounded-lg bg-[#D5EFEF]/70 px-3 py-2 text-left text-sm font-bold text-[#005d71] focus:outline-none focus:ring-2 focus:ring-[#005d71]"
                        >
                          Substitutions
                          <ChevronDown className={`h-4 w-4 transition-transform ${entry.editorOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
                        </button>
                        {entry.editorOpen && (
                          <fieldset className="mt-3 space-y-2">
                            <legend className="sr-only">Substitution preference for {entry.item.name}</legend>
                            {substitutionOptions.map((option) => (
                              <label key={option.value} className={`block cursor-pointer rounded-xl border p-3 text-sm transition-colors ${entry.preference === option.value ? 'border-[#005d71] bg-[#D5EFEF]/45' : 'border-[#121317]/12'}`}>
                                <span className="flex items-start gap-2">
                                  <input
                                    type="radio"
                                    name={`substitution-${entry.item.id}`}
                                    value={option.value}
                                    checked={entry.preference === option.value}
                                    onChange={() => updateEntry(entry.item.id, { preference: option.value, preferredReplacement: option.value === 'specific' ? entry.preferredReplacement : '' })}
                                    className="mt-1 h-4 w-4 accent-[#005d71]"
                                  />
                                  <span>
                                    <strong className="block">{option.title}</strong>
                                    <span className="mt-1 block text-xs leading-5 text-[#121317]/60">{option.description}</span>
                                  </span>
                                </span>
                              </label>
                            ))}
                            {entry.preference === 'specific' && (
                              <label className="block text-sm font-semibold">
                                Preferred replacement
                                <input value={entry.preferredReplacement} onChange={(event) => updateEntry(entry.item.id, { preferredReplacement: event.target.value })} maxLength={200} placeholder="Example: Oat milk, 2 L" className="mt-2 min-h-11 w-full rounded-lg border border-[#121317]/20 px-3 py-2 text-base font-normal outline-none focus:border-[#005d71] focus:ring-2 focus:ring-[#005d71]/20" />
                              </label>
                            )}
                            <label className="block text-sm font-semibold">
                              Item note <span className="font-normal text-[#121317]/55">(optional)</span>
                              <textarea value={entry.note} onChange={(event) => updateEntry(entry.item.id, { note: event.target.value })} maxLength={500} rows={2} placeholder="Ripeness, brand, packaging…" className="mt-2 w-full rounded-lg border border-[#121317]/20 px-3 py-2 text-base font-normal outline-none focus:border-[#005d71] focus:ring-2 focus:ring-[#005d71]/20" />
                            </label>
                          </fieldset>
                        )}
                      </article>
                    ))}
                  </div>
                )}

                {entries.length > 0 && (
                  <div className="border-t border-[#121317]/10 pt-5">
                    <div className="flex items-center justify-between text-lg font-extrabold">
                      <span>Estimated items</span>
                      <span>{money(estimatedTotal)}</span>
                    </div>
                    <p className="mt-2 text-xs leading-5 text-[#121317]/60">Actual store prices can change. Fees, tips, delivery pricing, and payment authorization require a separate reviewed checkout.</p>
                    <label className="mt-5 block text-sm font-bold">
                      Delivery address
                      <span className="relative mt-2 block">
                        <MapPin className="pointer-events-none absolute left-3 top-3 h-5 w-5 text-[#005d71]" aria-hidden="true" />
                        <input value={address} onChange={(event) => setAddress(event.target.value)} maxLength={300} placeholder="Street address, city, postal code" autoComplete="street-address" className="min-h-12 w-full rounded-lg border border-[#121317]/20 py-2 pl-10 pr-3 text-base font-normal outline-none focus:border-[#005d71] focus:ring-2 focus:ring-[#005d71]/20" />
                      </span>
                    </label>
                    <label className="mt-4 block text-sm font-bold">
                      Delivery instructions <span className="font-normal text-[#121317]/55">(optional)</span>
                      <textarea value={instructions} onChange={(event) => setInstructions(event.target.value)} maxLength={1000} rows={2} placeholder="Unit, buzzer, safe drop-off instructions…" className="mt-2 w-full rounded-lg border border-[#121317]/20 px-3 py-2 text-base font-normal outline-none focus:border-[#005d71] focus:ring-2 focus:ring-[#005d71]/20" />
                    </label>
                    {!token && <p className="mt-4 text-sm leading-6 text-[#121317]/70"><Link to="/login" className="font-bold text-[#005d71] underline">Sign in</Link> to create this managed-test order.</p>}
                    {submitError && <p className="mt-4 rounded-xl bg-red-50 p-3 text-sm leading-6 text-red-800" role="alert">{submitError}</p>}
                    <button
                      type="button"
                      onClick={submitOrder}
                      disabled={submitting}
                      className="mt-5 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-[#121317] px-5 py-3 text-sm font-bold text-white transition-colors hover:bg-[#005d71] focus:outline-none focus:ring-2 focus:ring-[#005d71] focus:ring-offset-2 disabled:cursor-wait disabled:opacity-60"
                    >
                      {submitting ? 'Creating order…' : 'Create managed test order'}
                      {!submitting && <ArrowRight className="h-4 w-4" aria-hidden="true" />}
                    </button>
                    <p className="mt-3 text-center text-xs leading-5 text-[#121317]/55">No payment is collected and no live driver offer is sent.</p>
                  </div>
                )}
              </aside>
            </div>
          </>
        )}
      </div>
    </main>
  );
};
