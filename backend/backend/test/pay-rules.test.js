import test from "node:test";
import assert from "node:assert/strict";
import {
  PayRuleError,
  assertRuleConfiguration,
  calculatePayPeriod,
  calculateTripPay,
  getWeeklyPayPeriod,
  selectApprovedPayRule,
} from "../src/pay-rules.js";

const review = {
  status: "approved",
  reviewerName: "Test Counsel",
  reviewedAt: "2026-06-01T00:00:00Z",
  reference: "TEST-REVIEW-1",
};

function rule(overrides = {}) {
  return {
    id: "bc-2026",
    version: 1,
    country: "CA",
    region: "BC",
    effectiveFrom: "2026-06-01T07:00:00Z",
    effectiveTo: null,
    status: "approved",
    review,
    currency: "CAD",
    distanceUnit: "km",
    hourlyMinimumCents: 2189,
    distanceAllowanceCentsPerUnit: 35,
    minimumWageAssessment: "pay_period",
    ...overrides,
  };
}

const bc2025 = rule({
  id: "bc-2025",
  effectiveFrom: "2025-06-01T07:00:00Z",
  effectiveTo: "2026-06-01T07:00:00Z",
  hourlyMinimumCents: 2143,
});
const ontario = rule({
  id: "on-2026",
  region: "ON",
  effectiveFrom: "2026-10-01T04:00:00Z",
  hourlyMinimumCents: 1795,
  distanceAllowanceCentsPerUnit: null,
  minimumWageAssessment: "work_assignment",
});
const rules = [bc2025, rule(), ontario];

function assignment(overrides = {}) {
  return {
    acceptedAt: "2026-12-01T10:00:00Z",
    completedAt: "2026-12-01T10:30:00Z",
    basePayCents: 414,
    peakBonusCents: 0,
    incentiveBonusCents: 0,
    tipCents: 0,
    engagedDistance: 0,
    distanceUnit: "km",
    transportMode: "car",
    ...overrides,
  };
}

function expectCode(code, callback) {
  assert.throws(callback, (error) => error instanceof PayRuleError && error.code === code);
}

test("selects BC's current effective-dated rate", () => {
  assert.equal(selectApprovedPayRule(rules, { country: "ca", region: "bc", at: "2026-12-01T00:00:00Z" }).hourlyMinimumCents, 2189);
});

test("selects BC's historical rate for historical work", () => {
  assert.equal(selectApprovedPayRule(rules, { country: "CA", region: "BC", at: "2025-12-01T00:00:00Z" }).hourlyMinimumCents, 2143);
});

test("selects Ontario without BC's premium or distance allowance", () => {
  const selected = selectApprovedPayRule(rules, { country: "CA", region: "ON", at: "2026-12-01T00:00:00Z" });
  assert.equal(selected.hourlyMinimumCents, 1795);
  assert.equal(selected.distanceAllowanceCentsPerUnit, null);
  assert.equal(selected.minimumWageAssessment, "work_assignment");
});

test("unknown jurisdiction fails closed", () => {
  expectCode("JURISDICTION_REVIEW_REQUIRED", () => selectApprovedPayRule(rules, { country: "CA", region: "AB", at: "2026-12-01" }));
});

test("missing jurisdiction never falls back to BC", () => {
  expectCode("JURISDICTION_REVIEW_REQUIRED", () => selectApprovedPayRule(rules, { at: "2026-12-01" }));
});

test("draft rules cannot be selected", () => {
  expectCode("JURISDICTION_REVIEW_REQUIRED", () => selectApprovedPayRule([rule({ status: "draft" })], { country: "CA", region: "BC", at: "2026-12-01" }));
});

test("approved status without professional review cannot be selected", () => {
  expectCode("JURISDICTION_REVIEW_REQUIRED", () => selectApprovedPayRule([rule({ review: { status: "pending" } })], { country: "CA", region: "BC", at: "2026-12-01" }));
});

test("future rules do not apply early", () => {
  expectCode("JURISDICTION_REVIEW_REQUIRED", () => selectApprovedPayRule([rule()], { country: "CA", region: "BC", at: "2026-01-01" }));
});

test("CAD/km and USD/mile cannot be mixed", () => {
  expectCode("PAY_RULE_CONFIGURATION_ERROR", () => assertRuleConfiguration(rule({ currency: "USD" })));
  expectCode("PAY_RULE_CONFIGURATION_ERROR", () => assertRuleConfiguration(rule({ currency: "CAD", distanceUnit: "mile" })));
});

test("a valid USD/mile rule remains separate", () => {
  const us = rule({ currency: "USD", distanceUnit: "mile", country: "US", region: "NV", distanceAllowanceCentsPerUnit: null });
  assert.equal(assertRuleConfiguration(us).currency, "USD");
});

test("BC 20 minutes plus 5 km matches the 9.05 policy example", () => {
  const result = calculateTripPay({
    rule: rule(),
    assignment: assignment({ completedAt: "2026-12-01T10:20:00Z", engagedDistance: 5 }),
    perTripPolicyTopUp: true,
  });
  assert.equal(result.tripLegalMinimumCents, 730);
  assert.equal(result.policyTopUpCents, 316);
  assert.equal(result.distanceAllowanceCents, 175);
  assert.equal(result.totalPayCents, 905);
});

test("BC team sample keeps legal policy, distance, and tip separate", () => {
  const result = calculateTripPay({
    rule: rule(),
    assignment: assignment({ peakBonusCents: 500, incentiveBonusCents: 100, tipCents: 500, engagedDistance: 2.2 }),
    perTripPolicyTopUp: true,
  });
  assert.equal(result.tripLegalMinimumCents, 1095);
  assert.equal(result.offerEarningsCents, 1014);
  assert.equal(result.policyTopUpCents, 81);
  assert.equal(result.distanceAllowanceCents, 77);
  assert.equal(result.tipCents, 500);
  assert.equal(result.totalPayCents, 1672);
});

test("five minutes earns a prorated minimum, not one hour", () => {
  const result = calculateTripPay({ rule: rule(), assignment: assignment({ completedAt: "2026-12-01T10:05:00Z" }) });
  assert.equal(result.tripLegalMinimumCents, 183);
});

test("cancellation ends engaged time at cancellation", () => {
  const result = calculateTripPay({
    rule: rule(),
    assignment: assignment({ completedAt: null, cancelledAt: "2026-12-01T10:10:00Z" }),
  });
  assert.equal(result.cancelled, true);
  assert.equal(result.engagedSeconds, 600);
});

test("an unfinished assignment cannot be settled", () => {
  expectCode("ENGAGED_TIME_REQUIRED", () => calculateTripPay({ rule: rule(), assignment: assignment({ completedAt: null }) }));
});

test("tips and distance do not reduce the legal minimum", () => {
  const result = calculateTripPay({ rule: rule(), assignment: assignment({ tipCents: 5000, engagedDistance: 50 }) });
  assert.equal(result.tripLegalMinimumCents, 1095);
  assert.equal(result.offerEarningsCents, 414);
});

test("walking does not receive BC's vehicle distance allowance", () => {
  const result = calculateTripPay({ rule: rule(), assignment: assignment({ engagedDistance: 8, transportMode: "walking" }) });
  assert.equal(result.distanceAllowanceCents, 0);
});

test("missing transport mode fails instead of assuming a vehicle", () => {
  expectCode("TRANSPORT_MODE_REQUIRED", () => calculateTripPay({ rule: rule(), assignment: assignment({ transportMode: null }) }));
});

test("missing engaged distance fails instead of silently paying zero", () => {
  expectCode("ENGAGED_DISTANCE_REQUIRED", () => calculateTripPay({ rule: rule(), assignment: assignment({ engagedDistance: null }) }));
});

test("mismatched distance units fail closed", () => {
  expectCode("DISTANCE_UNIT_MISMATCH", () => calculateTripPay({ rule: rule(), assignment: assignment({ distanceUnit: "mile", engagedDistance: 2 }) }));
});

test("Ontario uses work-assessment top-up and no BC distance allowance", () => {
  const result = calculateTripPay({ rule: ontario, assignment: assignment({ basePayCents: 500, engagedDistance: null }) });
  assert.equal(result.tripLegalMinimumCents, 898);
  assert.equal(result.legalTopUpCents, 398);
  assert.equal(result.policyTopUpCents, 0);
  assert.equal(result.distanceAllowanceCents, 0);
  assert.equal(result.totalPayCents, 898);
});

test("pay-period top-up covers the whole period", () => {
  const second = assignment({ acceptedAt: "2026-12-02T10:00:00Z", completedAt: "2026-12-02T10:30:00Z", basePayCents: 0 });
  const result = calculatePayPeriod({ assignments: [assignment({ basePayCents: 0 }), second], rules, country: "CA", region: "BC" });
  assert.equal(result.engagedSeconds, 3600);
  assert.equal(result.minimumRequiredCents, 2189);
  assert.equal(result.legalTopUpCents, 2189);
  assert.equal(result.totalPayCents, 2189);
});

test("higher earnings on one trip can offset another in BC pay-period assessment", () => {
  const high = assignment({ basePayCents: 2500 });
  const low = assignment({ acceptedAt: "2026-12-02T10:00:00Z", completedAt: "2026-12-02T10:30:00Z", basePayCents: 0 });
  const result = calculatePayPeriod({ assignments: [high, low], rules, country: "CA", region: "BC" });
  assert.equal(result.minimumRequiredCents, 2189);
  assert.equal(result.legalTopUpCents, 0);
  assert.equal(result.totalPayCents, 2500);
});

test("per-trip policy top-ups reduce later legal top-up without double counting", () => {
  const result = calculatePayPeriod({ assignments: [assignment()], rules, country: "CA", region: "BC", perTripPolicyTopUp: true });
  assert.equal(result.policyTopUpCents, 681);
  assert.equal(result.legalTopUpCents, 0);
  assert.equal(result.totalPayCents, 1095);
});

test("already paid legal top-ups are not paid twice", () => {
  const result = calculatePayPeriod({ assignments: [assignment()], rules, country: "CA", region: "BC", legalTopUpAlreadyPaidCents: 200 });
  assert.equal(result.legalTopUpCents, 481);
});

test("overlapping engaged intervals count only once for the BC period minimum", () => {
  const first = assignment({ completedAt: "2026-12-01T11:00:00Z", basePayCents: 1000 });
  const second = assignment({ acceptedAt: "2026-12-01T10:30:00Z", completedAt: "2026-12-01T11:30:00Z", basePayCents: 1000 });
  const result = calculatePayPeriod({ assignments: [first, second], rules, country: "CA", region: "BC" });
  assert.equal(result.engagedSeconds, 5400);
  assert.equal(result.minimumRequiredCents, 3284);
  assert.equal(result.offerEarningsCents, 2000);
  assert.equal(result.legalTopUpCents, 1284);
});

test("a rate change during a week splits the engaged-time calculation", () => {
  const crossing = assignment({
    acceptedAt: "2026-06-01T06:00:00Z",
    completedAt: "2026-06-01T08:00:00Z",
    basePayCents: 0,
  });
  const result = calculatePayPeriod({ assignments: [crossing], rules, country: "CA", region: "BC" });
  assert.equal(result.engagedSegments.length, 2);
  assert.equal(result.minimumRequiredCents, 4332);
  assert.equal(result.legalTopUpCents, 4332);
});

test("period rounding happens once instead of summing rounded trip minimums", () => {
  const oneSecondTrips = [0, 2, 4].map((offset) => assignment({
    acceptedAt: `2026-12-01T10:00:0${offset}Z`,
    completedAt: `2026-12-01T10:00:0${offset + 1}Z`,
    basePayCents: 0,
  }));
  const result = calculatePayPeriod({ assignments: oneSecondTrips, rules, country: "CA", region: "BC" });
  assert.equal(result.trips.every((trip) => trip.tripLegalMinimumCents === 1), true);
  assert.equal(result.minimumRequiredCents, 2);
});

test("closed statements cannot be recalculated", () => {
  expectCode("PAY_STATEMENT_CLOSED", () => calculatePayPeriod({ assignments: [assignment()], rules, country: "CA", region: "BC", statementStatus: "paid" }));
});

test("Vancouver pay weeks use historical UTC-8 before the 2026 change", () => {
  const period = getWeeklyPayPeriod({ at: "2026-01-15T20:00:00Z" });
  assert.equal(period.startAt, "2026-01-11T08:00:00.000Z");
  assert.equal(period.endAt, "2026-01-18T08:00:00.000Z");
});

test("Vancouver pay weeks handle the March 2026 transition", () => {
  const period = getWeeklyPayPeriod({ at: "2026-03-10T20:00:00Z" });
  assert.equal(period.startAt, "2026-03-08T08:00:00.000Z");
  assert.equal(period.endAt, "2026-03-15T07:00:00.000Z");
});

test("Vancouver pay weeks use UTC-7 after the March 2026 transition", () => {
  const period = getWeeklyPayPeriod({ at: "2026-12-10T20:00:00Z" });
  assert.equal(period.startAt, "2026-12-06T07:00:00.000Z");
  assert.equal(period.endAt, "2026-12-13T07:00:00.000Z");
});

test("an invalid IANA time zone is rejected", () => {
  expectCode("INVALID_PAY_INPUT", () => getWeeklyPayPeriod({ at: "2026-12-10", timeZone: "Vancouver" }));
});
