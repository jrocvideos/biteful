import test from "node:test";
import assert from "node:assert/strict";
import {
  assertDriverShopping,
  assertOrderParticipant,
  assertPurchaseReady,
  assertReplacementProposal,
  calculateActualItemTotal,
  calculateEstimatedTotal,
  positiveQuantity,
  substitutionPreference,
} from "../src/shop-deliver-service.js";

function expectCode(code, callback) {
  assert.throws(callback, (error) => error.code === code);
}

test("customers can choose best-match substitutions", () => {
  assert.deepEqual(substitutionPreference("best_match", ""), { preference: "best_match", preferredReplacement: null });
});

test("specific replacements require a named product", () => {
  assert.deepEqual(substitutionPreference("specific", "Oat milk"), { preference: "specific", preferredReplacement: "Oat milk" });
  expectCode("REPLACEMENT_REQUIRED", () => substitutionPreference("specific", ""));
});

test("preferred products cannot be attached to a refund preference", () => {
  expectCode("INVALID_SUBSTITUTION", () => substitutionPreference("refund", "Oat milk"));
});

test("unknown substitution rules fail closed", () => {
  expectCode("INVALID_SUBSTITUTION", () => substitutionPreference("driver_choice", ""));
});

test("item quantities are bounded whole numbers", () => {
  assert.equal(positiveQuantity(3), 3);
  expectCode("INVALID_QUANTITY", () => positiveQuantity(0));
  expectCode("INVALID_QUANTITY", () => positiveQuantity(1.5));
  expectCode("INVALID_QUANTITY", () => positiveQuantity(100));
});

test("estimated totals use catalog prices and quantities", () => {
  assert.equal(calculateEstimatedTotal([
    { estimated_unit_price: "2.49", quantity: 2 },
    { estimated_unit_price: "5.49", quantity: 1 },
  ]), 10.47);
});

test("only the owning customer can read the customer side of an order", () => {
  const order = { customer_id: "customer-1", driver_id: "driver-1" };
  assert.equal(assertOrderParticipant(order, { id: "customer-1", role: "customer" }), "customer");
  expectCode("ORDER_ACCESS_DENIED", () => assertOrderParticipant(order, { id: "customer-2", role: "customer" }));
});

test("only the assigned driver can read the driver side of an order", () => {
  const order = { customer_id: "customer-1", driver_id: "driver-1" };
  assert.equal(assertOrderParticipant(order, { id: "driver-1", role: "driver" }), "driver");
  expectCode("ORDER_ACCESS_DENIED", () => assertOrderParticipant(order, { id: "driver-2", role: "driver" }));
  expectCode("ORDER_ACCESS_DENIED", () => assertOrderParticipant(order, { id: "driver-1", role: "admin" }));
});

test("drivers cannot shop unassigned or already purchased orders", () => {
  expectCode("INVALID_ORDER_STATE", () => assertDriverShopping({ driver_id: null, status: "awaiting_driver" }, "driver-1"));
  expectCode("INVALID_ORDER_STATE", () => assertDriverShopping({ driver_id: "driver-1", status: "purchased" }, "driver-1"));
});

test("refund-only items cannot receive driver replacements", () => {
  expectCode("CUSTOMER_REQUESTED_REFUND", () => assertReplacementProposal({ status: "pending", substitution_preference: "refund" }));
});

test("a replacement cannot be proposed while customer approval is pending", () => {
  expectCode("INVALID_ITEM_STATE", () => assertReplacementProposal({ status: "replacement_pending", substitution_preference: "best_match" }));
});

test("a rejected replacement can be revised", () => {
  assert.equal(assertReplacementProposal({ status: "replacement_rejected", substitution_preference: "best_match" }), undefined);
});

test("purchase review blocks unresolved items", () => {
  expectCode("ITEMS_UNRESOLVED", () => calculateActualItemTotal([{ status: "replacement_pending", quantity: 1 }]));
  expectCode("ITEMS_UNRESOLVED", () => calculateActualItemTotal([{ status: "replacement_rejected", quantity: 1 }]));
});

test("actual totals include picked and approved items but exclude refunds", () => {
  assert.equal(calculateActualItemTotal([
    { status: "picked", actual_unit_price: "3.00", quantity: 2 },
    { status: "replacement_approved", replacement_unit_price: "4.50", quantity: 1 },
    { status: "refunded", quantity: 3 },
  ]), 10.50);
});

test("receipt total must equal actual items plus tax and deposits", () => {
  const order = { status: "shopping" };
  const items = [{ status: "picked", actual_unit_price: "10.00", quantity: 2 }];
  assert.deepEqual(assertPurchaseReady(order, items, { receipt_total: 23.50, store_tax: 2.00, deposit: 1.50 }), {
    actualItemTotal: 20,
    storeTax: 2,
    deposit: 1.5,
    receiptTotal: 23.5,
  });
  expectCode("RECEIPT_TOTAL_MISMATCH", () => assertPurchaseReady(order, items, { receipt_total: 24, store_tax: 2, deposit: 1.5 }));
});

test("purchase cannot be recorded before shopping or after purchase", () => {
  expectCode("INVALID_ORDER_STATE", () => assertPurchaseReady({ status: "purchased" }, [], { receipt_total: 0 }));
});
