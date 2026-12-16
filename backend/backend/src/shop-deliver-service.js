export const SUBSTITUTION_PREFERENCES = new Set(["best_match", "specific", "refund"]);
export const RESOLVED_ITEM_STATUSES = new Set(["picked", "replacement_approved", "refunded"]);

export class ShopDeliverError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "ShopDeliverError";
    this.status = status;
    this.code = code;
  }
}

export function roundMoney(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

export function requiredText(value, label, maximumLength = 300) {
  const text = String(value || "").trim();
  if (!text || text.length > maximumLength) {
    throw new ShopDeliverError(422, "INVALID_INPUT", `${label} is required and must be at most ${maximumLength} characters.`);
  }
  return text;
}

export function optionalText(value, label, maximumLength = 500) {
  const text = String(value || "").trim();
  if (text.length > maximumLength) {
    throw new ShopDeliverError(422, "INVALID_INPUT", `${label} must be at most ${maximumLength} characters.`);
  }
  return text || null;
}

export function positiveQuantity(value) {
  const quantity = Number(value);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
    throw new ShopDeliverError(422, "INVALID_QUANTITY", "Item quantity must be a whole number between 1 and 99.");
  }
  return quantity;
}

export function money(value, label, { allowZero = false } = {}) {
  const amount = Number(value);
  const minimum = allowZero ? 0 : 0.01;
  if (!Number.isFinite(amount) || amount < minimum || amount > 100000) {
    throw new ShopDeliverError(422, "INVALID_MONEY", `${label} must be ${allowZero ? "at least $0" : "greater than $0"} and no more than $100,000.`);
  }
  return roundMoney(amount);
}

export function substitutionPreference(value, preferredReplacement) {
  const preference = String(value || "best_match");
  if (!SUBSTITUTION_PREFERENCES.has(preference)) {
    throw new ShopDeliverError(422, "INVALID_SUBSTITUTION", "Choose best match, a specific replacement, or refund.");
  }
  const preferred = optionalText(preferredReplacement, "Preferred replacement", 200);
  if (preference === "specific" && !preferred) {
    throw new ShopDeliverError(422, "REPLACEMENT_REQUIRED", "Enter the specific replacement you want, or choose a different substitution option.");
  }
  if (preference !== "specific" && preferred) {
    throw new ShopDeliverError(422, "INVALID_SUBSTITUTION", "A preferred replacement is only used with the specific replacement option.");
  }
  return { preference, preferredReplacement: preferred };
}

export function calculateEstimatedTotal(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ShopDeliverError(422, "EMPTY_ORDER", "Add at least one item to the shopping order.");
  }
  return roundMoney(items.reduce((total, item) => total + Number(item.estimated_unit_price) * Number(item.quantity), 0));
}

export function unresolvedItems(items) {
  return items.filter((item) => !RESOLVED_ITEM_STATUSES.has(item.status));
}

export function calculateActualItemTotal(items) {
  const unresolved = unresolvedItems(items);
  if (unresolved.length) {
    throw new ShopDeliverError(409, "ITEMS_UNRESOLVED", "Every item must be picked, refunded, or have an approved replacement before purchase review.");
  }
  return roundMoney(items.reduce((total, item) => {
    if (item.status === "refunded") return total;
    const unitPrice = item.status === "replacement_approved" ? item.replacement_unit_price : item.actual_unit_price;
    return total + Number(unitPrice) * Number(item.quantity);
  }, 0));
}

export function assertPurchaseReady(order, items, input) {
  if (order.status !== "shopping") {
    throw new ShopDeliverError(409, "INVALID_ORDER_STATE", "Store purchase can only be recorded while the order is being shopped.");
  }
  const actualItemTotal = calculateActualItemTotal(items);
  const storeTax = money(input.store_tax ?? 0, "Store tax", { allowZero: true });
  const deposit = money(input.deposit ?? 0, "Deposit", { allowZero: true });
  const receiptTotal = money(input.receipt_total, "Receipt total", { allowZero: true });
  const calculatedReceiptTotal = roundMoney(actualItemTotal + storeTax + deposit);
  if (Math.abs(receiptTotal - calculatedReceiptTotal) > 0.001) {
    throw new ShopDeliverError(422, "RECEIPT_TOTAL_MISMATCH", `Receipt total must equal actual items plus tax and deposits: $${calculatedReceiptTotal.toFixed(2)}.`);
  }
  return { actualItemTotal, storeTax, deposit, receiptTotal: calculatedReceiptTotal };
}

export function assertReplacementProposal(item) {
  if (!["pending", "replacement_rejected"].includes(item.status)) {
    throw new ShopDeliverError(409, "INVALID_ITEM_STATE", "A replacement can only be proposed for an unresolved item.");
  }
  if (item.substitution_preference === "refund") {
    throw new ShopDeliverError(409, "CUSTOMER_REQUESTED_REFUND", "The customer requested a refund instead of a replacement for this item.");
  }
}

export function assertOrderParticipant(order, user) {
  if (user.role === "customer" && order.customer_id === user.id) return "customer";
  if (user.role === "driver" && order.driver_id === user.id) return "driver";
  throw new ShopDeliverError(403, "ORDER_ACCESS_DENIED", "You do not have access to this shopping order.");
}

export function assertDriverShopping(order, driverId) {
  if (order.driver_id !== driverId || order.status !== "shopping") {
    throw new ShopDeliverError(409, "INVALID_ORDER_STATE", "This order is not available for driver shopping actions.");
  }
}
