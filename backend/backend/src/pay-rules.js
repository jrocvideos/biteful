const CLOSED_STATEMENT_STATUSES = new Set(["closed", "paid", "locked"]);
const SUPPORTED_CURRENCIES = new Set(["CAD", "USD"]);
const SUPPORTED_DISTANCE_UNITS = new Set(["km", "mile"]);

export class PayRuleError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = "PayRuleError";
    this.code = code;
    this.status = code === "PAY_STATEMENT_CLOSED" ? 409 : code === "PAY_RULE_UNAVAILABLE" ? 503 : 422;
    this.details = details;
  }
}

function asDate(value, field) {
  const date = value instanceof Date ? new Date(value) : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new PayRuleError("INVALID_PAY_INPUT", `${field} must be a valid date.`);
  }
  return date;
}

function asNonNegativeInteger(value, field) {
  const number = Number(value ?? 0);
  if (!Number.isSafeInteger(number) || number < 0) {
    throw new PayRuleError("INVALID_PAY_INPUT", `${field} must be a non-negative integer number of cents.`);
  }
  return number;
}

function asNonNegativeNumber(value, field) {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number) || number < 0) {
    throw new PayRuleError("INVALID_PAY_INPUT", `${field} must be a non-negative number.`);
  }
  return number;
}

export function normalizeJurisdiction(country, region) {
  const normalizedCountry = String(country || "").trim().toUpperCase();
  const normalizedRegion = String(region || "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(normalizedCountry) || !/^[A-Z]{2,3}$/.test(normalizedRegion)) {
    throw new PayRuleError(
      "JURISDICTION_REVIEW_REQUIRED",
      "A specific country and region are required before driver work can be offered.",
    );
  }
  return { country: normalizedCountry, region: normalizedRegion };
}

export function assertRuleConfiguration(rule) {
  if (!rule || typeof rule !== "object") {
    throw new PayRuleError("JURISDICTION_REVIEW_REQUIRED", "No driver-pay rule is configured.");
  }
  normalizeJurisdiction(rule.country, rule.region);
  if (!SUPPORTED_CURRENCIES.has(rule.currency)) {
    throw new PayRuleError("PAY_RULE_CONFIGURATION_ERROR", "Pay rules must explicitly use CAD or USD.");
  }
  if (!SUPPORTED_DISTANCE_UNITS.has(rule.distanceUnit)) {
    throw new PayRuleError("PAY_RULE_CONFIGURATION_ERROR", "Pay rules must explicitly use km or mile.");
  }
  if ((rule.currency === "CAD") !== (rule.distanceUnit === "km")) {
    throw new PayRuleError(
      "PAY_RULE_CONFIGURATION_ERROR",
      "CAD rules use km and USD rules use mile; mixed currency/unit rules are not allowed.",
    );
  }
  if (!Number.isSafeInteger(rule.hourlyMinimumCents) || rule.hourlyMinimumCents <= 0) {
    throw new PayRuleError("PAY_RULE_CONFIGURATION_ERROR", "An hourly minimum in integer cents is required.");
  }
  if (
    rule.distanceAllowanceCentsPerUnit != null &&
    (!Number.isSafeInteger(rule.distanceAllowanceCentsPerUnit) || rule.distanceAllowanceCentsPerUnit < 0)
  ) {
    throw new PayRuleError("PAY_RULE_CONFIGURATION_ERROR", "Distance allowance must be non-negative integer cents.");
  }
  if (!["pay_period", "work_assignment"].includes(rule.minimumWageAssessment)) {
    throw new PayRuleError("PAY_RULE_CONFIGURATION_ERROR", "Minimum-wage assessment must be pay_period or work_assignment.");
  }
  asDate(rule.effectiveFrom, "effectiveFrom");
  if (rule.effectiveTo) asDate(rule.effectiveTo, "effectiveTo");
  return rule;
}

export function isProfessionallyApproved(rule) {
  return Boolean(
    rule &&
    rule.status === "approved" &&
    rule.review?.status === "approved" &&
    String(rule.review.reviewerName || "").trim() &&
    String(rule.review.reviewedAt || "").trim() &&
    Number.isFinite(new Date(rule.review.reviewedAt).getTime()) &&
    String(rule.review.reference || "").trim()
  );
}

export function selectApprovedPayRule(rules, { country, region, at = new Date() }) {
  const jurisdiction = normalizeJurisdiction(country, region);
  const instant = asDate(at, "at");
  const candidates = rules
    .filter((rule) => rule.country === jurisdiction.country && rule.region === jurisdiction.region)
    .filter((rule) => isProfessionallyApproved(rule))
    .map((rule) => assertRuleConfiguration(rule))
    .filter((rule) => {
      const starts = asDate(rule.effectiveFrom, "effectiveFrom");
      const ends = rule.effectiveTo ? asDate(rule.effectiveTo, "effectiveTo") : null;
      return starts <= instant && (!ends || instant < ends);
    })
    .sort((a, b) => {
      const effectiveDifference = new Date(b.effectiveFrom) - new Date(a.effectiveFrom);
      return effectiveDifference || Number(b.version || 0) - Number(a.version || 0);
    });

  if (!candidates.length) {
    throw new PayRuleError(
      "JURISDICTION_REVIEW_REQUIRED",
      `No professionally approved driver-pay rule covers ${jurisdiction.country}-${jurisdiction.region} at this time.`,
      { ...jurisdiction, at: instant.toISOString() },
    );
  }
  if (
    candidates[1] &&
    new Date(candidates[0].effectiveFrom).getTime() === new Date(candidates[1].effectiveFrom).getTime() &&
    Number(candidates[0].version || 0) === Number(candidates[1].version || 0)
  ) {
    throw new PayRuleError("PAY_RULE_CONFIGURATION_ERROR", "Overlapping approved rule versions are ambiguous.");
  }
  return candidates[0];
}

function assignmentInterval(assignment) {
  const acceptedAt = asDate(assignment.acceptedAt, "acceptedAt");
  const endValue = assignment.cancelledAt || assignment.completedAt;
  if (!endValue) {
    throw new PayRuleError("ENGAGED_TIME_REQUIRED", "A completion or cancellation timestamp is required.");
  }
  const endedAt = asDate(endValue, "completedAt/cancelledAt");
  if (endedAt < acceptedAt) {
    throw new PayRuleError("INVALID_PAY_INPUT", "Engaged work cannot end before it was accepted.");
  }
  return { acceptedAt, endedAt, engagedSeconds: Math.floor((endedAt - acceptedAt) / 1000) };
}

function distancePayFor(rule, assignment) {
  const rate = rule.distanceAllowanceCentsPerUnit;
  if (!rate) return { distanceAllowanceCents: 0, engagedDistance: 0 };
  const transportMode = String(assignment.transportMode || "").trim().toLowerCase();
  if (!transportMode) {
    throw new PayRuleError("TRANSPORT_MODE_REQUIRED", "Transport mode is required before distance allowance can be calculated.");
  }
  if (transportMode === "walking") {
    const engagedDistance = asNonNegativeNumber(assignment.engagedDistance, "engagedDistance");
    return { distanceAllowanceCents: 0, engagedDistance };
  }
  if (assignment.engagedDistance == null || assignment.engagedDistance === "") {
    throw new PayRuleError("ENGAGED_DISTANCE_REQUIRED", `Engaged distance in ${rule.distanceUnit} is required.`);
  }
  const engagedDistance = asNonNegativeNumber(assignment.engagedDistance, "engagedDistance");
  if (assignment.distanceUnit && assignment.distanceUnit !== rule.distanceUnit) {
    throw new PayRuleError("DISTANCE_UNIT_MISMATCH", `Distance must be supplied in ${rule.distanceUnit}.`);
  }
  return {
    distanceAllowanceCents: Math.round(engagedDistance * rate),
    engagedDistance,
  };
}

export function calculateTripPay({ rule, assignment, perTripPolicyTopUp = false }) {
  assertRuleConfiguration(rule);
  if (!isProfessionallyApproved(rule)) {
    throw new PayRuleError("JURISDICTION_REVIEW_REQUIRED", "Driver pay cannot use an unapproved rule.");
  }
  const interval = assignmentInterval(assignment);
  const basePayCents = asNonNegativeInteger(assignment.basePayCents, "basePayCents");
  const peakBonusCents = asNonNegativeInteger(assignment.peakBonusCents, "peakBonusCents");
  const incentiveBonusCents = asNonNegativeInteger(assignment.incentiveBonusCents, "incentiveBonusCents");
  const tipCents = asNonNegativeInteger(assignment.tipCents, "tipCents");
  const offerEarningsCents = basePayCents + peakBonusCents + incentiveBonusCents;
  const minimumWageRateSecondsCents = rule.hourlyMinimumCents * interval.engagedSeconds;
  const tripLegalMinimumCents = Math.ceil(minimumWageRateSecondsCents / 3600);
  const shortfallCents = Math.max(0, tripLegalMinimumCents - offerEarningsCents);
  const legalTopUpCents = rule.minimumWageAssessment === "work_assignment" ? shortfallCents : 0;
  const policyTopUpCents =
    rule.minimumWageAssessment === "pay_period" && perTripPolicyTopUp ? shortfallCents : 0;
  const { distanceAllowanceCents, engagedDistance } = distancePayFor(rule, assignment);
  const totalPayCents =
    offerEarningsCents + legalTopUpCents + policyTopUpCents + distanceAllowanceCents + tipCents;

  return {
    ruleVersionId: rule.id,
    currency: rule.currency,
    distanceUnit: rule.distanceUnit,
    acceptedAt: interval.acceptedAt.toISOString(),
    endedAt: interval.endedAt.toISOString(),
    cancelled: Boolean(assignment.cancelledAt),
    engagedSeconds: interval.engagedSeconds,
    engagedDistance,
    basePayCents,
    peakBonusCents,
    incentiveBonusCents,
    offerEarningsCents,
    tripLegalMinimumCents,
    minimumWageRateSecondsCents,
    legalTopUpCents,
    policyTopUpCents,
    distanceAllowanceCents,
    tipCents,
    totalPayCents,
  };
}

function mergeIntervals(intervals) {
  const sorted = intervals
    .map(({ acceptedAt, endedAt }) => ({ start: acceptedAt.getTime(), end: endedAt.getTime() }))
    .filter(({ start, end }) => end > start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const interval of sorted) {
    const previous = merged.at(-1);
    if (!previous || interval.start > previous.end) merged.push({ ...interval });
    else previous.end = Math.max(previous.end, interval.end);
  }
  return merged;
}

function legalMinimumForIntervals(intervals, rules, jurisdiction) {
  const boundaries = new Set(
    rules.flatMap((rule) => [new Date(rule.effectiveFrom).getTime(), rule.effectiveTo ? new Date(rule.effectiveTo).getTime() : null])
      .filter(Number.isFinite),
  );
  let engagedSeconds = 0;
  let minimumWageRateSecondsCents = 0;
  const segments = [];

  for (const interval of mergeIntervals(intervals)) {
    const cuts = [interval.start, ...[...boundaries].filter((cut) => cut > interval.start && cut < interval.end), interval.end]
      .sort((a, b) => a - b);
    for (let index = 0; index < cuts.length - 1; index += 1) {
      const start = cuts[index];
      const end = cuts[index + 1];
      const rule = selectApprovedPayRule(rules, { ...jurisdiction, at: new Date(start) });
      const seconds = Math.floor((end - start) / 1000);
      engagedSeconds += seconds;
      minimumWageRateSecondsCents += seconds * rule.hourlyMinimumCents;
      segments.push({ startAt: new Date(start).toISOString(), endAt: new Date(end).toISOString(), ruleVersionId: rule.id, engagedSeconds: seconds });
    }
  }
  return { engagedSeconds, minimumWageRateSecondsCents, segments };
}

export function calculatePayPeriod({
  assignments,
  rules,
  country,
  region,
  statementStatus = "draft",
  perTripPolicyTopUp = false,
  legalTopUpAlreadyPaidCents = 0,
}) {
  if (CLOSED_STATEMENT_STATUSES.has(String(statementStatus).toLowerCase())) {
    throw new PayRuleError("PAY_STATEMENT_CLOSED", "A closed or paid statement cannot be recalculated.");
  }
  if (!Array.isArray(assignments) || !assignments.length) {
    throw new PayRuleError("ENGAGED_TIME_REQUIRED", "At least one completed or cancelled assignment is required.");
  }
  const jurisdiction = normalizeJurisdiction(country, region);
  const trips = assignments.map((assignment) => {
    const rule = selectApprovedPayRule(rules, { ...jurisdiction, at: assignment.acceptedAt });
    return calculateTripPay({ rule, assignment, perTripPolicyTopUp });
  });
  const currencies = new Set(trips.map((trip) => trip.currency));
  if (currencies.size !== 1) {
    throw new PayRuleError("CURRENCY_MISMATCH", "A pay statement cannot mix currencies.");
  }

  const sum = (field) => trips.reduce((total, trip) => total + trip[field], 0);
  const offerEarningsCents = sum("offerEarningsCents");
  const policyTopUpCents = sum("policyTopUpCents");
  const assignmentLegalTopUpCents = sum("legalTopUpCents");
  const distanceAllowanceCents = sum("distanceAllowanceCents");
  const tipCents = sum("tipCents");
  const intervalResult = legalMinimumForIntervals(
    assignments.map((assignment) => assignmentInterval(assignment)),
    rules,
    jurisdiction,
  );
  const assessmentMethods = new Set(trips.map((trip) => {
    const rule = rules.find((candidate) => candidate.id === trip.ruleVersionId);
    return rule.minimumWageAssessment;
  }));
  if (assessmentMethods.size !== 1) {
    throw new PayRuleError("PAY_RULE_CONFIGURATION_ERROR", "One statement cannot mix minimum-wage assessment methods.");
  }
  const payPeriodAssessment = assessmentMethods.has("pay_period");
  const minimumRequiredCents = payPeriodAssessment
    ? Math.ceil(intervalResult.minimumWageRateSecondsCents / 3600)
    : sum("tripLegalMinimumCents");
  const unpaidMinimumCents = payPeriodAssessment
    ? Math.max(0, minimumRequiredCents - offerEarningsCents - policyTopUpCents)
    : assignmentLegalTopUpCents;
  const alreadyPaidCents = asNonNegativeInteger(legalTopUpAlreadyPaidCents, "legalTopUpAlreadyPaidCents");
  const legalTopUpCents = Math.max(0, unpaidMinimumCents - alreadyPaidCents);
  const totalPayCents =
    offerEarningsCents + policyTopUpCents + legalTopUpCents + distanceAllowanceCents + tipCents;

  return {
    country: jurisdiction.country,
    region: jurisdiction.region,
    currency: trips[0].currency,
    engagedSeconds: intervalResult.engagedSeconds,
    engagedSegments: intervalResult.segments,
    minimumRequiredCents,
    offerEarningsCents,
    policyTopUpCents,
    legalTopUpCents,
    distanceAllowanceCents,
    tipCents,
    totalPayCents,
    trips,
  };
}

const VANCOUVER_PERMANENT_TIME_START_MS = Date.parse("2026-03-08T10:00:00Z");

function runtimeTimeZone(date, timeZone) {
  // BC kept UTC-7 after its final clock change on March 8, 2026. Some runtimes still ship
  // pre-2026 IANA data, so use Yukon's IANA zone (also permanent UTC-7) for later instants.
  // Earlier instants always use America/Vancouver's real historical DST rules.
  // Source: https://www2.gov.bc.ca/gov/content/governments/celebrating-british-columbia/daylight-saving-time
  if (timeZone === "America/Vancouver" && date.getTime() >= VANCOUVER_PERMANENT_TIME_START_MS) {
    return "America/Whitehorse";
  }
  return timeZone;
}

function zonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: runtimeTimeZone(date, timeZone),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  return Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, Number(part.value)]));
}

function timeZoneOffsetMs(date, timeZone) {
  const parts = zonedParts(date, timeZone);
  const representedAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return representedAsUtc - Math.floor(date.getTime() / 1000) * 1000;
}

function localWallTimeToUtc(parts, timeZone) {
  const wallTime = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour || 0, parts.minute || 0, parts.second || 0);
  let candidate = wallTime;
  for (let iteration = 0; iteration < 3; iteration += 1) {
    candidate = wallTime - timeZoneOffsetMs(new Date(candidate), timeZone);
  }
  return new Date(candidate);
}

export function getWeeklyPayPeriod({ at = new Date(), timeZone = "America/Vancouver", weekStartsOn = 0 }) {
  const instant = asDate(at, "at");
  if (!Number.isInteger(weekStartsOn) || weekStartsOn < 0 || weekStartsOn > 6) {
    throw new PayRuleError("INVALID_PAY_INPUT", "weekStartsOn must be an integer from 0 through 6.");
  }
  try {
    zonedParts(instant, timeZone);
  } catch {
    throw new PayRuleError("INVALID_PAY_INPUT", "A valid IANA time zone is required.");
  }
  const local = zonedParts(instant, timeZone);
  const localWeekday = new Date(Date.UTC(local.year, local.month - 1, local.day)).getUTCDay();
  const daysSinceStart = (localWeekday - weekStartsOn + 7) % 7;
  const startCalendar = new Date(Date.UTC(local.year, local.month - 1, local.day - daysSinceStart));
  const startAt = localWallTimeToUtc({
    year: startCalendar.getUTCFullYear(),
    month: startCalendar.getUTCMonth() + 1,
    day: startCalendar.getUTCDate(),
  }, timeZone);
  const endCalendar = new Date(startCalendar.getTime() + 7 * 86400000);
  const endAt = localWallTimeToUtc({
    year: endCalendar.getUTCFullYear(),
    month: endCalendar.getUTCMonth() + 1,
    day: endCalendar.getUTCDate(),
  }, timeZone);
  return {
    startAt: startAt.toISOString(),
    endAt: endAt.toISOString(),
    timeZone,
    key: `${startAt.toISOString()}/${endAt.toISOString()}`,
  };
}
