import { PayRuleError, normalizeJurisdiction, selectApprovedPayRule } from "./pay-rules.js";

export function mapPayRuleRow(row) {
  return {
    id: row.id,
    version: row.version,
    country: row.country,
    region: row.region,
    effectiveFrom: row.effective_from,
    effectiveTo: row.effective_to,
    status: row.status,
    currency: row.currency,
    distanceUnit: row.distance_unit,
    hourlyMinimumCents: Math.round(Number(row.hourly_minimum) * 100),
    distanceAllowanceCentsPerUnit:
      row.distance_allowance == null ? null : Math.round(Number(row.distance_allowance) * 100),
    minimumWageAssessment: row.minimum_wage_assessment,
    review: {
      status: row.review_status,
      reviewerName: row.reviewer_name,
      reviewedAt: row.reviewed_at,
      reference: row.review_reference,
    },
  };
}

async function approvedRows(pool, where, params) {
  let result;
  try {
    result = await pool.query(
      `SELECT * FROM pay_rule_versions
       WHERE status = 'approved' AND review_status = 'approved' AND ${where}`,
      params,
    );
  } catch (error) {
    throw new PayRuleError(
      "PAY_RULE_UNAVAILABLE",
      "The approved driver-pay registry is unavailable; commercial driver work is blocked.",
    );
  }
  return result.rows.map(mapPayRuleRow);
}

export async function getApprovedPayRule(pool, { country, region, at = new Date() }) {
  const jurisdiction = normalizeJurisdiction(country, region);
  const rows = await approvedRows(
    pool,
    "country = $1 AND region = $2 AND effective_from <= $3 AND (effective_to IS NULL OR effective_to > $3)",
    [jurisdiction.country, jurisdiction.region, at],
  );
  return selectApprovedPayRule(rows, { ...jurisdiction, at });
}

export async function requireOrderPayRule(pool, order, at = new Date()) {
  if (!order?.country || !order?.province || !order?.pay_rule_version_id) {
    throw new PayRuleError(
      "JURISDICTION_REVIEW_REQUIRED",
      "This order has no explicit approved jurisdiction and rule version; driver work is blocked.",
    );
  }
  const rows = await approvedRows(
    pool,
    "id = $1 AND country = $2 AND region = $3 AND effective_from <= $4 AND (effective_to IS NULL OR effective_to > $4)",
    [order.pay_rule_version_id, String(order.country).toUpperCase(), String(order.province).toUpperCase(), at],
  );
  if (rows.length !== 1 || rows[0].id !== order.pay_rule_version_id) {
    throw new PayRuleError(
      "JURISDICTION_REVIEW_REQUIRED",
      "The order's approved rule version does not cover this driver action.",
    );
  }
  return selectApprovedPayRule(rows, {
    country: order.country,
    region: order.province,
    at,
  });
}
