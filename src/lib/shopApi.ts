const API_URL = (import.meta as any).env.VITE_API_URL || 'https://api.boufet.com';

export type SubstitutionPreference = 'best_match' | 'specific' | 'refund';
export type ShopItemStatus = 'pending' | 'picked' | 'replacement_pending' | 'replacement_approved' | 'replacement_rejected' | 'refunded';
export type ShopOrderStatus = 'awaiting_driver' | 'shopping' | 'purchased' | 'out_for_delivery' | 'delivered' | 'cancelled';

export interface ShopCatalogItem {
  id: string;
  store_id: string;
  name: string;
  brand: string | null;
  category: string;
  unit_size: string;
  estimated_unit_price: string;
}

export interface ShopStore {
  id: string;
  slug: string;
  name: string;
  address: string;
  country: string;
  region: string;
  currency: string;
  managed_test_only: boolean;
  catalog_items: ShopCatalogItem[];
}

export interface ShopOrderItem {
  id: string;
  order_id: string;
  catalog_item_id: string;
  name: string;
  brand: string | null;
  unit_size: string;
  quantity: number;
  estimated_unit_price: string;
  actual_unit_price: string | null;
  substitution_preference: SubstitutionPreference;
  preferred_replacement: string | null;
  customer_note: string | null;
  status: ShopItemStatus;
  replacement_name: string | null;
  replacement_unit_price: string | null;
  replacement_reason: string | null;
}

export interface ShopOrder {
  id: string;
  customer_id: string;
  driver_id: string | null;
  store_id: string;
  store_name: string;
  store_address: string;
  customer_first_name?: string;
  customer_last_name?: string;
  driver_first_name?: string;
  driver_last_name?: string;
  status: ShopOrderStatus;
  managed_test: boolean;
  currency: string;
  delivery_address: string;
  delivery_instructions: string | null;
  estimated_item_total: string;
  actual_item_total: string | null;
  store_tax: string | null;
  deposit: string | null;
  receipt_total: string | null;
  purchase_status: 'not_recorded' | 'recorded_only';
  item_count?: string;
  created_at: string;
  updated_at: string;
}

export type ShopOrderSummary = Pick<ShopOrder,
  'id' | 'store_id' | 'store_name' | 'store_address' | 'status' | 'managed_test' | 'currency' |
  'estimated_item_total' | 'purchase_status' | 'created_at' | 'updated_at'
> & { item_count?: string };

export interface ShopOrderEvent {
  id: string;
  actor_role: string;
  event_type: string;
  details: Record<string, unknown>;
  created_at: string;
}

export interface ShopOrderPayload {
  order: ShopOrder;
  items: ShopOrderItem[];
  events: ShopOrderEvent[];
}

export interface CreateShopOrderInput {
  store_id: string;
  delivery_address: string;
  delivery_instructions?: string;
  items: Array<{
    catalog_item_id: string;
    quantity: number;
    substitution_preference: SubstitutionPreference;
    preferred_replacement?: string;
    customer_note?: string;
  }>;
}

interface ShopRequestOptions {
  token?: string | null;
  method?: 'GET' | 'POST';
  body?: unknown;
}

export async function shopRequest<T>(path: string, options: ShopRequestOptions = {}): Promise<T> {
  const { token, method = 'GET', body } = options;
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new Error('Could not reach Shop + Deliver. Check your connection and try again.');
  }
  const raw = await response.text();
  let data: any = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = null; }
  if (!response.ok) throw new Error(data?.error || `Shop + Deliver request failed (${response.status}).`);
  return data as T;
}

export const money = (value: string | number | null | undefined) => {
  const amount = Number(value);
  return Number.isFinite(amount) ? `$${amount.toFixed(2)}` : '$0.00';
};

export const substitutionLabel = (item: Pick<ShopOrderItem, 'substitution_preference' | 'preferred_replacement'>) => {
  if (item.substitution_preference === 'refund') return 'Refund if unavailable';
  if (item.substitution_preference === 'specific') return `Use: ${item.preferred_replacement}`;
  return 'Best match, with my approval';
};
