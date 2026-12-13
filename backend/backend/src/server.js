import express from "express";
import cors from "cors";
import { createServer } from "http";
import { Server } from "socket.io";
import pg from "pg";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import dotenv from "dotenv";
import { v4 as uuidv4 } from "uuid";
import Stripe from "stripe";
import { fileURLToPath } from "url";
import { dirname } from "path";
import { callRestaurant, callDriver } from "./ivrs.js";
import { sendSMS } from "./notifications.js";
import nodemailer from "nodemailer";
import {
  assertExternalSideEffectAllowed,
  resolveRuntimeConfig,
  runStartupSafely,
} from "./environment-guard.js";
import { getApprovedPayRule, requireOrderPayRule } from "./pay-rule-store.js";
import { calculateDriverStatement, settleDriverOrder } from "./driver-pay-service.js";
import { registerPayAdminRoutes } from "./pay-admin-routes.js";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

const { Pool } = pg;
const runtime = resolveRuntimeConfig(process.env);
const pool = new Pool({
  connectionString: runtime.databaseUrl,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false
});

const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
const JWT_SECRET = process.env.JWT_SECRET || "biteful-super-secret-jwt-key-2024";

// Boufet Email Service
const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || "smtp.hostinger.com",
  port: 465,
  secure: true,
  auth: {
    user: process.env.SMTP_USER || "support@boufet.com",
    pass: process.env.SMTP_PASS || "Boufet2026!",
  },
});

const sendEmail = async (to, subject, html) => {
  try {
    assertExternalSideEffectAllowed(runtime);
    const info = await transporter.sendMail({
      from: '"Boufet Concierge" <support@boufet.com>',
      to,
      subject,
      html,
    });
    console.log("[EMAIL SENT]", info.messageId);
    return true;
  } catch (error) {
    console.error("[EMAIL ERROR]", error);
    return false;
  }
};

// Shift limits are Boufet operational policy, not jurisdiction-specific wage rules.
const BOUFET_SHIFT_POLICY = Object.freeze({
  maxHours: 12,
  breakAfterHours: 8,
  resetHours: 6
});

app.use(cors());
app.use(express.json());

// Serve static files from public directory
app.use(express.static("public"));

// Auth middleware
const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return res.sendStatus(401);

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) return res.sendStatus(403);
    req.user = user;
    next();
  });
};

// Auth routes
app.post("/api/auth/register", async (req, res) => {
  const { email, password, name, role, phone } = req.body;
  console.log("[REGISTER] Attempt:", email, "Role:", role);
  try {
    const hashedPassword = await bcrypt.hash(password, 10);
    const userId = uuidv4();
    const result = await pool.query(
      "INSERT INTO users (id, email, password_hash, name, role, phone) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, email, name, role",
      [userId, email, hashedPassword, name, role || 'customer', phone]
    );
    const user = result.rows[0];
    const token = jwt.sign({ id: user.id, email: user.email, role: user.role }, JWT_SECRET);

    // Create role-specific profile
    if (role === 'driver') {
      await pool.query("INSERT INTO drivers (user_id, vehicle_type, is_online) VALUES ($1, $2, $3)", [userId, 'car', false]);
    } else if (role === 'restaurant') {
      const { restaurant_name, address } = req.body;
      await pool.query("INSERT INTO restaurants (owner_id, name, address) VALUES ($1, $2, $3)", [userId, restaurant_name, address]);
    }

    console.log("[REGISTER] Success:", user.id);
    res.status(201).json({ user, token });
  } catch (err) {
    console.error("[REGISTER] Error:", err.message);
    res.status(400).json({ error: err.message });
  }
});

app.post("/api/auth/login", async (req, res) => {
  const { email, password } = req.body;
  console.log("[LOGIN] Attempt:", email);
  try {
    const result = await pool.query("SELECT * FROM users WHERE email = $1", [email]);
    if (result.rows.length === 0) {
      console.log("[LOGIN] Failed: User not found");
      return res.status(400).json({ error: "User not found" });
    }
    const user = result.rows[0];
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      console.log("[LOGIN] Failed: Invalid password");
      return res.status(400).json({ error: "Invalid password" });
    }
    const token = jwt.sign({ id: user.id, email: user.email, role: user.role }, JWT_SECRET);
    console.log("[LOGIN] Success:", user.id);
    res.json({ user: { id: user.id, email: user.email, name: user.name, role: user.role, photo_url: user.photo_url }, token });
  } catch (err) {
    console.error("[LOGIN] Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// Public health check
app.get("/api/health", (req, res) => {
  res.json({ status: "ok", service: "Boufet API" });
});

// Get current user profile
app.get("/api/auth/me", authenticateToken, async (req, res) => {
  try {
    const result = await pool.query("SELECT id, email, name, role, phone, photo_url FROM users WHERE id = $1", [req.user.id]);
    if (result.rows.length === 0) return res.status(404).json({ error: "User not found" });
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Restaurant routes
app.get("/api/restaurants", async (req, res) => {
  try {
    const result = await pool.query("SELECT * FROM restaurants WHERE is_active = true ORDER BY rating DESC NULLS LAST");
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/restaurants/:id", async (req, res) => {
  try {
    const result = await pool.query("SELECT * FROM restaurants WHERE id = $1", [req.params.id]);
    if (result.rows.length === 0) return res.status(404).json({ error: "Restaurant not found" });
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/restaurants/:id/menu", async (req, res) => {
  try {
    const result = await pool.query("SELECT * FROM menu_items WHERE restaurant_id = $1 AND is_available = true", [req.params.id]);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Boufet Smart Pricing Engine
app.get("/api/restaurants/:id/pricing", async (req, res) => {
  try {
    const { id } = req.params;
    const configRes = await pool.query("SELECT * FROM pricing_config WHERE restaurant_id = $1", [id]);
    const now = new Date();
    const todayStr = now.toISOString().split('T')[0];
    const statsRes = await pool.query(
      "SELECT total_orders_today, current_active_orders, delivery_radius_km FROM restaurant_daily_stats WHERE restaurant_id = $1 AND stat_date = $2",
      [id, todayStr]
    );
    const config = configRes.rows[0] || {};
    const stats = statsRes.rows[0] || { total_orders_today: 0, current_active_orders: 0, delivery_radius_km: 5.0 };
    const capacity = config.daily_capacity || 100;
    const used = stats.total_orders_today;
    const remaining = Math.max(0, capacity - used);
    const fillPct = Math.min(100, Math.round((used / capacity) * 100));
    let surge = 1.0;
    if (fillPct >= 95) surge = config.peak_surge || 1.25;
    else if (fillPct >= 80) surge = 1.15;
    else if (fillPct >= 60) surge = 1.05;
    res.json({
      capacity, used, remaining, fill_percentage: fillPct,
      surge_multiplier: surge,
      active_orders: stats.current_active_orders,
      delivery_radius_km: stats.delivery_radius_km,
      is_available: remaining > 0,
      commission_percent: config.base_commission_percent || 20,
      delivery_fee: config.base_delivery_fee || 8.29,
      service_fee: config.base_service_fee || 12.00
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/restaurants/:id/pricing", authenticateToken, async (req, res) => {
  const { id } = req.params;
  const { daily_capacity, base_commission_percent, base_delivery_fee, base_service_fee, peak_surge, weekend_surge, promo_discount, auto_pause_at_capacity } = req.body;
  try {
    await pool.query(`INSERT INTO pricing_config (restaurant_id, daily_capacity, base_commission_percent, base_delivery_fee, base_service_fee, peak_surge, weekend_surge, promo_discount, auto_pause_at_capacity, updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
      ON CONFLICT (restaurant_id) DO UPDATE SET daily_capacity=$2, base_commission_percent=$3, base_delivery_fee=$4, base_service_fee=$5, peak_surge=$6, weekend_surge=$7, promo_discount=$8, auto_pause_at_capacity=$9, updated_at=NOW()`,
      [id, daily_capacity || 100, base_commission_percent || 20, base_delivery_fee || 8.29, base_service_fee || 12, peak_surge || 1.25, weekend_surge || 1.10, promo_discount || 0, auto_pause_at_capacity !== false]);
    res.json({ success: true, message: "Pricing updated" });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get("/api/restaurants/:id/analytics", authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const stats = await pool.query("SELECT * FROM restaurant_daily_stats WHERE restaurant_id = $1 AND stat_date >= CURRENT_DATE - INTERVAL '30 days' ORDER BY stat_date DESC", [id]);
    const orders = await pool.query("SELECT COUNT(*) as total, COALESCE(SUM(subtotal),0) as gmv, COALESCE(AVG(subtotal),0) as avg_basket FROM orders WHERE restaurant_id = $1 AND status != 'cancelled' AND created_at >= CURRENT_DATE - INTERVAL '30 days'", [id]);
    res.json({ daily: stats.rows, summary: orders.rows[0] });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post("/api/restaurants/:id/capacity", authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { delivery_radius_km, accepting_orders, paused_reason } = req.body;
    const today = new Date().toISOString().split('T')[0];
    await pool.query(`INSERT INTO restaurant_daily_stats (restaurant_id, stat_date, delivery_radius_km, accepting_orders, paused_reason)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT (restaurant_id, stat_date) DO UPDATE SET delivery_radius_km=$3, accepting_orders=$4, paused_reason=$5`,
      [id, today, delivery_radius_km || 5.0, accepting_orders !== false, paused_reason || null]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Order routes
app.post("/api/orders", authenticateToken, async (req, res) => {
  const { restaurant_id, items, subtotal, delivery_fee, service_fee, tax, tip, total, delivery_address, payment_method_id, driver_pay, driver_base_pay, driver_distance_pay, driver_time_pay, driver_tip_share, driver_total, biteful_net, delivery_distance_km, delivery_duration_minutes, delivery_zone, pickup_instructions, delivery_instructions } = req.body;
  try {
    assertExternalSideEffectAllowed(runtime, { user: req.user });
    const orderId = uuidv4();
    const restRes = await pool.query(
      "SELECT name, address, contact_phone, province, country FROM restaurants WHERE id = $1",
      [restaurant_id],
    );
    const restaurant = restRes.rows[0];
    if (!restaurant) return res.status(404).json({ error: "Restaurant not found" });
    const payRule = await getApprovedPayRule(pool, {
      country: restaurant.country,
      region: restaurant.province,
      at: new Date(),
    });
    const currency = String(payRule.currency || "").toLowerCase();
    if (!['cad', 'usd'].includes(currency)) {
      return res.status(422).json({ error: "The approved rule must explicitly select CAD or USD.", code: "CURRENCY_REQUIRED" });
    }

    const result = await pool.query(
      `INSERT INTO orders (id, customer_id, restaurant_id, restaurant_name, restaurant_address, restaurant_phone, province, country, currency, distance_unit, pay_rule_version_id, items, subtotal, delivery_fee, service_fee, tax, tip, total, delivery_address, status, driver_pay, driver_base_pay, driver_distance_pay, driver_time_pay, driver_tip_share, driver_total, biteful_net, delivery_distance_km, delivery_duration_minutes, delivery_zone, pickup_instructions, delivery_instructions)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32) RETURNING *`,
      [orderId, req.user.id, restaurant_id, restaurant.name, restaurant.address, restaurant.contact_phone, restaurant.province, restaurant.country, currency, payRule.distanceUnit, payRule.id, JSON.stringify(items), subtotal, delivery_fee, service_fee, tax, tip, total, delivery_address, 'pending', driver_pay || 0, driver_base_pay || 0, driver_distance_pay || 0, driver_time_pay || 0, driver_tip_share || 0, driver_total || 0, biteful_net || 0, delivery_distance_km || null, delivery_duration_minutes || null, delivery_zone || null, pickup_instructions || null, delivery_instructions || null]
    );

    // Process real Stripe payment if configured
    if (stripe && payment_method_id) {
      try {
        const paymentIntent = await stripe.paymentIntents.create({
          amount: Math.round(total * 100), // cents
          currency,
          payment_method: payment_method_id,
          confirm: true,
          automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
          metadata: { order_id: orderId, customer_id: req.user.id },
        });
        await pool.query("UPDATE orders SET stripe_payment_intent = $1, payment_status = $2 WHERE id = $3",
          [paymentIntent.id, paymentIntent.status === 'succeeded' ? 'paid' : 'pending', orderId]);
        console.log(`[STRIPE] Payment ${paymentIntent.status}: ${paymentIntent.id}`);
      } catch (stripeErr) {
        await pool.query("UPDATE orders SET status = 'cancelled', payment_status = 'failed' WHERE id = $1", [orderId]);
        console.error("[STRIPE] Payment failed:", stripeErr.message);
        return res.status(400).json({ error: "Payment failed: " + stripeErr.message });
      }
    }

    const order = result.rows[0];

    // Real-time notification to Restaurant
    io.to(restaurant_id).emit("new_order", order);

    // AUTO DISPATCH: Find nearest available driver
    try {
      const availableDrivers = await pool.query(
        `SELECT u.id, u.name, u.phone, d.vehicle_type, d.rating
         FROM users u JOIN drivers d ON u.id = d.user_id
         WHERE d.is_online = true AND u.role = 'driver'
         ORDER BY d.rating DESC NULLS LAST LIMIT 5`
      );
      if (availableDrivers.rows.length > 0) {
        const matchedDriver = availableDrivers.rows[0];
        await pool.query("UPDATE orders SET driver_id = $1, driver_name = $2, driver_phone = $3 WHERE id = $4",
          [matchedDriver.id, matchedDriver.name, matchedDriver.phone, orderId]);
        order.driver_id = matchedDriver.id;
        order.driver_name = matchedDriver.name;
        order.driver_phone = matchedDriver.phone;
        if (runtime.externalSideEffects) {
          io.to(matchedDriver.id).emit("new_delivery", order);
          io.emit("driver_assigned", order);
        }
        console.log(`[DISPATCH] Driver ${matchedDriver.name} assigned to order ${orderId}`);
      }
    } catch (dispatchErr) {
      console.error("[DISPATCH] Error:", dispatchErr.message);
    }

    // IVRS: Call restaurant for new order (non-blocking)
    if (restaurant.contact_phone && runtime.externalSideEffects) {
      callRestaurant(restaurant.contact_phone, `Order ${orderId.slice(0,8)}. Total $${total}. ${items?.length || 0} items.`).catch(() => {});
    }
    // SMS customer order confirmation (non-blocking)
    if (runtime.externalSideEffects) {
      pool.query("SELECT phone FROM users WHERE id = $1", [req.user.id]).then(r => {
        if (r.rows[0]?.phone) sendSMS(r.rows[0].phone, `Boufet: Order confirmed! $${total} from ${restaurant.name}. Track your delivery in the app.`).catch(() => {});
      }).catch(() => {});
    }
    res.status(201).json(order);
  } catch (err) {
    console.error("[ORDER] Error:", err.message);
    res.status(err.status || 500).json({ error: err.message, code: err.code });
  }
});

app.get("/api/orders", authenticateToken, async (req, res) => {
  try {
    let query = "SELECT * FROM orders";
    const params = [];
    if (req.user.role === 'customer') {
      query += " WHERE customer_id = $1";
      params.push(req.user.id);
    } else if (req.user.role === 'restaurant') {
      query += " WHERE restaurant_id IN (SELECT id FROM restaurants WHERE owner_id = $1)";
      params.push(req.user.id);
    } else if (req.user.role === 'driver') {
      query += " WHERE driver_id = $1 OR (status = 'pending' AND driver_id IS NULL)";
      params.push(req.user.id);
    }
    query += " ORDER BY created_at DESC";
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Dedicated endpoint for drivers to find new jobs
app.get("/api/orders/available", authenticateToken, async (req, res) => {
  if (req.user.role !== 'driver') return res.sendStatus(403);
  try {
    const result = await pool.query("SELECT * FROM orders WHERE status = 'pending' AND driver_id IS NULL ORDER BY created_at DESC");
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Driver earnings summary (uses final settled pay, not customer-charge fractions).
app.get("/api/drivers/earnings", authenticateToken, async (req, res) => {
  try {
    const summary = await pool.query(
      `SELECT
         COUNT(*)::int AS completed_deliveries,
         COALESCE(SUM(driver_total),0)::float AS total_pay,
         COALESCE(SUM(driver_base_pay),0)::float AS base_pay,
         COALESCE(SUM(driver_peak_bonus + driver_incentive_bonus),0)::float AS incentives,
         COALESCE(SUM(driver_distance_pay),0)::float AS distance_allowance,
         COALESCE(SUM(driver_legal_top_up),0)::float AS legal_top_up,
         COALESCE(SUM(driver_policy_top_up),0)::float AS policy_top_up,
         COALESCE(SUM(tip),0)::float AS tips
       FROM orders WHERE driver_id = $1 AND (status = 'delivered' OR (status = 'cancelled' AND driver_accepted_at IS NOT NULL))`,
      [req.user.id]
    );
    const recent = await pool.query(
      `SELECT id, restaurant_name, subtotal, total, tip, delivered_at, cancelled_at, created_at,
              driver_base_pay, driver_peak_bonus, driver_incentive_bonus, driver_distance_pay,
              driver_legal_top_up, driver_policy_top_up, driver_total, currency, distance_unit,
              engaged_distance, transport_mode, pay_calculation
       FROM orders WHERE driver_id = $1 AND (status = 'delivered' OR (status = 'cancelled' AND driver_accepted_at IS NOT NULL))
       ORDER BY created_at DESC LIMIT 20`,
      [req.user.id]
    );
    res.json({ summary: summary.rows[0], recent: recent.rows });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Driver compliance status and breaks
app.get("/api/drivers/compliance", authenticateToken, async (req, res) => {
  try {
    const active = await pool.query("SELECT * FROM driver_shifts WHERE driver_id = $1 AND status = 'active'", [req.user.id]);
    const today = await pool.query("SELECT COALESCE(SUM(total_hours),0) as hours_today FROM driver_shifts WHERE driver_id = $1 AND started_at::date = CURRENT_DATE", [req.user.id]);
    const hoursToday = parseFloat(today.rows[0]?.hours_today) || 0;
    const shift = active.rows[0];
    let elapsed = 0;
    if (shift) elapsed = (Date.now() - new Date(shift.started_at).getTime()) / 3600000;
    res.json({
      hours_today: Math.round((hoursToday + elapsed) * 100) / 100,
      max_hours: BOUFET_SHIFT_POLICY.maxHours,
      break_required: elapsed >= BOUFET_SHIFT_POLICY.breakAfterHours,
      shift_active: !!shift,
      shift_started: shift?.started_at || null,
      can_work: (hoursToday + elapsed) < BOUFET_SHIFT_POLICY.maxHours,
      policy: "Boufet operational shift policy; not a jurisdiction-specific wage rule"
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post("/api/drivers/shift/start", authenticateToken, async (req, res) => {
  try {
    const active = await pool.query("SELECT id FROM driver_shifts WHERE driver_id = $1 AND status = 'active'", [req.user.id]);
    if (active.rows.length > 0) return res.status(400).json({ error: "Shift already active" });
    const today = await pool.query("SELECT COALESCE(SUM(total_hours),0) as h FROM driver_shifts WHERE driver_id = $1 AND started_at::date = CURRENT_DATE", [req.user.id]);
    if (parseFloat(today.rows[0]?.h) >= BOUFET_SHIFT_POLICY.maxHours) return res.status(400).json({ error: "Daily maximum reached" });
    const result = await pool.query("INSERT INTO driver_shifts (driver_id) VALUES ($1) RETURNING *", [req.user.id]);
    res.json({ success: true, shift: result.rows[0] });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post("/api/drivers/shift/end", authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(
      "UPDATE driver_shifts SET ended_at = NOW(), total_hours = EXTRACT(EPOCH FROM (NOW() - started_at))/3600, status = 'completed' WHERE driver_id = $1 AND status = 'active' RETURNING *",
      [req.user.id]
    );
    if (result.rows.length === 0) return res.status(400).json({ error: "No active shift" });
    res.json({ success: true, shift: result.rows[0] });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post("/api/drivers/break", authenticateToken, async (req, res) => {
  const { reason, duration_minutes } = req.body;
  try {
    await pool.query("INSERT INTO driver_breaks (driver_id, reason, duration_minutes) VALUES ($1,$2,$3)", [req.user.id, reason || 'break', duration_minutes || 30]);
    res.json({ success: true, message: "Break recorded" });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Leaderboard
app.get("/api/drivers/leaderboard", authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.name, d.rating, d.total_deliveries, d.vehicle_type,
       COALESCE(SUM(o.driver_total),0)::float AS earnings
       FROM users u JOIN drivers d ON u.id = d.user_id
       LEFT JOIN orders o ON o.driver_id = u.id AND (o.status = 'delivered' OR (o.status = 'cancelled' AND o.driver_accepted_at IS NOT NULL)) AND o.created_at >= CURRENT_DATE - INTERVAL '7 days'
       WHERE u.role = 'driver' GROUP BY u.id, u.name, d.rating, d.total_deliveries, d.vehicle_type
       ORDER BY earnings DESC LIMIT 20`
    );
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Update driver location + auto-mark arrived
app.post("/api/drivers/location", authenticateToken, async (req, res) => {
  const { latitude, longitude, order_id, distance_to_restaurant_m } = req.body;
  try {
    if (order_id) {
      await pool.query("UPDATE orders SET driver_lat = $1, driver_lng = $2, updated_at = NOW() WHERE id = $3 AND driver_id = $4",
        [latitude, longitude, order_id, req.user.id]);
      io.emit("driver_location", { order_id, latitude, longitude, driver_id: req.user.id });
      if (distance_to_restaurant_m !== undefined && distance_to_restaurant_m <= 100) {
        await pool.query("UPDATE orders SET driver_arrived_at = NOW() WHERE id = $1 AND driver_id = $2 AND driver_arrived_at IS NULL", [order_id, req.user.id]);
        io.emit("driver_arrived", { order_id });
      }
    }
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Driver accept/decline assignment
app.post("/api/drivers/:orderId/accept", authenticateToken, async (req, res) => {
  try {
    const orderResult = await pool.query("SELECT * FROM orders WHERE id = $1 AND driver_id = $2", [req.params.orderId, req.user.id]);
    const order = orderResult.rows[0];
    if (!order) return res.status(404).json({ error: "Assignment not found" });
    await requireOrderPayRule(pool, order, new Date());
    const acceptedAt = new Date();
    await pool.query("UPDATE orders SET status = 'accepted', driver_accepted_at = COALESCE(driver_accepted_at, $2), updated_at = NOW() WHERE id = $1", [req.params.orderId, acceptedAt]);
    const driver = await pool.query("SELECT name, phone FROM users WHERE id = $1", [req.user.id]);
    if (driver.rows[0]) {
      await pool.query("UPDATE orders SET driver_name = $1, driver_phone = $2 WHERE id = $3", [driver.rows[0].name, driver.rows[0].phone, req.params.orderId]);
    }
    if (runtime.externalSideEffects) io.emit("order_status", { order_id: req.params.orderId, status: 'accepted' });
    res.json({ success: true });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message, code: err.code });
  }
});

app.post("/api/drivers/:orderId/decline", authenticateToken, async (req, res) => {
  try {
    await pool.query("UPDATE orders SET driver_id = NULL, driver_name = NULL, driver_phone = NULL, updated_at = NOW() WHERE id = $1 AND driver_id = $2", [req.params.orderId, req.user.id]);
    if (runtime.externalSideEffects) io.emit("driver_declined", { order_id: req.params.orderId, driver_id: req.user.id });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// CTO finance dashboard — Biteful vs restaurant money separation
app.get("/api/admin/finance", authenticateToken, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: "Admin only" });
  try {
    const [financials, recentOrders, payouts, driverPay] = await Promise.all([
      pool.query(`SELECT
        COUNT(*) as total_orders,
        COALESCE(SUM(subtotal),0)::float as gmv,
        COALESCE(SUM(service_fee),0)::float as service_fees,
        COALESCE(SUM(delivery_fee),0)::float as delivery_fees,
        COALESCE(SUM(tax),0)::float as taxes_collected,
        COALESCE(SUM(tip),0)::float as tips_collected,
        COALESCE(SUM(total),0)::float as total_collected,
        COALESCE(SUM(commission_amount),0)::float as commission_revenue,
        COALESCE(SUM(delivery_fee - COALESCE(driver_pay,0)),0)::float as delivery_margin,
        COALESCE(SUM(driver_total),0)::float as driver_pay_total,
        COALESCE(SUM(biteful_net),0)::float as biteful_net,
        COALESCE(SUM(restaurant_payout),0)::float as restaurant_payouts
        FROM orders WHERE status = 'delivered'`),
      pool.query("SELECT id, restaurant_name, province, subtotal, service_fee, delivery_fee, tax, tip, total, driver_pay, biteful_net, restaurant_payout, status, created_at FROM orders ORDER BY created_at DESC LIMIT 50"),
      pool.query("SELECT * FROM restaurant_payouts ORDER BY period_end DESC LIMIT 20"),
      pool.query(`SELECT
        COALESCE(SUM(driver_base_pay),0)::float AS base_pay,
        COALESCE(SUM(driver_peak_bonus + driver_incentive_bonus),0)::float AS incentives,
        COALESCE(SUM(driver_distance_pay),0)::float AS distance_allowance,
        COALESCE(SUM(driver_legal_top_up),0)::float AS legal_top_up,
        COALESCE(SUM(driver_policy_top_up),0)::float AS policy_top_up,
        COALESCE(SUM(tip),0)::float AS tips,
        COALESCE(SUM(driver_total),0)::float AS total_pay
        FROM orders WHERE status = 'delivered' OR (status = 'cancelled' AND driver_accepted_at IS NOT NULL)`)
    ]);
    res.json({ financials: financials.rows[0], recent_orders: recentOrders.rows, payouts: payouts.rows, driver_pay: driverPay.rows[0] });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin order tracking
app.get("/api/admin/orders", authenticateToken, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: "Admin only" });
  try {
    const { status, province, limit: lim } = req.query;
    let q = "SELECT * FROM orders WHERE 1=1";
    const params = [];
    if (status) { params.push(status); q += ` AND status = $${params.length}`; }
    if (province) { params.push(province); q += ` AND province = $${params.length}`; }
    q += " ORDER BY created_at DESC LIMIT " + (parseInt(lim) || 100);
    const result = await pool.query(q, params);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

registerPayAdminRoutes({
  app,
  pool,
  auth: authenticateToken,
  calculateDriverStatement,
  runtime,
});

app.patch("/api/orders/:id/status", authenticateToken, async (req, res) => {
  const { status, engaged_distance, distance_unit, transport_mode } = req.body;
  const { id } = req.params;
  try {
    if (status === 'cancelled') {
      const settlement = await settleDriverOrder(pool, {
        orderId: id,
        status,
        engagedDistance: engaged_distance,
        distanceUnit: distance_unit,
        transportMode: transport_mode,
        perTripPolicyTopUp: runtime.perTripPolicyTopUp,
      });
      if (runtime.externalSideEffects) io.emit("order_status", { order_id: id, status, message: "Order cancelled" });
      return res.json({ success: true, status, settlement });
    }
    if (status === 'delivered') {
      const settlement = await settleDriverOrder(pool, {
        orderId: id,
        status,
        engagedDistance: engaged_distance,
        distanceUnit: distance_unit,
        transportMode: transport_mode,
        perTripPolicyTopUp: runtime.perTripPolicyTopUp,
      });
      if (runtime.externalSideEffects) io.emit("order_status", { order_id: id, status });
      return res.json({ success: true, status, settlement });
    }
    if (status === 'picked_up') {
      await pool.query("UPDATE orders SET status = $1, picked_up_at = NOW(), updated_at = NOW() WHERE id = $2", [status, id]);
    } else if (status === 'ready') {
      const current = await pool.query("SELECT * FROM orders WHERE id = $1", [id]);
      await requireOrderPayRule(pool, current.rows[0], new Date());
      await pool.query("UPDATE orders SET status = $1, updated_at = NOW() WHERE id = $2", [status, id]);
      if (runtime.externalSideEffects) {
        const drivers = await pool.query(`SELECT u.id FROM users u JOIN drivers d ON u.id = d.user_id WHERE d.is_online = true AND u.role = 'driver' ORDER BY d.rating DESC NULLS LAST LIMIT 3`);
        for (const d of drivers.rows) { io.to(d.id).emit("new_delivery", current.rows[0]); }
        io.emit("order_status", { order_id: id, status });
      }
    } else {
      await pool.query("UPDATE orders SET status = $1, updated_at = NOW() WHERE id = $2", [status, id]);
      if (runtime.externalSideEffects) io.emit("order_status", { order_id: id, status });
    }
    res.json({ success: true, status });
  } catch (err) {
    console.error("[STATUS] Error:", err.message);
    res.status(err.status || 500).json({ error: err.message, code: err.code });
  }
});

// Driver status route with PIN verification
app.post("/api/orders/:id/driver-status", authenticateToken, async (req, res) => {
  const { status, pin, latitude, longitude, distance_to_restaurant_m, engaged_distance, distance_unit, transport_mode } = req.body;
  const { id } = req.params;
  try {
    const orderCheck = await pool.query("SELECT * FROM orders WHERE id = $1 AND driver_id = $2", [id, req.user.id]);
    if (orderCheck.rows.length === 0) return res.status(404).json({ error: "Order not found or not assigned to you" });
    const order = orderCheck.rows[0];

    // PIN verification for delivery completion
    if (status === 'delivered') {
      if (!pin) return res.status(400).json({ error: "Customer PIN required to complete delivery", requires_pin: true });
      if (order.customer_pin && pin !== order.customer_pin) {
        return res.status(400).json({ error: "Invalid PIN. Ask customer for the correct 4-digit code.", requires_pin: true });
      }
      const settlement = await settleDriverOrder(pool, {
        orderId: id,
        status,
        engagedDistance: engaged_distance,
        distanceUnit: distance_unit,
        transportMode: transport_mode,
        perTripPolicyTopUp: runtime.perTripPolicyTopUp,
      });
      await pool.query("UPDATE drivers SET total_deliveries = total_deliveries + 1 WHERE user_id = $1", [req.user.id]);
      if (runtime.externalSideEffects) {
        io.emit("order_status", { order_id: id, status: 'delivered', driver_id: req.user.id });
        io.emit("delivery_complete", { order_id: id, driver_id: req.user.id });
      }
      return res.json({ success: true, status: 'delivered', message: "Delivery completed!", settlement });
    }

    if (status === 'cancelled') {
      const settlement = await settleDriverOrder(pool, {
        orderId: id,
        status,
        engagedDistance: engaged_distance,
        distanceUnit: distance_unit,
        transportMode: transport_mode,
        perTripPolicyTopUp: runtime.perTripPolicyTopUp,
      });
      if (runtime.externalSideEffects) io.emit("order_status", { order_id: id, status, message: "Order cancelled" });
      return res.json({ success: true, status, settlement });
    }

    // Arrived at restaurant
    if (status === 'arrived_at_restaurant') {
      await pool.query("UPDATE orders SET driver_arrived_at = NOW(), status = 'picked_up', driver_lat = $1, driver_lng = $2, updated_at = NOW() WHERE id = $3",
        [latitude || null, longitude || null, id]);
      if (runtime.externalSideEffects) io.emit("order_status", { order_id: id, status: 'picked_up', message: 'Driver arrived at restaurant' });
      return res.json({ success: true, status: 'arrived_at_restaurant' });
    }

    // Update location if provided
    if (latitude && longitude) {
      await pool.query("UPDATE orders SET driver_lat = $1, driver_lng = $2 WHERE id = $3", [latitude, longitude, id]);
      if (runtime.externalSideEffects) io.emit("driver_location", { order_id: id, latitude, longitude, driver_id: req.user.id });
    }

    // Auto-detect arrival
    if (distance_to_restaurant_m !== undefined && distance_to_restaurant_m <= 100 && !order.driver_arrived_at) {
      await pool.query("UPDATE orders SET driver_arrived_at = NOW() WHERE id = $1", [id]);
      if (runtime.externalSideEffects) io.emit("driver_arrived", { order_id: id });
    }

    await pool.query("UPDATE orders SET status = $1, updated_at = NOW() WHERE id = $2", [status, id]);
    if (runtime.externalSideEffects) io.emit("order_status", { order_id: id, status });
    res.json({ success: true, status });
  } catch (err) {
    console.error("[DRIVER-STATUS] Error:", err.message);
    res.status(err.status || 500).json({ error: err.message, code: err.code });
  }
});

// Customer PIN endpoint
app.get("/api/orders/:id/pin", authenticateToken, async (req, res) => {
  try {
    const result = await pool.query("SELECT customer_pin FROM orders WHERE id = $1 AND customer_id = $2", [req.params.id, req.user.id]);
    if (result.rows.length === 0) return res.status(404).json({ error: "Order not found" });
    res.json({ pin: result.rows[0].customer_pin || String(Math.floor(1000 + Math.random() * 9000)) });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Reviews
app.post("/api/orders/:id/review", authenticateToken, async (req, res) => {
  const { rating, comment } = req.body;
  try {
    const order = await pool.query("SELECT * FROM orders WHERE id = $1 AND customer_id = $2 AND status = 'delivered'", [req.params.id, req.user.id]);
    if (order.rows.length === 0) return res.status(404).json({ error: "Order not found or not delivered" });
    const o = order.rows[0];
    await pool.query("INSERT INTO reviews (order_id, customer_id, restaurant_id, driver_id, rating, comment) VALUES ($1,$2,$3,$4,$5,$6)",
      [req.params.id, req.user.id, o.restaurant_id, o.driver_id, rating, comment || null]);
    if (o.restaurant_id) {
      await pool.query("UPDATE restaurants SET rating = (SELECT AVG(rating) FROM reviews WHERE restaurant_id = $1), total_reviews = (SELECT COUNT(*) FROM reviews WHERE restaurant_id = $1) WHERE id = $1", [o.restaurant_id]);
    }
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Payment methods
app.get("/api/payment-methods", authenticateToken, async (req, res) => {
  try {
    const result = await pool.query("SELECT id, card_brand, card_last4, card_exp_month, card_exp_year, is_default FROM payment_methods WHERE user_id = $1 ORDER BY is_default DESC", [req.user.id]);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post("/api/payment-methods", authenticateToken, async (req, res) => {
  const { card_brand, card_last4, card_exp_month, card_exp_year, stripe_token } = req.body;
  try {
    await pool.query("UPDATE payment_methods SET is_default = false WHERE user_id = $1", [req.user.id]);
    const result = await pool.query("INSERT INTO payment_methods (user_id, card_brand, card_last4, card_exp_month, card_exp_year, stripe_token, is_default) VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING id, card_brand, card_last4",
      [req.user.id, card_brand, card_last4, card_exp_month, card_exp_year, stripe_token || null]);
    res.status(201).json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Restaurant payout history
app.get("/api/restaurants/:id/payouts", authenticateToken, async (req, res) => {
  try {
    const result = await pool.query("SELECT * FROM restaurant_payouts WHERE restaurant_id = $1 ORDER BY period_end DESC LIMIT 20", [req.params.id]);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Driver registration
app.post("/api/drivers/register", async (req, res) => {
  const { name, email, phone, password, province, city, address, vehicle_type, license_plate, license_number, license_state, license_expiry, insurance_provider, insurance_policy, insurance_expiry, vehicle_year, vehicle_make, vehicle_model, vehicle_color, background_consent } = req.body;
  try {
    if (!name || !email || !phone || !password) return res.status(400).json({ error: "Name, email, phone, and password are required" });
    if (!background_consent) return res.status(400).json({ error: "Background check consent is required" });
    const existing = await pool.query("SELECT id FROM users WHERE email = $1", [email]);
    if (existing.rows.length > 0) return res.status(400).json({ error: "Email already registered" });
    const hashedPassword = await bcrypt.hash(password, 10);
    const userId = uuidv4();
    await pool.query("INSERT INTO users (id, email, password_hash, name, role, phone) VALUES ($1,$2,$3,$4,'driver',$5)", [userId, email, hashedPassword, name, phone]);
    await pool.query("INSERT INTO drivers (user_id, vehicle_type, is_online) VALUES ($1,$2,false)", [userId, vehicle_type || 'car']);
    await pool.query(`INSERT INTO driver_registrations (user_id, province, city, address, vehicle_type, license_plate, license_number, license_state, license_expiry, insurance_provider, insurance_policy, insurance_expiry, vehicle_year, vehicle_make, vehicle_model, vehicle_color, background_consent)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [userId, province, city, address, vehicle_type, license_plate, license_number, license_state, license_expiry, insurance_provider, insurance_policy, insurance_expiry, vehicle_year, vehicle_make, vehicle_model, vehicle_color, background_consent]);
    const token = jwt.sign({ id: userId, email, role: 'driver' }, JWT_SECRET);
    res.status(201).json({ success: true, message: "Application submitted for review", user: { id: userId, email, name, role: 'driver' }, token });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Restaurant registration
app.post("/api/restaurants/register", async (req, res) => {
  const { name, email, phone, password, restaurant_name, address, province, city, postal_code, cuisine_type, description, phone_restaurant, website, business_license, tax_id, owner_name, estimated_daily_orders, seating_capacity, has_delivery, current_delivery_platforms } = req.body;
  try {
    if (!name || !email || !phone || !password || !restaurant_name || !address) return res.status(400).json({ error: "Required fields missing" });
    const existing = await pool.query("SELECT id FROM users WHERE email = $1", [email]);
    if (existing.rows.length > 0) return res.status(400).json({ error: "Email already registered" });
    const hashedPassword = await bcrypt.hash(password, 10);
    const userId = uuidv4();
    await pool.query("INSERT INTO users (id, email, password_hash, name, role, phone) VALUES ($1,$2,$3,$4,'restaurant',$5)", [userId, email, hashedPassword, name, phone]);
    const restResult = await pool.query("INSERT INTO restaurants (owner_id, name, address, province, city, contact_phone, cuisine_type, description, website, is_active, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,false,'pending_review') RETURNING id",
      [userId, restaurant_name, address, province, city, phone_restaurant || phone, cuisine_type, description, website]);
    await pool.query(`INSERT INTO restaurant_registrations (user_id, restaurant_id, province, city, postal_code, business_license, tax_id, owner_name, estimated_daily_orders, seating_capacity, has_delivery, current_delivery_platforms)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [userId, restResult.rows[0].id, province, city, postal_code, business_license, tax_id, owner_name || name, estimated_daily_orders, seating_capacity, has_delivery || false, current_delivery_platforms]);
    await pool.query("INSERT INTO pricing_config (restaurant_id) VALUES ($1) ON CONFLICT DO NOTHING", [restResult.rows[0].id]);
    const token = jwt.sign({ id: userId, email, role: 'restaurant' }, JWT_SECRET);
    res.status(201).json({ success: true, message: "Restaurant application submitted for review", user: { id: userId, email, name, role: 'restaurant' }, token, restaurant_id: restResult.rows[0].id });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin: list registrations
app.get("/api/admin/registrations", authenticateToken, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: "Admin only" });
  try {
    const drivers = await pool.query("SELECT dr.*, u.name, u.email, u.phone, u.created_at as registered_at FROM driver_registrations dr JOIN users u ON dr.user_id = u.id ORDER BY dr.created_at DESC");
    const restaurants = await pool.query("SELECT rr.*, u.name, u.email, u.phone, r.name as restaurant_name, r.address, r.cuisine_type FROM restaurant_registrations rr JOIN users u ON rr.user_id = u.id JOIN restaurants r ON rr.restaurant_id = r.id ORDER BY rr.created_at DESC");
    res.json({ drivers: drivers.rows, restaurants: restaurants.rows });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin: approve/reject registrations
app.post("/api/admin/registrations/:type/:id/review", authenticateToken, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: "Admin only" });
  const { type, id } = req.params;
  const { action, notes } = req.body;
  try {
    if (type === 'driver') {
      const status = action === 'approve' ? 'approved' : 'rejected';
      await pool.query("UPDATE driver_registrations SET status = $1, reviewed_at = NOW(), reviewed_by = $2, review_notes = $3 WHERE id = $4", [status, req.user.id, notes, id]);
      if (action === 'approve') await pool.query("UPDATE users SET is_active = true WHERE id = (SELECT user_id FROM driver_registrations WHERE id = $1)", [id]);
    } else if (type === 'restaurant') {
      const status = action === 'approve' ? 'approved' : 'rejected';
      await pool.query("UPDATE restaurant_registrations SET status = $1, reviewed_at = NOW(), reviewed_by = $2, review_notes = $3 WHERE id = $4", [status, req.user.id, notes, id]);
      if (action === 'approve') await pool.query("UPDATE restaurants SET is_active = true, status = 'active' WHERE id = (SELECT restaurant_id FROM restaurant_registrations WHERE id = $1)", [id]);
    }
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin: all users
app.get("/api/admin/users", authenticateToken, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: "Admin only" });
  try {
    const result = await pool.query("SELECT id, name, email, role, phone, is_active, created_at FROM users ORDER BY created_at DESC");
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get("/api/drivers/status", authenticateToken, async (req, res) => {
  try {
    const result = await pool.query("SELECT * FROM drivers WHERE user_id = $1", [req.user.id]);
    res.json(result.rows[0] || {});
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/drivers/status", authenticateToken, async (req, res) => {
  const { is_online } = req.body;
  try {
    await pool.query("UPDATE drivers SET is_online = $1 WHERE user_id = $2", [is_online, req.user.id]);
    res.json({ success: true, is_online });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/drivers/orders/active", authenticateToken, async (req, res) => {
  try {
    const result = await pool.query("SELECT * FROM orders WHERE driver_id = $1 AND status NOT IN ('delivered', 'cancelled') ORDER BY created_at DESC", [req.user.id]);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin restaurant management
app.get("/api/admin/restaurants", authenticateToken, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: "Admin only" });
  try {
    const result = await pool.query(`SELECT r.*, u.name as owner_name, u.email as owner_email, u.phone as owner_phone,
      pc.daily_capacity, pc.base_commission_percent, pc.base_delivery_fee, pc.base_service_fee, pc.peak_surge, pc.auto_pause_at_capacity
      FROM restaurants r LEFT JOIN users u ON r.owner_id = u.id LEFT JOIN pricing_config pc ON pc.restaurant_id = r.id ORDER BY r.created_at DESC`);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.patch("/api/admin/restaurants/:id", authenticateToken, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: "Admin only" });
  const { id } = req.params;
  const { name, address, province, city, contact_phone, cuisine_type, description, website, image_url, is_active, status, delivery_fee, delivery_time, rating, minimum_order } = req.body;
  try {
    await pool.query(`UPDATE restaurants SET name=COALESCE($2,name), address=COALESCE($3,address), province=COALESCE($4,province),
      city=COALESCE($5,city), contact_phone=COALESCE($6,contact_phone), cuisine_type=COALESCE($7,cuisine_type),
      description=COALESCE($8,description), website=COALESCE($9,website), image_url=COALESCE($10,image_url),
      is_active=COALESCE($11,is_active), status=COALESCE($12,status), delivery_fee=COALESCE($13,delivery_fee),
      delivery_time=COALESCE($14,delivery_time), rating=COALESCE($15,rating), minimum_order=COALESCE($16,minimum_order), updated_at=NOW() WHERE id=$1`,
      [id, name, address, province, city, contact_phone, cuisine_type, description, website, image_url, is_active, status, delivery_fee, delivery_time, rating, minimum_order]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin driver management
app.get("/api/admin/drivers", authenticateToken, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: "Admin only" });
  try {
    const result = await pool.query(`SELECT u.id, u.name, u.email, u.phone, u.is_active, u.created_at,
      d.vehicle_type, d.is_online, d.rating, d.total_deliveries,
      dr.province, dr.city, dr.address, dr.license_plate, dr.license_number, dr.license_expiry,
      dr.insurance_provider, dr.insurance_expiry, dr.vehicle_year, dr.vehicle_make, dr.vehicle_model, dr.vehicle_color, dr.status as registration_status
      FROM users u JOIN drivers d ON u.id = d.user_id LEFT JOIN driver_registrations dr ON dr.user_id = u.id
      WHERE u.role = 'driver' ORDER BY u.created_at DESC`);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.patch("/api/admin/drivers/:id", authenticateToken, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: "Admin only" });
  const { id } = req.params;
  const { is_active, is_online, vehicle_type, rating } = req.body;
  try {
    if (is_active !== undefined) await pool.query("UPDATE users SET is_active = $1 WHERE id = $2", [is_active, id]);
    if (is_online !== undefined || vehicle_type || rating !== undefined) {
      await pool.query("UPDATE drivers SET is_online=COALESCE($1,is_online), vehicle_type=COALESCE($2,vehicle_type), rating=COALESCE($3,rating) WHERE user_id=$4",
        [is_online, vehicle_type, rating, id]);
    }
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin overview stats
app.get("/api/admin/overview", authenticateToken, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: "Admin only" });
  try {
    const [users, restaurants, drivers, orders, revenue, pendingDrivers, pendingRestaurants] = await Promise.all([
      pool.query("SELECT COUNT(*) FROM users"),
      pool.query("SELECT COUNT(*) FROM restaurants"),
      pool.query("SELECT COUNT(*) FROM users WHERE role='driver'"),
      pool.query("SELECT COUNT(*) FROM orders"),
      pool.query("SELECT COALESCE(SUM(total),0)::float as total_revenue, COALESCE(SUM(biteful_net),0)::float as net_revenue FROM orders WHERE status='delivered'"),
      pool.query("SELECT COUNT(*) FROM driver_registrations WHERE status='pending'"),
      pool.query("SELECT COUNT(*) FROM restaurant_registrations WHERE status='pending'")
    ]);
    res.json({
      total_users: parseInt(users.rows[0].count), total_restaurants: parseInt(restaurants.rows[0].count),
      total_drivers: parseInt(drivers.rows[0].count), total_orders: parseInt(orders.rows[0].count),
      ...revenue.rows[0], pending_driver_applications: parseInt(pendingDrivers.rows[0].count),
      pending_restaurant_applications: parseInt(pendingRestaurants.rows[0].count)
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin: create restaurant
app.post("/api/admin/restaurants", authenticateToken, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: "Admin only" });
  const { name, address, province, city, contact_phone, cuisine_type, description, website, delivery_fee, delivery_time, minimum_order, image_url, owner_email } = req.body;
  try {
    let ownerId;
    if (owner_email) {
      const owner = await pool.query("SELECT id FROM users WHERE email = $1", [owner_email]);
      if (owner.rows[0]) ownerId = owner.rows[0].id;
    }
    if (!ownerId) {
      ownerId = uuidv4();
      const hash = await bcrypt.hash(uuidv4(), 10);
      await pool.query("INSERT INTO users (id, email, password_hash, name, role) VALUES ($1,$2,$3,$4,'restaurant')", [ownerId, owner_email || `${uuidv4()}@boufet.com`, hash, name]);
    }
    const result = await pool.query("INSERT INTO restaurants (owner_id, name, address, province, city, contact_phone, cuisine_type, description, website, delivery_fee, delivery_time, minimum_order, image_url, is_active, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,true,'active') RETURNING *",
      [ownerId, name, address, province, city, contact_phone, cuisine_type, description, website, delivery_fee || 8.29, delivery_time || '25-35 min', minimum_order || 0, image_url]);
    await pool.query("INSERT INTO pricing_config (restaurant_id) VALUES ($1) ON CONFLICT DO NOTHING", [result.rows[0].id]);
    res.status(201).json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Menu management for restaurants
app.post("/api/restaurants/:id/menu", authenticateToken, async (req, res) => {
  const { name, description, price, category, image_url, is_available } = req.body;
  try {
    const result = await pool.query("INSERT INTO menu_items (restaurant_id, name, description, price, category, image_url, is_available) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *",
      [req.params.id, name, description, price, category, image_url, is_available !== false]);
    res.status(201).json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.patch("/api/menu/:id", authenticateToken, async (req, res) => {
  const { name, description, price, category, image_url, is_available } = req.body;
  try {
    await pool.query("UPDATE menu_items SET name=COALESCE($2,name), description=COALESCE($3,description), price=COALESCE($4,price), category=COALESCE($5,category), image_url=COALESCE($6,image_url), is_available=COALESCE($7,is_available) WHERE id=$1",
      [req.params.id, name, description, price, category, image_url, is_available]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete("/api/menu/:id", authenticateToken, async (req, res) => {
  try {
    await pool.query("DELETE FROM menu_items WHERE id = $1", [req.params.id]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Stripe publishable key endpoint
app.get("/api/stripe/config", (req, res) => {
  res.json({ publishable_key: process.env.STRIPE_PUBLISHABLE_KEY || "" });
});

// Favorites
app.get("/api/favorites", authenticateToken, async (req, res) => {
  try {
    const result = await pool.query("SELECT r.* FROM favorites f JOIN restaurants r ON f.restaurant_id = r.id WHERE f.user_id = $1", [req.user.id]);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post("/api/favorites/:restaurantId", authenticateToken, async (req, res) => {
  try {
    await pool.query("INSERT INTO favorites (user_id, restaurant_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [req.user.id, req.params.restaurantId]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete("/api/favorites/:restaurantId", authenticateToken, async (req, res) => {
  try {
    await pool.query("DELETE FROM favorites WHERE user_id = $1 AND restaurant_id = $2", [req.user.id, req.params.restaurantId]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Notifications
app.get("/api/notifications", authenticateToken, async (req, res) => {
  try {
    const result = await pool.query("SELECT * FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50", [req.user.id]);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post("/api/notifications/read", authenticateToken, async (req, res) => {
  try {
    await pool.query("UPDATE notifications SET read = true WHERE user_id = $1", [req.user.id]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Restaurant menu management
app.get("/api/restaurants/:id/menu/all", authenticateToken, async (req, res) => {
  try {
    const result = await pool.query("SELECT * FROM menu_items WHERE restaurant_id = $1 ORDER BY category, name", [req.params.id]);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put("/api/menu-items/:id", authenticateToken, async (req, res) => {
  const { name, description, price, category, is_available } = req.body;
  try {
    const result = await pool.query(
      "UPDATE menu_items SET name=$1, description=$2, price=$3, category=$4, is_available=$5 WHERE id=$6 RETURNING *",
      [name, description, price, category, is_available, req.params.id]
    );
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post("/api/restaurants/:id/menu-items", authenticateToken, async (req, res) => {
  const { name, description, price, category } = req.body;
  try {
    const result = await pool.query(
      "INSERT INTO menu_items (restaurant_id, name, description, price, category) VALUES ($1,$2,$3,$4,$5) RETURNING *",
      [req.params.id, name, description, price, category]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Stripe payment intent
app.post("/api/payments/create-intent", authenticateToken, async (req, res) => {
  if (!stripe) return res.status(500).json({ error: "Stripe not configured" });
  const { amount, currency, order_id } = req.body;
  try {
    assertExternalSideEffectAllowed(runtime, { user: req.user });
    let selectedCurrency = String(currency || "").toLowerCase();
    if (order_id) {
      const orderResult = await pool.query("SELECT currency FROM orders WHERE id = $1 AND customer_id = $2", [order_id, req.user.id]);
      selectedCurrency = String(orderResult.rows[0]?.currency || "").toLowerCase();
    }
    if (!['cad', 'usd'].includes(selectedCurrency)) {
      return res.status(422).json({ error: "Order currency or an explicit CAD/USD currency is required.", code: "CURRENCY_REQUIRED" });
    }
    const paymentIntent = await stripe.paymentIntents.create({
      amount: Math.round(amount * 100),
      currency: selectedCurrency,
      automatic_payment_methods: { enabled: true },
      metadata: { customer_id: req.user.id, order_id: order_id || '' },
    });
    res.json({ client_secret: paymentIntent.client_secret, payment_intent_id: paymentIntent.id });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Driver accept order (from available list)
app.post("/api/drivers/accept-order/:orderId", authenticateToken, async (req, res) => {
  try {
    const orderResult = await pool.query("SELECT * FROM orders WHERE id = $1 AND driver_id IS NULL", [req.params.orderId]);
    const order = orderResult.rows[0];
    if (!order) return res.status(404).json({ error: "Order not available" });
    await requireOrderPayRule(pool, order, new Date());
    const driver = await pool.query("SELECT name, phone FROM users WHERE id = $1", [req.user.id]);
    const d = driver.rows[0];
    const acceptedAt = new Date();
    await pool.query("UPDATE orders SET driver_id = $1, driver_name = $2, driver_phone = $3, status = 'accepted', driver_accepted_at = $4, updated_at = NOW() WHERE id = $5 AND driver_id IS NULL",
      [req.user.id, d?.name, d?.phone, acceptedAt, req.params.orderId]);
    if (runtime.externalSideEffects) io.emit("order_status", { order_id: req.params.orderId, status: 'accepted', driver_id: req.user.id });
    res.json({ success: true });
  } catch (err) { res.status(err.status || 500).json({ error: err.message, code: err.code }); }
});

// Driver update location (POST /api/drivers/location - also handles arrival detection)
app.post("/api/drivers/location", authenticateToken, async (req, res) => {
  const { latitude, longitude, order_id, distance_to_restaurant_m } = req.body;
  try {
    if (order_id) {
      await pool.query("UPDATE orders SET driver_lat = $1, driver_lng = $2, updated_at = NOW() WHERE id = $3 AND driver_id = $4",
        [latitude, longitude, order_id, req.user.id]);
      if (runtime.externalSideEffects) io.emit("driver_location", { order_id, latitude, longitude, driver_id: req.user.id });
      if (distance_to_restaurant_m !== undefined && distance_to_restaurant_m <= 100) {
        await pool.query("UPDATE orders SET driver_arrived_at = NOW() WHERE id = $1 AND driver_id = $2 AND driver_arrived_at IS NULL", [order_id, req.user.id]);
        if (runtime.externalSideEffects) io.emit("driver_arrived", { order_id });
      }
    }
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin all users with details
app.get("/api/admin/users", authenticateToken, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: "Admin only" });
  try {
    const result = await pool.query("SELECT id, name, email, role, phone, is_active, created_at FROM users ORDER BY created_at DESC");
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin all restaurants with owner info
app.get("/api/admin/restaurants", authenticateToken, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: "Admin only" });
  try {
    const result = await pool.query(`SELECT r.*, u.name as owner_name, u.email as owner_email, u.phone as owner_phone,
      pc.daily_capacity, pc.base_commission_percent, pc.base_delivery_fee, pc.base_service_fee
      FROM restaurants r LEFT JOIN users u ON r.owner_id = u.id LEFT JOIN pricing_config pc ON pc.restaurant_id = r.id ORDER BY r.created_at DESC`);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin approve/reject restaurant
app.post("/api/admin/restaurants/:id/review", authenticateToken, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: "Admin only" });
  const { action, notes } = req.body;
  try {
    const status = action === 'approve' ? 'active' : 'rejected';
    await pool.query("UPDATE restaurants SET status = $1, is_active = $2, updated_at = NOW() WHERE id = $3", [status, action === 'approve', req.params.id]);
    await pool.query("UPDATE restaurant_registrations SET status = $1, reviewed_at = NOW(), reviewed_by = $2, review_notes = $3 WHERE restaurant_id = $4", [action === 'approve' ? 'approved' : 'rejected', req.user.id, notes, req.params.id]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin approve/reject driver
app.post("/api/admin/drivers/:id/review", authenticateToken, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: "Admin only" });
  const { action, notes } = req.body;
  try {
    const status = action === 'approve' ? 'approved' : 'rejected';
    await pool.query("UPDATE driver_registrations SET status = $1, reviewed_at = NOW(), reviewed_by = $2, review_notes = $3 WHERE user_id = $4", [status, req.user.id, notes, req.params.id]);
    await pool.query("UPDATE users SET is_active = $1 WHERE id = $2", [action === 'approve', req.params.id]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Restaurant update own profile
app.patch("/api/restaurants/:id", authenticateToken, async (req, res) => {
  const { name, address, phone, description, cuisine_type, image_url, delivery_fee, delivery_time, minimum_order } = req.body;
  try {
    const result = await pool.query(
      `UPDATE restaurants SET name=COALESCE($1,name), address=COALESCE($2,address), contact_phone=COALESCE($3,contact_phone),
       description=COALESCE($4,description), cuisine_type=COALESCE($5,cuisine_type), image_url=COALESCE($6,image_url),
       delivery_fee=COALESCE($7,delivery_fee), delivery_time=COALESCE($8,delivery_time), minimum_order=COALESCE($9,minimum_order)
       WHERE id=$10 RETURNING *`,
      [name, address, phone, description, cuisine_type, image_url, delivery_fee, delivery_time, minimum_order, req.params.id]
    );
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Pricing configuration
app.get("/api/pricing/config/:province", authenticateToken, async (req, res) => {
  try {
    const result = await pool.query("SELECT * FROM pricing_config WHERE restaurant_id IN (SELECT id FROM restaurants WHERE province = $1) LIMIT 1", [req.params.province]);
    res.json(result.rows[0] || {});
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put("/api/pricing/config/:restaurantId", authenticateToken, async (req, res) => {
  const { daily_capacity, base_commission_percent, base_delivery_fee, base_service_fee, peak_surge, weekend_surge, promo_discount, auto_pause_at_capacity } = req.body;
  try {
    await pool.query(`UPDATE pricing_config SET daily_capacity=$1, base_commission_percent=$2, base_delivery_fee=$3, base_service_fee=$4,
      peak_surge=$5, weekend_surge=$6, promo_discount=$7, auto_pause_at_capacity=$8, updated_at=NOW() WHERE restaurant_id=$9`,
      [daily_capacity, base_commission_percent, base_delivery_fee, base_service_fee, peak_surge, weekend_surge, promo_discount, auto_pause_at_capacity, req.params.restaurantId]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Pricing quote — calculates full order pricing for a restaurant
app.get("/api/pricing/quote", async (req, res) => {
  try {
    const { restaurant_id, subtotal = 0, tip = 0 } = req.query;
    const sub = parseFloat(subtotal) || 0;
    const tipAmt = parseFloat(tip) || 0;
    let config = {};
    let restaurant = null;
    if (restaurant_id) {
      const [configRes, restRes] = await Promise.all([
        pool.query("SELECT * FROM pricing_config WHERE restaurant_id = $1", [restaurant_id]),
        pool.query("SELECT name, province, country FROM restaurants WHERE id = $1", [restaurant_id])
      ]);
      config = configRes.rows[0] || {};
      restaurant = restRes.rows[0];
    }
    if (!restaurant) return res.status(404).json({ error: "Restaurant and explicit jurisdiction are required." });
    const province = restaurant.province;
    const commission = Math.round(sub * (config.base_commission_percent || 20)) / 100;
    const deliveryFee = config.base_delivery_fee || 8.29;
    const serviceFee = config.base_service_fee || 12.00;
    const surge = config.peak_surge || 1.25;
    const tax = Math.round(sub * 0.05 * 100) / 100; // customer-facing GST placeholder; tax review remains separate
    const total = Math.round((sub + deliveryFee + serviceFee + tax + tipAmt) * 100) / 100;
    // Quote-time offer is provisional. Final engaged distance and settled pay come from the driver client.
    const driverPay = deliveryFee * 0.50;
    const bitefulNet = Math.round((serviceFee + commission + (deliveryFee - driverPay)) * 100) / 100;
    res.json({
      subtotal: sub, commission, delivery_fee: deliveryFee, service_fee: serviceFee,
      tax, tip: tipAmt, total, surge_multiplier: surge,
      driver_pay: driverPay, driver_base_pay: driverPay, driver_distance_pay: 0,
      driver_time_pay: 0, driver_tip_share: tipAmt, driver_total: driverPay + tipAmt,
      biteful_net: bitefulNet, restaurant_payout: Math.round((sub - commission) * 100) / 100,
      province: province || null, country: restaurant.country || null, currency: null,
      pay_requires_approved_jurisdiction_rule: true,
      customer_facing: { subtotal: sub, delivery_fee: deliveryFee, service_fee: serviceFee, tax, tip: tipAmt, total }
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Order tracking
app.get("/api/orders/:id/track", authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT id, status, driver_lat, driver_lng, driver_name, driver_phone, customer_pin, estimated_delivery, created_at, updated_at FROM orders WHERE id = $1",
      [req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: "Order not found" });
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin analytics
app.get("/api/admin/analytics", authenticateToken, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: "Admin only" });
  try {
    const [orders, revenue, topRestaurants, recentOrders] = await Promise.all([
      pool.query("SELECT COUNT(*) as total, COUNT(CASE WHEN status='delivered' THEN 1 END) as delivered, COUNT(CASE WHEN status='cancelled' THEN 1 END) as cancelled FROM orders"),
      pool.query("SELECT COALESCE(SUM(total),0)::float as gross, COALESCE(SUM(biteful_net),0)::float as net, COALESCE(SUM(commission_amount),0)::float as commission FROM orders WHERE status='delivered'"),
      pool.query("SELECT restaurant_name, COUNT(*) as orders, COALESCE(SUM(subtotal),0)::float as gmv FROM orders WHERE status='delivered' GROUP BY restaurant_name ORDER BY gmv DESC LIMIT 10"),
      pool.query("SELECT id, restaurant_name, total, status, province, created_at FROM orders ORDER BY created_at DESC LIMIT 20")
    ]);
    res.json({ orders: orders.rows[0], revenue: revenue.rows[0], top_restaurants: topRestaurants.rows, recent_orders: recentOrders.rows });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// User profile update
app.patch("/api/users/profile", authenticateToken, async (req, res) => {
  const { name, phone, photo_url } = req.body;
  try {
    const result = await pool.query(
      "UPDATE users SET name=COALESCE($1,name), phone=COALESCE($2,phone), photo_url=COALESCE($3,photo_url) WHERE id=$4 RETURNING id, email, name, role, phone, photo_url",
      [name, phone, photo_url, req.user.id]
    );
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Contact form endpoint
app.post("/api/contact", async (req, res) => {
  const { name, email, subject, message } = req.body;
  try {
    console.log(`[CONTACT] ${name} (${email}): ${subject} - ${message}`);
    // Email to support (non-blocking, logged)
    sendEmail("support@boufet.com", `Contact: ${subject || 'General'}`, `<p><strong>From:</strong> ${name} (${email})</p><p>${message}</p>`).catch(() => {});
    res.json({ success: true, message: "Message received" });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Driver payout history
app.get("/api/drivers/payouts", authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT id, amount, status, method, created_at, processed_at FROM driver_payouts WHERE driver_id = $1 ORDER BY created_at DESC LIMIT 20",
      [req.user.id]
    );
    res.json(result.rows);
  } catch (err) { res.json([]); }
});

// Restaurant order stats
app.get("/api/restaurants/:id/stats", authenticateToken, async (req, res) => {
  try {
    const [today, week, month] = await Promise.all([
      pool.query("SELECT COUNT(*) as orders, COALESCE(SUM(subtotal),0)::float as revenue FROM orders WHERE restaurant_id=$1 AND created_at::date=CURRENT_DATE AND status!='cancelled'", [req.params.id]),
      pool.query("SELECT COUNT(*) as orders, COALESCE(SUM(subtotal),0)::float as revenue FROM orders WHERE restaurant_id=$1 AND created_at>=CURRENT_DATE-INTERVAL '7 days' AND status!='cancelled'", [req.params.id]),
      pool.query("SELECT COUNT(*) as orders, COALESCE(SUM(subtotal),0)::float as revenue FROM orders WHERE restaurant_id=$1 AND created_at>=CURRENT_DATE-INTERVAL '30 days' AND status!='cancelled'", [req.params.id])
    ]);
    res.json({ today: today.rows[0], week: week.rows[0], month: month.rows[0] });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Socket.IO connection handling
io.on("connection", (socket) => {
  console.log("Client connected:", socket.id);

  socket.on("join_restaurant", (restaurantId) => {
    socket.join(restaurantId);
    console.log(`Socket ${socket.id} joined restaurant ${restaurantId}`);
  });

  socket.on("join_driver", (driverId) => {
    socket.join(driverId);
    console.log(`Socket ${socket.id} joined driver ${driverId}`);
  });

  socket.on("update_location", (data) => {
    // data: { orderId, lat, lng }
    if (runtime.externalSideEffects) io.emit("driver_location", data);
  });

  socket.on("disconnect", () => {
    console.log("Client disconnected");
  });
});

// ============================================================================
// ENSURE TABLES EXIST (auto-migration for Railway)
// ============================================================================
async function ensurePricingTables() {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS pricing_config (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      restaurant_id UUID UNIQUE REFERENCES restaurants(id) ON DELETE CASCADE,
      daily_capacity INTEGER DEFAULT 100,
      base_commission_percent DECIMAL(5,2) DEFAULT 20.00,
      base_delivery_fee DECIMAL(10,2) DEFAULT 8.29,
      base_service_fee DECIMAL(10,2) DEFAULT 12.00,
      peak_surge DECIMAL(4,2) DEFAULT 1.25,
      weekend_surge DECIMAL(4,2) DEFAULT 1.10,
      promo_discount DECIMAL(5,2) DEFAULT 0,
      auto_pause_at_capacity BOOLEAN DEFAULT true,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS restaurant_daily_stats (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      restaurant_id UUID REFERENCES restaurants(id) ON DELETE CASCADE,
      stat_date DATE NOT NULL DEFAULT CURRENT_DATE,
      total_orders_today INTEGER DEFAULT 0,
      current_active_orders INTEGER DEFAULT 0,
      delivery_radius_km DECIMAL(5,2) DEFAULT 5.0,
      accepting_orders BOOLEAN DEFAULT true,
      paused_reason TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(restaurant_id, stat_date)
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS restaurant_payouts (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      restaurant_id UUID REFERENCES restaurants(id),
      period_start DATE, period_end DATE,
      total_orders INTEGER DEFAULT 0, gmv DECIMAL(12,2) DEFAULT 0,
      commission DECIMAL(12,2) DEFAULT 0, payout_amount DECIMAL(12,2) DEFAULT 0,
      status TEXT DEFAULT 'pending', paid_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS province TEXT DEFAULT 'BC'`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS commission_amount DECIMAL(10,2) DEFAULT 0`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS driver_pay DECIMAL(10,2) DEFAULT 0`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS driver_base_pay DECIMAL(10,2) DEFAULT 0`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS driver_distance_pay DECIMAL(10,2) DEFAULT 0`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS driver_time_pay DECIMAL(10,2) DEFAULT 0`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS driver_tip_share DECIMAL(10,2) DEFAULT 0`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS driver_total DECIMAL(10,2) DEFAULT 0`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS biteful_net DECIMAL(10,2) DEFAULT 0`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS restaurant_payout DECIMAL(10,2) DEFAULT 0`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_distance_km DECIMAL(8,2)`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_duration_minutes INTEGER`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_zone TEXT`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS pickup_instructions TEXT`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_instructions TEXT`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_status TEXT DEFAULT 'pending'`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS stripe_payment_intent TEXT`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS driver_name TEXT`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS driver_phone TEXT`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS driver_arrived_at TIMESTAMPTZ`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS customer_pin TEXT`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS estimated_delivery TIMESTAMPTZ`);
    console.log("[DB] Pricing tables ensured");
  } catch (err) {
    console.error("[DB] Migration error:", err.message);
    throw err;
  }
}

async function createDriverShiftsTable() {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS driver_shifts (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      driver_id UUID REFERENCES users(id) ON DELETE CASCADE,
      started_at TIMESTAMPTZ DEFAULT NOW(),
      ended_at TIMESTAMPTZ,
      total_hours DECIMAL(6,2) DEFAULT 0,
      status TEXT DEFAULT 'active',
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS driver_breaks (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      driver_id UUID REFERENCES users(id) ON DELETE CASCADE,
      reason TEXT DEFAULT 'break',
      duration_minutes INTEGER DEFAULT 30,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    console.log("[DB] Driver shifts table ensured");
  } catch (err) {
    console.error("[DB] Shifts migration error:", err.message);
    throw err;
  }
}

async function fixDriverTipShare() {
  try {
    await pool.query(`UPDATE orders SET driver_tip_share = tip, driver_total = driver_pay + tip WHERE tip > 0 AND (driver_tip_share = 0 OR driver_tip_share IS NULL)`);
    console.log("[DB] Driver tip share fixed");
  } catch (err) {
    console.error("[DB] Tip fix error:", err.message);
    throw err;
  }
}

async function ensureUserVerificationColumns() {
  try {
    await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS is_verified BOOLEAN DEFAULT FALSE");
    await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS verification_code TEXT");
    await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS verification_expires TIMESTAMPTZ");
    await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS reset_code TEXT");
    await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS reset_expires TIMESTAMPTZ");
    console.log("[DB] User verification columns ensured");
  } catch (err) {
    console.error("[DB] Verification columns error:", err.message);
    throw err;
  }
}

async function createMessagesTable() {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS messages (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id UUID REFERENCES orders(id) ON DELETE CASCADE,
      sender_id UUID REFERENCES users(id),
      content TEXT NOT NULL,
      read_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    console.log("[DB] Messages table ensured");
  } catch (err) {
    console.error("[DB] Messages migration error:", err.message);
    throw err;
  }
}

// ===================== BOUFET VERIFICATION ENDPOINTS =====================

// Register with email verification
app.post("/api/auth/register-boufet", async (req, res) => {
  const { email, password, name, role, phone } = req.body;
  try {
    const existing = await pool.query("SELECT id FROM users WHERE email = $1", [email]);
    if (existing.rows.length > 0) return res.status(400).json({ error: "Email already registered" });
    const hashedPassword = await bcrypt.hash(password, 10);
    const userId = uuidv4();
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const expires = new Date(Date.now() + 10 * 60 * 1000);
    await pool.query(
      "INSERT INTO users (id, email, password_hash, name, role, phone, is_verified, verification_code, verification_expires) VALUES ($1,$2,$3,$4,$5,$6,false,$7,$8)",
      [userId, email, hashedPassword, name, role || 'customer', phone, code, expires]
    );
    await sendEmail(email, "Your Boufet Verification Code", `<div style="font-family:serif;text-align:center;padding:40px"><h1 style="color:#c9a84c">Boufet</h1><p>Your verification code:</p><h2 style="letter-spacing:8px;font-size:36px">${code}</h2><p>Expires in 10 minutes</p></div>`);
    res.status(201).json({ success: true, user_id: userId, message: "Verification code sent to email" });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post("/api/auth/verify-email", async (req, res) => {
  const { user_id, code } = req.body;
  try {
    const result = await pool.query("SELECT * FROM users WHERE id = $1 AND verification_code = $2 AND verification_expires > NOW()", [user_id, code]);
    if (result.rows.length === 0) return res.status(400).json({ error: "Invalid or expired code" });
    const user = result.rows[0];
    await pool.query("UPDATE users SET is_verified = true, verification_code = NULL WHERE id = $1", [user_id]);
    if (user.role === 'driver') await pool.query("INSERT INTO drivers (user_id, vehicle_type, is_online) VALUES ($1,'car',false) ON CONFLICT DO NOTHING", [user_id]);
    const token = jwt.sign({ id: user.id, email: user.email, role: user.role }, JWT_SECRET);
    await sendEmail(user.email, "Welcome to Boufet", `<h1>Welcome, ${user.name}!</h1><p>Your account is verified. Delivery, elevated.</p>`);
    res.json({ user: { id: user.id, email: user.email, name: user.name, role: user.role }, token });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post("/api/auth/resend-code", async (req, res) => {
  const { user_id } = req.body;
  try {
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const expires = new Date(Date.now() + 10 * 60 * 1000);
    const result = await pool.query("UPDATE users SET verification_code=$1, verification_expires=$2 WHERE id=$3 AND is_verified=false RETURNING email", [code, expires, user_id]);
    if (result.rows.length === 0) return res.status(400).json({ error: "User not found or already verified" });
    await sendEmail(result.rows[0].email, "Boufet Verification Code", `<h2>Your code: ${code}</h2><p>Expires in 10 minutes</p>`);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post("/api/auth/forgot-password", async (req, res) => {
  const { email } = req.body;
  try {
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const expires = new Date(Date.now() + 10 * 60 * 1000);
    const result = await pool.query("UPDATE users SET reset_code=$1, reset_expires=$2 WHERE email=$3 RETURNING id", [code, expires, email]);
    if (result.rows.length > 0) await sendEmail(email, "Boufet Password Reset", `<h2>Reset code: ${code}</h2><p>Expires in 10 minutes. If you didn't request this, ignore this email.</p>`);
    res.json({ success: true, message: "If that email exists, a reset code has been sent" });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post("/api/auth/reset-password", async (req, res) => {
  const { email, code, new_password } = req.body;
  try {
    const result = await pool.query("SELECT id FROM users WHERE email=$1 AND reset_code=$2 AND reset_expires>NOW()", [email, code]);
    if (result.rows.length === 0) return res.status(400).json({ error: "Invalid or expired code" });
    const hash = await bcrypt.hash(new_password, 10);
    await pool.query("UPDATE users SET password_hash=$1, reset_code=NULL, reset_expires=NULL WHERE id=$2", [hash, result.rows[0].id]);
    res.json({ success: true, message: "Password updated" });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Boufet Concierge Chat
app.post("/api/concierge", authenticateToken, async (req, res) => {
  const { message } = req.body;
  try {
    const responses = {
      order: "I can see your recent orders. Would you like me to reorder from your favorite restaurant?",
      help: "I'm your Boufet concierge. I can help you order, track deliveries, manage reservations, or connect you with a restaurant.",
      reservation: "I'd be happy to arrange a reservation. Which restaurant and how many guests?",
      recommend: "Based on your preferences, I recommend trying our highest-rated restaurants nearby. Shall I show you?",
      default: "Thank you for reaching out. I'm here to make your Boufet experience exceptional. How may I assist you?"
    };
    const lower = (message || '').toLowerCase();
    let response = responses.default;
    if (lower.includes('order') || lower.includes('reorder')) response = responses.order;
    else if (lower.includes('help')) response = responses.help;
    else if (lower.includes('reserv') || lower.includes('table')) response = responses.reservation;
    else if (lower.includes('recommend') || lower.includes('suggest')) response = responses.recommend;
    res.json({ response, concierge: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Boufet home screen config
app.get("/api/boufet/home", async (req, res) => {
  try {
    const featured = await pool.query("SELECT * FROM restaurants WHERE is_active = true ORDER BY rating DESC NULLS LAST LIMIT 6");
    const categories = await pool.query("SELECT DISTINCT cuisine_type FROM restaurants WHERE cuisine_type IS NOT NULL AND is_active = true");
    res.json({
      tagline: "Delivery, elevated.",
      featured: featured.rows,
      categories: categories.rows.map(r => r.cuisine_type),
      concierge_available: true
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Boufet order with verification check
app.post("/api/boufet/order", authenticateToken, async (req, res) => {
  try {
    const user = await pool.query("SELECT is_verified FROM users WHERE id = $1", [req.user.id]);
    if (!user.rows[0]?.is_verified) return res.status(403).json({ error: "Please verify your email first", needs_verification: true });
    // Forward to main order creation logic
    req.url = "/api/orders";
    res.status(307).json({ message: "Use /api/orders endpoint", verified: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Boufet Push Notification Token Storage
app.post("/api/notifications/push-token", authenticateToken, async (req, res) => {
  const { token, platform } = req.body;
  try {
    await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS push_token TEXT");
    await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS push_platform TEXT");
    await pool.query("UPDATE users SET push_token = $1, push_platform = $2 WHERE id = $3", [token, platform, req.user.id]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin: send push notification
app.post("/api/admin/notifications/send", authenticateToken, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: "Admin only" });
  const { title, body, target_role } = req.body;
  try {
    let query = "SELECT id, push_token FROM users WHERE push_token IS NOT NULL";
    if (target_role) query += ` AND role = '${target_role}'`;
    const result = await pool.query(query);
    // Store notification in DB for each user
    for (const user of result.rows) {
      await pool.query("INSERT INTO notifications (user_id, title, message, type) VALUES ($1,$2,$3,'push')", [user.id, title, body]);
    }
    // Expo Push API
    if (result.rows.length > 0) {
      const messages = result.rows.filter(u => u.push_token).map(u => ({
        to: u.push_token, title, body, sound: 'default'
      }));
      if (messages.length > 0 && runtime.externalSideEffects) {
        await fetch('https://exp.host/--/api/v2/push/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(messages)
        }).catch(() => {});
      }
    }
    res.json({ success: true, sent_to: result.rows.length });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Order messages (chat)
app.get("/api/orders/:orderId/messages", authenticateToken, async (req, res) => {
  try {
    const result = await pool.query("SELECT m.*, u.name as sender_name, u.role as sender_role FROM messages m JOIN users u ON m.sender_id = u.id WHERE m.order_id = $1 ORDER BY m.created_at ASC", [req.params.orderId]);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post("/api/orders/:orderId/messages", authenticateToken, async (req, res) => {
  const { content } = req.body;
  try {
    const result = await pool.query("INSERT INTO messages (order_id, sender_id, content) VALUES ($1,$2,$3) RETURNING *", [req.params.orderId, req.user.id, content]);
    if (runtime.externalSideEffects) io.emit("new_message", { order_id: req.params.orderId, ...result.rows[0] });
    res.status(201).json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Driver referral endpoint
app.post("/api/drivers/referral", authenticateToken, async (req, res) => {
  try {
    const code = 'BOUFET-' + req.user.id.slice(0, 8).toUpperCase();
    res.json({ referral_code: code, bonus_amount: 50, description: 'Earn $50 for each driver who completes 10 deliveries' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin subscriptions
app.get("/api/admin/subscriptions", authenticateToken, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: "Admin only" });
  try {
    const result = await pool.query("SELECT * FROM subscriptions ORDER BY created_at DESC");
    res.json(result.rows);
  } catch (err) { res.json([]); }
});

const PORT = process.env.PORT || 3001;

// Optional production-only keepalive to prevent Railway free tier sleeping
if (runtime.keepalive && runtime.externalSideEffects) {
  const KEEPALIVE_URL = process.env.RENDER_EXTERNAL_URL || process.env.BASE_URL;
  if (KEEPALIVE_URL) {
    setInterval(() => {
      fetch(`${KEEPALIVE_URL}/api/health`).then(r => {
        console.log(`[KEEPALIVE] ${r.status}`);
      }).catch(() => {});
    }, 10 * 60 * 1000); // every 10 minutes
  }
}

runStartupSafely({
  env: process.env,
  pool,
  migrate: async () => {
    await ensurePricingTables();
    await createDriverShiftsTable();
    await ensureUserVerificationColumns();
    await createMessagesTable();
  },
  backfill: fixDriverTipShare,
  listen: () => new Promise((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(PORT, "0.0.0.0", () => {
      console.log(`[BOUFET API] Running on port ${PORT} in ${runtime.appEnv}`);
      resolve();
    });
  }),
}).catch((error) => {
  console.error(`[STARTUP BLOCKED] ${error.code || "STARTUP_FAILED"}: ${error.message}`);
  process.exitCode = 1;
});
