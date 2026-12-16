import { calculatePayPeriod, calculateTripPay, getWeeklyPayPeriod, PayRuleError } from "./pay-rules.js";
import { mapPayRuleRow, requireOrderPayRule } from "./pay-rule-store.js";

function cents(value) {
  const number = Number(value || 0);
  if (!Number.isFinite(number)) throw new PayRuleError("INVALID_PAY_INPUT", "Invalid stored currency amount.");
  return Math.round(number * 100);
}

function dollars(value) {
  return (Number(value || 0) / 100).toFixed(2);
}

function assignmentFromRow(row) {
  return {
    acceptedAt: row.accepted_at,
    completedAt: row.completed_at,
    cancelledAt: row.cancelled_at,
    engagedDistance: row.engaged_distance == null ? null : Number(row.engaged_distance),
    distanceUnit: row.distance_unit,
    transportMode: row.transport_mode,
    basePayCents: cents(row.base_pay),
    peakBonusCents: cents(row.peak_bonus),
    incentiveBonusCents: cents(row.incentive_bonus),
    tipCents: cents(row.tip),
  };
}

export async function settleDriverOrder(pool, {
  orderId,
  status,
  endedAt = new Date(),
  engagedDistance,
  distanceUnit,
  transportMode,
  perTripPolicyTopUp = false,
  cancellationShare = 0.25,
}) {
  if (!["delivered", "cancelled"].includes(status)) {
    throw new PayRuleError("INVALID_PAY_INPUT", "Driver settlement requires delivered or cancelled status.");
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [orderId]);
    const order = result.rows[0];
    if (!order) {
      const error = new Error("Order not found");
      error.status = 404;
      throw error;
    }
    const cancelled = status === "cancelled";
    const existingEnd = cancelled ? order.cancelled_at : order.delivered_at;
    const end = existingEnd || endedAt;

    if (!order.driver_id || !order.driver_accepted_at) {
      if (!cancelled) {
        throw new PayRuleError("DRIVER_ACCEPTANCE_REQUIRED", "A delivered order needs a driver and an engaged-time start.");
      }
      await client.query(
        "UPDATE orders SET status = $2, cancelled_at = COALESCE(cancelled_at, $3) WHERE id = $1",
        [orderId, status, end],
      );
      await client.query("COMMIT");
      return { settled: false, reason: "cancelled_before_driver_acceptance" };
    }

    const existing = await client.query("SELECT calculation FROM driver_pay_assignments WHERE order_id = $1", [orderId]);
    if (existing.rows[0]) {
      const timestampColumn = cancelled ? "cancelled_at" : "delivered_at";
      await client.query(
        `UPDATE orders SET status = $2, ${timestampColumn} = COALESCE(${timestampColumn}, $3) WHERE id = $1`,
        [orderId, status, end],
      );
      await client.query("COMMIT");
      return { settled: true, idempotent: true, calculation: existing.rows[0].calculation };
    }

    const rule = await requireOrderPayRule(client, order, new Date(order.driver_accepted_at));
    const calculation = calculateTripPay({
      rule,
      assignment: {
        acceptedAt: order.driver_accepted_at,
        completedAt: cancelled ? null : end,
        cancelledAt: cancelled ? end : null,
        engagedDistance: engagedDistance ?? order.engaged_distance,
        distanceUnit: distanceUnit || order.distance_unit,
        transportMode: transportMode || order.transport_mode,
        // Cancelled after the driver accepted: the driver keeps a share of the trip offer (25%, or 50% for
        // Founding and Platinum drivers), never less than the legal minimum for their engaged time (top-up below).
        // The tip is paid in full whenever the customer was actually charged it.
        basePayCents: cancelled ? Math.round(cents(order.driver_base_pay) * cancellationShare) : cents(order.driver_base_pay),
        peakBonusCents: cancelled ? Math.round(cents(order.driver_peak_bonus) * cancellationShare) : cents(order.driver_peak_bonus),
        incentiveBonusCents: cancelled ? 0 : cents(order.driver_incentive_bonus),
        tipCents: cancelled ? cents(order.tip_charged) : cents(order.tip),
      },
      perTripPolicyTopUp,
    });

    await client.query(
      `INSERT INTO driver_pay_assignments (
         order_id, driver_id, pay_rule_version_id, country, region, currency, distance_unit,
         accepted_at, completed_at, cancelled_at, engaged_distance, transport_mode,
         base_pay, peak_bonus, incentive_bonus, tip, calculation
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [
        orderId, order.driver_id, rule.id, order.country, order.province, rule.currency, rule.distanceUnit,
        order.driver_accepted_at, cancelled ? null : end, cancelled ? end : null,
        calculation.engagedDistance, transportMode || order.transport_mode,
        dollars(calculation.basePayCents), dollars(calculation.peakBonusCents),
        dollars(calculation.incentiveBonusCents), dollars(calculation.tipCents), JSON.stringify(calculation),
      ],
    );

    const timestampColumn = cancelled ? "cancelled_at" : "delivered_at";
    await client.query(
      `UPDATE orders SET
         status = $2, ${timestampColumn} = COALESCE(${timestampColumn}, $3),
         engaged_distance = $4, transport_mode = $5,
         driver_base_pay = $6, driver_peak_bonus = $7, driver_incentive_bonus = $8,
         driver_distance_pay = $9, driver_time_pay = $10,
         driver_legal_top_up = $11, driver_policy_top_up = $12,
         driver_total = $13, pay_calculation = $14,
         biteful_net = ROUND((COALESCE(total,0) - (COALESCE(subtotal,0) - COALESCE(commission_amount,0)) - $13::numeric - COALESCE(tax,0))::numeric, 2)
       WHERE id = $1`,
      [
        orderId, status, end, calculation.engagedDistance, transportMode || order.transport_mode,
        dollars(calculation.basePayCents), dollars(calculation.peakBonusCents), dollars(calculation.incentiveBonusCents),
        dollars(calculation.distanceAllowanceCents), dollars(calculation.tripLegalMinimumCents),
        dollars(calculation.legalTopUpCents), dollars(calculation.policyTopUpCents),
        dollars(calculation.totalPayCents), JSON.stringify(calculation),
      ],
    );
    await client.query("COMMIT");
    return { settled: true, idempotent: false, calculation };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function calculateDriverStatement(pool, {
  driverId,
  at = new Date(),
  timeZone = "America/Vancouver",
  perTripPolicyTopUp = false,
}) {
  const period = getWeeklyPayPeriod({ at, timeZone });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query(
      "SELECT * FROM driver_pay_statements WHERE driver_id = $1 AND period_start = $2 AND period_end = $3 FOR UPDATE",
      [driverId, period.startAt, period.endAt],
    );
    const statementStatus = existing.rows[0]?.status || "draft";
    const [assignmentResult, ruleResult] = await Promise.all([
      client.query(
        `SELECT * FROM driver_pay_assignments
         WHERE driver_id = $1 AND accepted_at >= $2 AND accepted_at < $3
         ORDER BY accepted_at, id`,
        [driverId, period.startAt, period.endAt],
      ),
      client.query("SELECT * FROM pay_rule_versions WHERE status = 'approved' AND review_status = 'approved'"),
    ]);
    if (!assignmentResult.rows.length) {
      throw new PayRuleError("ENGAGED_TIME_REQUIRED", "No settled assignments exist in this pay period.");
    }
    const jurisdictions = new Set(assignmentResult.rows.map((row) => `${row.country}/${row.region}`));
    const currencies = new Set(assignmentResult.rows.map((row) => row.currency));
    if (jurisdictions.size !== 1 || currencies.size !== 1) {
      throw new PayRuleError("JURISDICTION_REVIEW_REQUIRED", "One statement cannot mix jurisdictions or currencies.");
    }
    const first = assignmentResult.rows[0];
    const calculation = calculatePayPeriod({
      assignments: assignmentResult.rows.map(assignmentFromRow),
      rules: ruleResult.rows.map(mapPayRuleRow),
      country: first.country,
      region: first.region,
      statementStatus,
      perTripPolicyTopUp,
    });
    const statement = await client.query(
      `INSERT INTO driver_pay_statements (
         driver_id, period_start, period_end, time_zone, currency, status, calculation,
         engaged_seconds, offer_earnings, legal_top_up, policy_top_up, distance_allowance, tips, total_pay
       ) VALUES ($1,$2,$3,$4,$5,'draft',$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (driver_id, period_start, period_end) DO UPDATE SET
         time_zone = EXCLUDED.time_zone, currency = EXCLUDED.currency, calculation = EXCLUDED.calculation,
         engaged_seconds = EXCLUDED.engaged_seconds, offer_earnings = EXCLUDED.offer_earnings,
         legal_top_up = EXCLUDED.legal_top_up, policy_top_up = EXCLUDED.policy_top_up,
         distance_allowance = EXCLUDED.distance_allowance, tips = EXCLUDED.tips, total_pay = EXCLUDED.total_pay
       WHERE driver_pay_statements.status = 'draft'
       RETURNING *`,
      [
        driverId, period.startAt, period.endAt, timeZone, first.currency, JSON.stringify(calculation),
        calculation.engagedSeconds, dollars(calculation.offerEarningsCents),
        dollars(calculation.legalTopUpCents), dollars(calculation.policyTopUpCents),
        dollars(calculation.distanceAllowanceCents), dollars(calculation.tipCents), dollars(calculation.totalPayCents),
      ],
    );
    if (!statement.rows[0]) {
      throw new PayRuleError("PAY_STATEMENT_CLOSED", "A closed or paid statement cannot be recalculated.");
    }
    await client.query("COMMIT");
    return { period, calculation, statement: statement.rows[0] };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
