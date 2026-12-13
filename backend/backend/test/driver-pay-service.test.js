import test from "node:test";
import assert from "node:assert/strict";
import { calculateDriverStatement, settleDriverOrder } from "../src/driver-pay-service.js";

const reviewedRule = {
  id: "bc-2026",
  version: 1,
  country: "CA",
  region: "BC",
  effective_from: "2026-06-01T07:00:00Z",
  effective_to: null,
  status: "approved",
  currency: "CAD",
  distance_unit: "km",
  hourly_minimum: "21.89",
  distance_allowance: "0.35",
  minimum_wage_assessment: "pay_period",
  review_status: "approved",
  reviewer_name: "Test Counsel",
  reviewed_at: "2026-06-01T00:00:00Z",
  review_reference: "TEST-REVIEW-1",
};

function order(overrides = {}) {
  return {
    id: "order-1",
    driver_id: "driver-1",
    customer_id: "customer-1",
    country: "CA",
    province: "BC",
    pay_rule_version_id: "bc-2026",
    driver_accepted_at: "2026-12-01T10:00:00Z",
    delivered_at: null,
    cancelled_at: null,
    engaged_distance: null,
    transport_mode: null,
    distance_unit: "km",
    driver_base_pay: "4.14",
    driver_peak_bonus: "5.00",
    driver_incentive_bonus: "1.00",
    tip: "5.00",
    ...overrides,
  };
}

function fakePool(handler) {
  const queries = [];
  const client = {
    async query(sql, params = []) {
      queries.push({ sql, params });
      return handler(sql, params);
    },
    release() {},
  };
  return {
    queries,
    async connect() { return client; },
  };
}

function settlementHandler(currentOrder, { existingCalculation = null } = {}) {
  return async (sql) => {
    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
    if (sql.includes("SELECT * FROM orders")) return { rows: [currentOrder] };
    if (sql.includes("SELECT calculation FROM driver_pay_assignments")) {
      return { rows: existingCalculation ? [{ calculation: existingCalculation }] : [] };
    }
    if (sql.includes("SELECT * FROM pay_rule_versions")) return { rows: [reviewedRule] };
    if (sql.includes("INSERT INTO driver_pay_assignments") || sql.includes("UPDATE orders SET")) return { rows: [] };
    throw new Error(`Unexpected query: ${sql}`);
  };
}

test("delivery settlement stores the team example and final net inputs atomically", async () => {
  const pool = fakePool(settlementHandler(order()));
  const result = await settleDriverOrder(pool, {
    orderId: "order-1",
    status: "delivered",
    endedAt: "2026-12-01T10:30:00Z",
    engagedDistance: 2.2,
    distanceUnit: "km",
    transportMode: "car",
    perTripPolicyTopUp: true,
  });
  assert.equal(result.calculation.totalPayCents, 1672);
  assert.equal(result.calculation.policyTopUpCents, 81);
  assert.equal(result.calculation.distanceAllowanceCents, 77);
  const update = pool.queries.find(({ sql }) => sql.includes("driver_legal_top_up"));
  assert.equal(update.params[8], "0.77");
  assert.equal(update.params[10], "0.00");
  assert.equal(update.params[11], "0.81");
  assert.equal(update.params[12], "16.72");
  assert.equal(pool.queries.at(-1).sql, "COMMIT");
});

test("repeat completion reuses the existing calculation without another pay insert", async () => {
  const calculation = { totalPayCents: 1672, stored: true };
  const pool = fakePool(settlementHandler(order(), { existingCalculation: calculation }));
  const result = await settleDriverOrder(pool, { orderId: "order-1", status: "delivered" });
  assert.equal(result.idempotent, true);
  assert.deepEqual(result.calculation, calculation);
  assert.equal(pool.queries.some(({ sql }) => sql.includes("INSERT INTO driver_pay_assignments")), false);
  assert.equal(pool.queries.some(({ sql }) => sql.includes("SELECT * FROM pay_rule_versions")), false);
  assert.equal(pool.queries.at(-1).sql, "COMMIT");
});

test("missing settlement distance rolls back and never updates the order", async () => {
  const pool = fakePool(settlementHandler(order({ transport_mode: "car" })));
  await assert.rejects(
    () => settleDriverOrder(pool, { orderId: "order-1", status: "delivered", endedAt: "2026-12-01T10:30:00Z" }),
    (error) => error.code === "ENGAGED_DISTANCE_REQUIRED",
  );
  assert.equal(pool.queries.some(({ sql }) => sql.includes("INSERT INTO driver_pay_assignments")), false);
  assert.equal(pool.queries.some(({ sql }) => sql.includes("UPDATE orders SET")), false);
  assert.equal(pool.queries.at(-1).sql, "ROLLBACK");
});

test("cancellation before driver acceptance completes without invented engaged pay", async () => {
  const pool = fakePool(settlementHandler(order({ driver_id: null, driver_accepted_at: null })));
  const result = await settleDriverOrder(pool, { orderId: "order-1", status: "cancelled" });
  assert.deepEqual(result, { settled: false, reason: "cancelled_before_driver_acceptance" });
  assert.equal(pool.queries.some(({ sql }) => sql.includes("SELECT * FROM pay_rule_versions")), false);
  assert.equal(pool.queries.at(-1).sql, "COMMIT");
});

test("delivery without an engaged-time start is rejected and rolled back", async () => {
  const pool = fakePool(settlementHandler(order({ driver_accepted_at: null })));
  await assert.rejects(
    () => settleDriverOrder(pool, { orderId: "order-1", status: "delivered" }),
    (error) => error.code === "DRIVER_ACCEPTANCE_REQUIRED",
  );
  assert.equal(pool.queries.at(-1).sql, "ROLLBACK");
});

test("a paid statement cannot be recalculated by the statement service", async () => {
  const assignment = {
    id: "assignment-1",
    driver_id: "driver-1",
    country: "CA",
    region: "BC",
    currency: "CAD",
    distance_unit: "km",
    accepted_at: "2026-12-07T10:00:00Z",
    completed_at: "2026-12-07T10:30:00Z",
    cancelled_at: null,
    engaged_distance: "0",
    transport_mode: "car",
    base_pay: "4.14",
    peak_bonus: "0",
    incentive_bonus: "0",
    tip: "0",
  };
  const pool = fakePool(async (sql) => {
    if (sql === "BEGIN" || sql === "ROLLBACK") return { rows: [] };
    if (sql.includes("SELECT * FROM driver_pay_statements")) return { rows: [{ status: "paid" }] };
    if (sql.includes("SELECT * FROM driver_pay_assignments")) return { rows: [assignment] };
    if (sql.includes("SELECT * FROM pay_rule_versions")) return { rows: [reviewedRule] };
    throw new Error(`Unexpected query: ${sql}`);
  });
  await assert.rejects(
    () => calculateDriverStatement(pool, { driverId: "driver-1", at: "2026-12-07T20:00:00Z" }),
    (error) => error.code === "PAY_STATEMENT_CLOSED",
  );
  assert.equal(pool.queries.at(-1).sql, "ROLLBACK");
});
