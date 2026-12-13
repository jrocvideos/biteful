function requiredText(value, maximumLength = 300) {
  const text = String(value || "").trim();
  if (!text || text.length > maximumLength) return null;
  return text;
}

export function registerPayAdminRoutes({ app, pool, auth, calculateDriverStatement, runtime }) {
  const requireAdmin = async (req, res, next) => {
    try {
      const result = await pool.query("SELECT role FROM users WHERE id = $1 AND is_active = TRUE", [req.user.id]);
      if (result.rows[0]?.role !== "admin") return res.status(403).json({ error: "Administrator access required." });
      next();
    } catch {
      res.status(503).json({ error: "Administrator verification is unavailable." });
    }
  };

  app.get("/api/admin/pay-rules", auth, requireAdmin, async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id, country, region, version, effective_from, effective_to, currency,
                distance_unit, hourly_minimum, distance_allowance, minimum_wage_assessment,
                status, review_status, reviewer_name, reviewer_role, reviewed_at,
                review_reference, source_urls, created_at
         FROM pay_rule_versions ORDER BY country, region, effective_from, version`,
      );
      res.json({ rules: result.rows });
    } catch {
      res.status(503).json({ error: "Pay-rule registry is unavailable." });
    }
  });

  app.post("/api/admin/pay-rules/:id/approve", auth, requireAdmin, async (req, res) => {
    const reviewerName = requiredText(req.body.reviewer_name, 200);
    const reviewerRole = requiredText(req.body.reviewer_role, 200);
    const reviewReference = requiredText(req.body.review_reference, 500);
    if (!reviewerName || !reviewerRole || !reviewReference) {
      return res.status(422).json({ error: "reviewer_name, reviewer_role, and review_reference are required." });
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const current = await client.query("SELECT * FROM pay_rule_versions WHERE id = $1 FOR UPDATE", [req.params.id]);
      const rule = current.rows[0];
      if (!rule) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "Pay-rule version not found." });
      }
      if (rule.status === "approved") {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "Approved pay-rule versions are immutable." });
      }
      if (!Array.isArray(rule.source_urls) || !rule.source_urls.length) {
        await client.query("ROLLBACK");
        return res.status(422).json({ error: "At least one legal source URL is required before approval." });
      }

      const updated = await client.query(
        `UPDATE pay_rule_versions
         SET status = 'approved', review_status = 'approved', reviewer_name = $2,
             reviewer_role = $3, reviewed_at = NOW(), reviewed_by = $4, review_reference = $5
         WHERE id = $1 AND status = 'draft'
         RETURNING id, country, region, version, effective_from, status, review_status, reviewed_at`,
        [req.params.id, reviewerName, reviewerRole, req.user.id, reviewReference],
      );
      await client.query(
        `INSERT INTO pay_rule_approval_audit
           (pay_rule_version_id, approved_by, reviewer_name, reviewer_role, review_reference, source_urls)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [req.params.id, req.user.id, reviewerName, reviewerRole, reviewReference, rule.source_urls],
      );
      await client.query("COMMIT");
      res.json({ rule: updated.rows[0] });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      res.status(409).json({ error: "The rule could not be approved; no approval was recorded." });
    } finally {
      client.release();
    }
  });

  app.get("/api/drivers/pay-statements", auth, async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id, period_start, period_end, time_zone, currency, status, engaged_seconds,
                offer_earnings, legal_top_up, policy_top_up, distance_allowance, tips,
                total_pay, calculation, created_at, closed_at, paid_at
         FROM driver_pay_statements WHERE driver_id = $1 ORDER BY period_start DESC`,
        [req.user.id],
      );
      res.json({ statements: result.rows });
    } catch {
      res.status(503).json({ error: "Driver-pay statements are unavailable." });
    }
  });

  app.post("/api/admin/drivers/:driverId/pay-statements/calculate", auth, requireAdmin, async (req, res) => {
    try {
      const result = await calculateDriverStatement(pool, {
        driverId: req.params.driverId,
        at: req.body.at || new Date(),
        timeZone: req.body.time_zone || "America/Vancouver",
        perTripPolicyTopUp: runtime.perTripPolicyTopUp,
      });
      res.json(result);
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message, code: error.code });
    }
  });

  app.post("/api/admin/pay-statements/:id/close", auth, requireAdmin, async (req, res) => {
    try {
      const result = await pool.query(
        `UPDATE driver_pay_statements SET status = 'closed', closed_at = NOW()
         WHERE id = $1 AND status = 'draft'
         RETURNING id, driver_id, period_start, period_end, currency, status, total_pay, closed_at`,
        [req.params.id],
      );
      if (!result.rows[0]) return res.status(409).json({ error: "Only a draft statement can be closed.", code: "PAY_STATEMENT_CLOSED" });
      res.json({ statement: result.rows[0] });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message, code: error.code });
    }
  });

  app.get("/api/admin/finance/driver-pay", auth, requireAdmin, async (req, res) => {
    const startAt = new Date(req.query.start_at);
    const endAt = new Date(req.query.end_at);
    if (!Number.isFinite(startAt.getTime()) || !Number.isFinite(endAt.getTime()) || endAt <= startAt) {
      return res.status(422).json({ error: "Valid start_at and end_at timestamps are required." });
    }
    try {
      const result = await pool.query(
        `SELECT currency, status, COUNT(*)::int AS statements,
                COALESCE(SUM(engaged_seconds),0)::bigint AS engaged_seconds,
                COALESCE(SUM(offer_earnings),0)::float AS offer_earnings,
                COALESCE(SUM(legal_top_up),0)::float AS legal_top_up,
                COALESCE(SUM(policy_top_up),0)::float AS policy_top_up,
                COALESCE(SUM(distance_allowance),0)::float AS distance_allowance,
                COALESCE(SUM(tips),0)::float AS tips,
                COALESCE(SUM(total_pay),0)::float AS total_pay
         FROM driver_pay_statements
         WHERE period_start >= $1 AND period_start < $2
         GROUP BY currency, status ORDER BY currency, status`,
        [startAt, endAt],
      );
      res.json({ start_at: startAt, end_at: endAt, totals: result.rows });
    } catch {
      res.status(503).json({ error: "Driver-pay finance reporting is unavailable." });
    }
  });
}
