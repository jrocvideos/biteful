import dotenv from "dotenv";
dotenv.config();

import express from "express";
import cors from "cors";
import pkg from "pg";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { v4 as uuidv4 } from "uuid";
import crypto from "crypto";
// Allowed browser origins. Outside production only, CORS_EXTRA_ORIGINS may add more (comma-separated; a leading "*." allows
// any subdomain, e.g. "*.vercel.app" for preview links of the staging demo). Production ignores it.
function corsOrigin(list) {
  const extra = process.env.APP_ENV && process.env.APP_ENV !== "production" ? String(process.env.CORS_EXTRA_ORIGINS || "").split(",").map((x) => x.trim()).filter(Boolean) : [];
  if (!extra.length) return list;
  return (origin, cb) => {
    if (!origin || list.includes(origin)) return cb(null, true);
    const ok = extra.some((e) => (e.startsWith("*.") ? /^https:\/\/[a-z0-9-]+\./i.test(origin) && origin.toLowerCase().endsWith(e.slice(1).toLowerCase()) : e === origin));
    cb(null, ok);
  };
}
import Stripe from "stripe";
import nodemailer from "nodemailer";
import { createServer } from "http";
import { Server } from "socket.io";
import { initIvrs } from "./ivrs.js";
import {
  assertExternalSideEffectAllowed,
  resolveRuntimeConfig,
  runStartupSafely,
} from "./environment-guard.js";
import { getApprovedPayRule, requireOrderPayRule } from "./pay-rule-store.js";
import { registerPayAdminRoutes } from "./pay-admin-routes.js";
import { calculateDriverStatement, settleDriverOrder } from "./driver-pay-service.js";
import { registerShopDeliverRoutes } from "./shop-deliver-routes.js";
import { ensureShopDeliverTables } from "./shop-deliver-schema.js";

const runtime = resolveRuntimeConfig(process.env);
const { Pool } = pkg;
const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: { origin: corsOrigin(["https://boufet-kds-app.vercel.app", "https://boufet-kds-standalone.vercel.app", "https://biteful.vercel.app", "https://boufet.com", "https://www.boufet.com", "http://localhost:5173", "https://localhost", "capacitor://localhost", "https://boufet-driver-standalone.vercel.app"]), methods: ["GET", "POST"], credentials: true },
  transports: ["polling", "websocket"],
  allowEIO3: true,
  pingTimeout: 20000,
  pingInterval: 5000,
  upgradeTimeout: 10000,
  httpCompression: false,
  maxHttpBufferSize: 1e6,
});

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY || "sk_test_placeholder");

// ==================== EMAIL ====================
// Railway's Hobby plan blocks outbound SMTP (ports 25/465/587), so email goes out over HTTPS:
// BREVO_API_KEY (preferred), RESEND_API_KEY or SENDGRID_API_KEY. The sender is FROM_EMAIL and must be verified
// with that provider. Throws on failure so callers can log the reason.
const sendEmail = async ({ to, subject, html, text, replyTo }) => {
  assertExternalSideEffectAllowed(runtime);
  const fromAddr = process.env.FROM_EMAIL || process.env.NOTIFY_EMAIL_1 || "friendlyconcierge@protonmail.com";
  const recipients = String(to).split(",").map((t) => t.trim()).filter(Boolean);
  if (process.env.BREVO_API_KEY) {
    const r = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": process.env.BREVO_API_KEY, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        sender: { name: "Boufet", email: fromAddr },
        to: recipients.map((email) => ({ email })),
        ...(replyTo ? { replyTo: { email: replyTo } } : {}),
        subject,
        ...(html ? { htmlContent: html } : {}),
        ...(text ? { textContent: text } : {}),
      }),
    });
    if (!r.ok) throw new Error(`Brevo ${r.status}: ${(await r.text()).slice(0, 300)}`);
    return;
  }
  if (process.env.RESEND_API_KEY) {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: `Boufet <${fromAddr}>`, to: recipients, subject, html, text, ...(replyTo ? { reply_to: replyTo } : {}) }),
    });
    if (!r.ok) throw new Error(`Resend ${r.status}: ${(await r.text()).slice(0, 300)}`);
    return;
  }
  if (process.env.SENDGRID_API_KEY) {
    const content = [];
    if (text) content.push({ type: "text/plain", value: text });
    if (html) content.push({ type: "text/html", value: html });
    const r = await fetch("https://api.sendgrid.com/v3/mail/send", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.SENDGRID_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        personalizations: [{ to: recipients.map((email) => ({ email })) }],
        from: { email: fromAddr, name: "Boufet" },
        ...(replyTo ? { reply_to: { email: replyTo } } : {}),
        subject,
        content,
      }),
    });
    if (!r.ok) throw new Error(`SendGrid ${r.status}: ${(await r.text()).slice(0, 300)}`);
    return;
  }
  throw new Error("No email service configured: set BREVO_API_KEY (or RESEND_API_KEY / SENDGRID_API_KEY) and FROM_EMAIL on Railway");
};

// ==================== SECURITY SETTINGS ====================
// JWT_SECRET must be set on Railway (same value on every backend service).
// Without it, a random secret is used: secure, but everyone is logged out on each restart.
const JWT_SECRET = process.env.JWT_SECRET || (() => {
  console.error("[SECURITY] JWT_SECRET is not set. Using a random secret; all logins reset on every restart. Set JWT_SECRET on Railway.");
  return crypto.randomBytes(32).toString("hex");
})();
const TOKEN_TTL = "30d";
const PUBLIC_SIGNUP_ROLES = ["customer", "driver"]; // admin/restaurant accounts are never created by public sign-up
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const API_PUBLIC_URL = process.env.API_PUBLIC_URL || "https://api.boufet.com";
const APP_URL = process.env.APP_URL || "https://boufet.com";
const MAIL_FROM = process.env.FROM_EMAIL || process.env.NOTIFY_EMAIL_1 || "friendlyconcierge@protonmail.com"; // must be a verified sender in SendGrid

const escapeHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const sendVerificationEmail = async (user, verifyToken) => {
  const link = `${API_PUBLIC_URL}/api/auth/verify-email?token=${verifyToken}`;
  const name = escapeHtml(user.first_name || "there");
  try {
    await sendEmail({
      from: `"Boufet" <${MAIL_FROM}>`,
      to: user.email,
      subject: "Confirm your Boufet account",
      text: `Hi ${user.first_name || "there"},\n\nConfirm your Boufet account by opening this link:\n${link}\n\nThe link works for 48 hours. If you didn't sign up for Boufet, ignore this email.`,
      html: `
        <div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto">
          <div style="background:#0d9488;padding:24px;border-radius:12px 12px 0 0">
            <h1 style="color:white;margin:0;font-size:22px">Welcome to Boufet</h1>
          </div>
          <div style="background:#f9fafb;padding:24px;border-radius:0 0 12px 12px;border:1px solid #e5e7eb">
            <p style="font-size:16px;color:#111827">Hi ${name},</p>
            <p style="font-size:15px;color:#374151">Confirm your email to finish setting up your account.</p>
            <p style="text-align:center;margin:28px 0">
              <a href="${link}" style="background:#0d9488;color:white;padding:14px 28px;border-radius:10px;text-decoration:none;font-weight:bold">Confirm my email</a>
            </p>
            <p style="font-size:13px;color:#6b7280">The link works for 48 hours. If you didn't sign up for Boufet, ignore this email.</p>
          </div>
        </div>`,
    });
    console.log("[EMAIL] verification sent to user", user.id);
  } catch (err) {
    console.error("[EMAIL] verification failed:", err.message);
  }
};

const verifyResultPage = (ok, expired) => `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Boufet</title></head>
<body style="font-family:Arial,sans-serif;background:#fafaf9;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0">
<div style="text-align:center;max-width:420px;padding:24px">
<div style="font-size:48px">${ok ? "&#9989;" : "&#9888;&#65039;"}</div>
<h1 style="color:#1c1917">${ok ? "Email confirmed" : expired ? "This link has expired" : "This link isn't valid"}</h1>
<p style="color:#57534e">${ok ? "Your Boufet account is all set." : "Sign in to Boufet and request a new confirmation email."}</p>
<a href="${APP_URL}" style="display:inline-block;margin-top:16px;background:#0d9488;color:white;padding:12px 24px;border-radius:10px;text-decoration:none;font-weight:bold">Go to Boufet</a>
</div></body></html>`;

const sendRestaurantAlert = async (raw) => {
  const data = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, escapeHtml(v)]));
  const msg = {
    from: MAIL_FROM,
    // Team inbox for restaurant applications: set OPS_EMAIL on Railway (comma-separate several addresses)
    to: process.env.OPS_EMAIL || "friendlyconcierge@protonmail.com",
    subject: `🍽️ New Restaurant Application — ${String(raw.restaurantName || "").slice(0, 100)}`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto">
        <div style="background:#0d9488;padding:24px;border-radius:12px 12px 0 0">
          <h1 style="color:white;margin:0;font-size:24px">New Restaurant Partner Application</h1>
          <p style="color:#ccfbf1;margin:8px 0 0">Boufet — Action Required</p>
        </div>
        <div style="background:#f9fafb;padding:24px;border-radius:0 0 12px 12px;border:1px solid #e5e7eb">
          <table style="width:100%;border-collapse:collapse">
            <tr><td style="padding:8px 0;color:#6b7280;font-size:14px">Restaurant Name</td><td style="padding:8px 0;font-weight:bold">${data.restaurantName}</td></tr>
            <tr><td style="padding:8px 0;color:#6b7280;font-size:14px">Owner Name</td><td style="padding:8px 0;font-weight:bold">${data.ownerName}</td></tr>
            <tr><td style="padding:8px 0;color:#6b7280;font-size:14px">Email</td><td style="padding:8px 0"><a href="mailto:${data.email}">${data.email}</a></td></tr>
            <tr><td style="padding:8px 0;color:#6b7280;font-size:14px">Phone</td><td style="padding:8px 0"><a href="tel:${data.phone}">${data.phone}</a></td></tr>
            <tr><td style="padding:8px 0;color:#6b7280;font-size:14px">Address</td><td style="padding:8px 0">${data.address}</td></tr>
            <tr><td style="padding:8px 0;color:#6b7280;font-size:14px">Cuisine</td><td style="padding:8px 0">${data.cuisine}</td></tr>
            <tr><td style="padding:8px 0;color:#6b7280;font-size:14px">Avg Monthly Orders</td><td style="padding:8px 0">${data.avgMonthlyOrders}</td></tr>
            <tr><td style="padding:8px 0;color:#6b7280;font-size:14px">Message</td><td style="padding:8px 0">${data.message || "None"}</td></tr>
          </table>
          <div style="margin-top:24px;padding:16px;background:#ccfbf1;border-radius:8px;border-left:4px solid #0d9488">
            <p style="margin:0;font-weight:bold;color:#0d9488">Action Required</p>
            <p style="margin:8px 0 0;color:#374151;font-size:14px">Call or email this restaurant within 24 hours to confirm their application and get them onboarded.</p>
          </div>
          <p style="margin-top:24px;font-size:12px;color:#9ca3af;text-align:center">Boufet — boufet.com</p>
        </div>
      </div>
    `,
  };
  try {
    await sendEmail(msg);
    console.log("Restaurant alert sent to team");
    return true;
  } catch (err) {
    console.error("Email error:", err.message);
    return false;
  }
};

// PostgreSQL connection
const pool = new Pool({
  connectionString: runtime.databaseUrl,
  max: 20,                // max 20 connections in pool
  idleTimeoutMillis: 30000,   // close idle connections after 30s
  connectionTimeoutMillis: 2000, // fail fast if no connection available
  ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : false,
});

app.use(cors({ origin: corsOrigin(["https://boufet-kds-app.vercel.app", "https://boufet-kds-standalone.vercel.app", "https://biteful.vercel.app", "https://boufet.com", "https://www.boufet.com", "http://localhost:5173", "https://localhost", "capacitor://localhost", "http://localhost:19006", "https://boufet-driver-standalone.vercel.app"]), credentials: true }));
app.use(express.json());

// Auth middleware
const auth = async (req, res, next) => {
  try {
    const token = req.headers.authorization?.split(" ")[1];
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch (e) {
    res.status(401).json({ error: "Invalid token" });
  }
};

// Kitchen screen (x-kds-secret) or a signed-in driver/admin/restaurant (Bearer token).
// The token is verified, not just checked for presence.
const driverOrKds = (req, res, next) => {
  const kdsSecret = req.headers["x-kds-secret"];
  if (kdsSecret) {
    // Shared secret is only accepted when KDS_SECRET is set on the server; the old built-in value no longer works.
    if (process.env.KDS_SECRET && kdsSecret === process.env.KDS_SECRET) { req.isKds = true; return next(); }
    return res.status(401).json({ error: "Invalid KDS secret" });
  }
  try {
    const token = req.headers.authorization?.split(" ")[1];
    const decoded = jwt.verify(token, JWT_SECRET);
    // A kitchen screen signed in with its restaurant PIN
    if (decoded.type === "kds" && decoded.restaurant_id) { req.kds = { restaurant_id: decoded.restaurant_id }; return next(); }
    if (!["driver", "admin", "restaurant"].includes(decoded.role)) return res.status(403).json({ error: "Not allowed" });
    req.user = decoded;
    next();
  } catch (e) {
    res.status(401).json({ error: "Unauthorized" });
  }
};

// A kitchen screen may only act on its own restaurant's orders. Returns false (and answers) when it may not.
const kdsMayActOn = async (req, res, orderId) => {
  if (!req.kds) return true;
  const own = await pool.query("SELECT 1 FROM orders WHERE id = $1 AND restaurant_id::text = $2", [orderId, String(req.kds.restaurant_id)]);
  if (own.rows.length) return true;
  res.status(403).json({ error: "This order belongs to another restaurant" });
  return false;
};

// Signed-in driver (or admin) only.
const driverOnly = (req, res, next) => auth(req, res, () => {
  if (!["driver", "admin"].includes(req.user.role)) return res.status(403).json({ error: "Drivers only" });
  next();
});

// ==================== AUTH ====================
app.post("/api/auth/register", async (req, res) => {
  const { password, phone, first_name, last_name } = req.body;
  const email = String(req.body.email || "").trim().toLowerCase();
  const role = PUBLIC_SIGNUP_ROLES.includes(req.body.role) ? req.body.role : "customer";
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: "Please enter a valid email address" });
  if (!password || String(password).length < 6) return res.status(400).json({ error: "Password must be at least 6 characters" });
  try {
    const existing = await pool.query("SELECT 1 FROM users WHERE LOWER(email) = $1", [email]);
    if (existing.rows.length > 0) return res.status(400).json({ error: "An account with this email already exists. Please sign in." });
    const hash = await bcrypt.hash(password, 10);
    const verifyToken = crypto.randomBytes(32).toString("hex");
    const result = await pool.query(
      "INSERT INTO users (id, email, password_hash, phone, first_name, last_name, role, email_verified, email_verify_token, email_verify_sent_at) VALUES ($1, $2, $3, $4, $5, $6, $7, false, $8, NOW()) RETURNING id, email, role, first_name",
      [uuidv4(), email, hash, phone, first_name, last_name, role, verifyToken]
    );
    const user = result.rows[0];
    sendVerificationEmail(user, verifyToken); // don't make sign-up wait for email
    const token = jwt.sign({ id: user.id, email: user.email, role: user.role }, JWT_SECRET, { expiresIn: TOKEN_TTL });
    // First 17 driver sign-ups become Founding Drivers (priority + bonus); the first few are active, the rest waitlisted.
    if (user.role === "driver") await claimFoundingSpot(user.email, [first_name, last_name].filter(Boolean).join(" "), "driver_account").catch(() => {});
    res.json({ token, user: { ...user, email_verified: false } });
  } catch (err) {
    console.error("[REGISTER]", err.message);
    res.status(400).json({ error: "Could not create account. Please try again." });
  }
});

// Confirmation link from the email
app.get("/api/auth/verify-email", async (req, res) => {
  const token = String(req.query.token || "");
  try {
    if (!/^[a-f0-9]{64}$/.test(token)) return res.status(400).send(verifyResultPage(false, false));
    const r = await pool.query(
      "UPDATE users SET email_verified = true, email_verified_at = NOW(), email_verify_token = NULL WHERE email_verify_token = $1 AND email_verify_sent_at > NOW() - INTERVAL '48 hours' RETURNING id",
      [token]
    );
    if (r.rows.length > 0) return res.send(verifyResultPage(true, false));
    const stale = await pool.query("SELECT 1 FROM users WHERE email_verify_token = $1", [token]);
    res.status(400).send(verifyResultPage(false, stale.rows.length > 0));
  } catch (err) {
    console.error("[VERIFY EMAIL]", err.message);
    res.status(500).send(verifyResultPage(false, false));
  }
});

// Send a new confirmation email (signed-in user)
app.post("/api/auth/resend-verification", auth, async (req, res) => {
  try {
    const r = await pool.query("SELECT id, email, first_name, email_verified, email_verify_sent_at FROM users WHERE id = $1", [req.user.id]);
    const user = r.rows[0];
    if (!user) return res.status(404).json({ error: "Account not found" });
    if (user.email_verified) return res.json({ sent: false, already_verified: true });
    if (user.email_verify_sent_at && Date.now() - new Date(user.email_verify_sent_at).getTime() < 60000) {
      return res.status(429).json({ error: "Please wait a minute before requesting another email" });
    }
    const verifyToken = crypto.randomBytes(32).toString("hex");
    await pool.query("UPDATE users SET email_verify_token = $1, email_verify_sent_at = NOW() WHERE id = $2", [verifyToken, user.id]);
    await sendVerificationEmail(user, verifyToken);
    res.json({ sent: true });
  } catch (err) {
    console.error("[RESEND VERIFY]", err.message);
    res.status(500).json({ error: "Could not send email" });
  }
});

app.post("/api/auth/login", async (req, res) => {
  const { password } = req.body;
  const email = String(req.body.email || "").trim().toLowerCase();
  try {
    const result = await pool.query("SELECT * FROM users WHERE LOWER(email) = $1", [email]);
    const user = result.rows[0];
    const valid = user && password ? await bcrypt.compare(password, user.password_hash) : false;
    if (!valid) return res.status(400).json({ error: "Incorrect email or password" });
    const token = jwt.sign({ id: user.id, email: user.email, role: user.role }, JWT_SECRET, { expiresIn: TOKEN_TTL });
    res.json({ token, user: { id: user.id, email: user.email, role: user.role, first_name: user.first_name, email_verified: !!user.email_verified } });
  } catch (err) {
    console.error("[LOGIN]", err.message);
    res.status(400).json({ error: "Could not sign in. Please try again." });
  }
});

// ==================== PASSWORD RESET ====================
// Flow: "Forgot password?" on the sign-in page -> POST /api/auth/forgot-password
//       -> email with a one-hour link -> GET /api/auth/reset-password (form page)
//       -> POST /api/auth/reset-password (saves the new password).
// Only a SHA-256 hash of the reset token is stored, so a database leak can't be used to reset passwords.
const sha256 = (v) => crypto.createHash("sha256").update(String(v)).digest("hex");

const resetPage = (body) => `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Reset your Boufet password</title></head>
<body style="font-family:Arial,sans-serif;background:#fafaf9;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0">
<div style="width:100%;max-width:400px;padding:24px;text-align:center">${body}</div></body></html>`;

const goToBoufet = `<a href="${APP_URL}/login" style="display:inline-block;margin-top:16px;background:#0d9488;color:white;padding:12px 24px;border-radius:10px;text-decoration:none;font-weight:bold">Go to sign in</a>`;

const resetForm = (token, error) => resetPage(`
<h1 style="color:#1c1917">Choose a new password</h1>
${error ? `<p style="color:#b91c1c;background:#fee2e2;padding:10px;border-radius:8px">${escapeHtml(error)}</p>` : ""}
<form method="POST" action="/api/auth/reset-password" style="text-align:left">
<input type="hidden" name="token" value="${escapeHtml(token)}">
<label style="display:block;margin:12px 0 4px;color:#44403c">New password (at least 6 characters)</label>
<input type="password" name="password" required minlength="6" autocomplete="new-password" style="width:100%;box-sizing:border-box;padding:12px;border:1px solid #d6d3d1;border-radius:10px;font-size:16px">
<label style="display:block;margin:12px 0 4px;color:#44403c">Confirm new password</label>
<input type="password" name="confirm" required minlength="6" autocomplete="new-password" style="width:100%;box-sizing:border-box;padding:12px;border:1px solid #d6d3d1;border-radius:10px;font-size:16px">
<button type="submit" style="width:100%;margin-top:20px;background:#0d9488;color:white;padding:14px;border:0;border-radius:10px;font-size:16px;font-weight:bold;cursor:pointer">Save new password</button>
</form>`);

const findResetUser = async (token) => {
  if (!/^[a-f0-9]{64}$/.test(String(token || ""))) return null;
  const r = await pool.query(
    "SELECT id FROM users WHERE password_reset_hash = $1 AND password_reset_expires > NOW()",
    [sha256(token)]
  );
  return r.rows[0] || null;
};

app.post("/api/auth/forgot-password", async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  // Same answer whether or not the account exists, so nobody can probe which emails are registered
  const reply = { success: true, message: "If an account exists for that email, we've sent a password reset link. Check your inbox and spam folder." };
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: "Please enter a valid email address" });
  try {
    const r = await pool.query("SELECT id, email, first_name, password_reset_sent_at FROM users WHERE LOWER(email) = $1", [email]);
    const user = r.rows[0];
    if (!user) return res.json(reply);
    if (user.password_reset_sent_at && Date.now() - new Date(user.password_reset_sent_at).getTime() < 60000) return res.json(reply);
    const token = crypto.randomBytes(32).toString("hex");
    await pool.query(
      "UPDATE users SET password_reset_hash = $1, password_reset_expires = NOW() + INTERVAL '1 hour', password_reset_sent_at = NOW() WHERE id = $2",
      [sha256(token), user.id]
    );
    const link = `${API_PUBLIC_URL}/api/auth/reset-password?token=${token}`;
    const name = escapeHtml(user.first_name || "there");
    sendEmail({
      from: `"Boufet" <${MAIL_FROM}>`,
      to: user.email,
      subject: "Reset your Boufet password",
      text: `Hi ${user.first_name || "there"},\n\nReset your Boufet password with this link (it works for 1 hour):\n${link}\n\nIf you didn't ask for this, ignore this email; your password stays the same.`,
      html: `
        <div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto">
          <div style="background:#0d9488;padding:24px;border-radius:12px 12px 0 0"><h1 style="color:white;margin:0;font-size:22px">Reset your password</h1></div>
          <div style="background:#f9fafb;padding:24px;border-radius:0 0 12px 12px;border:1px solid #e5e7eb">
            <p style="font-size:16px;color:#111827">Hi ${name},</p>
            <p style="font-size:15px;color:#374151">Someone asked to reset the password for your Boufet account.</p>
            <p style="text-align:center;margin:28px 0"><a href="${link}" style="background:#0d9488;color:white;padding:14px 28px;border-radius:10px;text-decoration:none;font-weight:bold">Choose a new password</a></p>
            <p style="font-size:13px;color:#6b7280">The link works for 1 hour. If you didn't ask for this, ignore this email; your password stays the same.</p>
          </div>
        </div>`,
    }).then(() => console.log("[EMAIL] password reset sent to user", user.id))
      .catch((err) => console.error("[EMAIL] password reset failed:", err.message));
    res.json(reply);
  } catch (err) {
    console.error("[FORGOT PASSWORD]", err.message);
    res.status(500).json({ error: "Something went wrong. Please try again." });
  }
});

// The link in the email opens this page
app.get("/api/auth/reset-password", async (req, res) => {
  try {
    const user = await findResetUser(req.query.token);
    if (!user) return res.status(400).send(resetPage(`<div style="font-size:48px">&#9888;&#65039;</div><h1 style="color:#1c1917">This link has expired</h1><p style="color:#57534e">Reset links work for 1 hour and only once. Go to sign in and tap "Forgot password?" again.</p>${goToBoufet}`));
    res.send(resetForm(String(req.query.token), null));
  } catch (err) {
    console.error("[RESET PAGE]", err.message);
    res.status(500).send(resetPage(`<h1>Something went wrong</h1>${goToBoufet}`));
  }
});

// The form on that page posts here (also accepts JSON: { token, newPassword })
app.post("/api/auth/reset-password", express.urlencoded({ extended: false }), async (req, res) => {
  const isForm = !req.is("application/json");
  const token = String(req.body.token || "");
  const password = String(req.body.password ?? req.body.newPassword ?? "");
  const confirm = req.body.confirm === undefined ? password : String(req.body.confirm);
  const fail = (code, msg) => isForm ? res.status(code).send(resetForm(token, msg)) : res.status(code).json({ error: msg });
  try {
    if (password.length < 6) return fail(400, "Password must be at least 6 characters");
    if (password !== confirm) return fail(400, "Passwords do not match");
    const user = await findResetUser(token);
    if (!user) {
      const msg = "This link has expired. Go to sign in and tap \"Forgot password?\" again.";
      return isForm ? res.status(400).send(resetPage(`<h1 style="color:#1c1917">This link has expired</h1><p style="color:#57534e">${msg}</p>${goToBoufet}`)) : res.status(400).json({ error: msg });
    }
    const hash = await bcrypt.hash(password, 10);
    await pool.query(
      "UPDATE users SET password_hash = $1, password_reset_hash = NULL, password_reset_expires = NULL WHERE id = $2",
      [hash, user.id]
    );
    console.log("[RESET PASSWORD] password changed for user", user.id);
    if (!isForm) return res.json({ success: true, message: "Password updated. You can sign in now." });
    res.send(resetPage(`<div style="font-size:48px">&#9989;</div><h1 style="color:#1c1917">Password updated</h1><p style="color:#57534e">Sign in with your new password.</p>${goToBoufet}`));
  } catch (err) {
    console.error("[RESET PASSWORD]", err.message);
    fail(500, "Something went wrong. Please try again.");
  }
});

// ==================== RESTAURANTS ====================
app.get("/api/restaurants", async (req, res) => {
  const { lat, lng, radius = 10 } = req.query;
  try {
    let query = "SELECT * FROM restaurants WHERE is_active = true AND is_open = true";
    let params = [];
    if (lat && lng) {
      query += " AND (6371 * acos(cos(radians($1)) * cos(radians(lat)) * cos(radians(lng) - radians($2)) + sin(radians($1)) * sin(radians(lat)))) < $3";
      params = [lat, lng, radius];
    }
    const result = await pool.query(query, params);
    res.json(result.rows);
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

// ==================== ORDERS ====================
// GET orders by status (for KDS, dashboards)
app.get("/api/orders", async (req, res) => {
  try {
    const { status, restaurant_id, limit = '50' } = req.query;
    let where = "WHERE 1=1";
    const params = [];
    let paramIdx = 1;
    
    if (status && status !== "all") {
      const statuses = status.split(',');
      where += " AND o.status = ANY($" + paramIdx + ")";
      params.push(statuses);
      paramIdx++;
    }
    
    if (restaurant_id) {
      where += " AND o.restaurant_id = $" + paramIdx;
      params.push(restaurant_id);
      paramIdx++;
    }
    
    if (req.query.driver_id) {
      where += " AND o.driver_id = $" + paramIdx;
      params.push(req.query.driver_id);
      paramIdx++;
    }
    
    const query = `
      SELECT o.*,
        COALESCE(u.first_name || ' ' || LEFT(u.last_name,1) || '.', 'Customer') as customer_name,
        r.name as restaurant_name,
        COALESCE(json_agg(json_build_object(
          'id', oi.id,
          'name', mi.name,
          'quantity', oi.quantity,
          'unit_price', oi.unit_price,
          'special_instructions', oi.special_instructions
        )) FILTER (WHERE oi.id IS NOT NULL), '[]') as items
      FROM orders o
      LEFT JOIN users u ON u.id = o.customer_id
      LEFT JOIN restaurants r ON r.id = o.restaurant_id
      LEFT JOIN order_items oi ON oi.order_id = o.id
      LEFT JOIN menu_items mi ON mi.id = oi.menu_item_id
      ${where}
      GROUP BY o.id, u.first_name, u.last_name, r.name
      ORDER BY o.created_at DESC LIMIT $` + paramIdx + `
    `;
    params.push(parseInt(limit));
    
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error("GET /api/orders error:", err);
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/orders", auth, async (req, res) => {
  const { restaurant_id, items, tip = 0, customer_address, customer_lat, customer_lng, special_instructions } = req.body;
  const allergies = req.body.allergies ? String(req.body.allergies).trim().slice(0, 300) || null : null;
  if (runtime.appEnv === "production") {
    try {
      assertExternalSideEffectAllowed(runtime, { user: req.user });
    } catch (error) {
      return res.status(error.status || 403).json({ error: error.message, code: error.code });
    }
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    
    // Prices come from the server, per province (see PRICING). Anything the browser sends for
    // fees, tax or total is ignored.
    let calcSubtotal = 0;
    const orderItems = [];
    for (const item of items) {
      const menuResult = await client.query("SELECT price FROM menu_items WHERE id = $1", [item.menu_item_id]);
      if (menuResult.rows.length === 0) throw new Error("Menu item not found");
      const price = Number(menuResult.rows[0].price);
      const qty = Math.max(1, parseInt(item.quantity, 10) || 1);
      calcSubtotal += price * qty;
      orderItems.push({ ...item, quantity: qty, unit_price: price });
    }

    const restResult = await client.query("SELECT commission_rate, province, country FROM restaurants WHERE id = $1", [restaurant_id]);
    if (!restResult.rows.length) throw new Error("Restaurant not found");
    const province = restResult.rows[0].province;
    const country = restResult.rows[0].country;
    const payRule = await getApprovedPayRule(pool, { country, region: province, at: new Date() });
    const region = await getRegion(province);
    const regionErr = regionProblem(region, province);
    if (regionErr) { const e = new Error(regionErr); e.status = 422; throw e; }
    const tipIn = parseFloat(req.body.tip) || 0;
    const quote = priceQuote({ settings: region.settings, subtotal: calcSubtotal, deliveryTime: req.body.delivery_type, tip: tipIn, promoCode: req.body.promo_code });
    if (quote.promo_error) { const e = new Error(quote.promo_error); e.status = 422; throw e; }

    const subtotal = quote.subtotal;
    const tax = quote.tax;
    const delivery_fee = quote.delivery_fee;
    const service_fee = round2(quote.service_fee + quote.timing_fee + quote.small_order_fee);
    const tip = quote.tip;
    const total = quote.total;

    const commission = Number(restResult.rows[0].commission_rate ?? region.settings.commission_pct_default ?? 20);
    const commission_amount = round2(subtotal * (commission / 100));

    // Driver: their share of the delivery fee + 100% of the tip (BC law; not configurable).
    const driver_delivery = quote.driver_base_pay;
    const driver_tip = tip;
    const driver_total = round2(driver_delivery + driver_tip);
    // What Boufet keeps: customer total − restaurant payout (food − commission) − driver pay − tax owed to CRA.
    const boufet_net = round2(total - (subtotal - commission_amount) - driver_total - tax);

    const orderId = uuidv4();
    await client.query(
      `INSERT INTO orders (id, customer_id, restaurant_id, subtotal, tax, delivery_fee, service_fee, tip, total, driver_base_pay, driver_total, commission_amount, biteful_net, status, customer_address, customer_lat, customer_lng, special_instructions, province, fee_breakdown, country, currency, distance_unit, pay_rule_version_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)`,
      [orderId, req.user.id, restaurant_id, subtotal, tax, delivery_fee, service_fee, tip, total,
       driver_delivery, driver_total, commission_amount, boufet_net, "pending_payment", customer_address, customer_lat || 0, customer_lng || 0, special_instructions, region.province, JSON.stringify({ lines: quote.lines, delivery_type: req.body.delivery_type || "asap", commission_pct: commission }), country.toUpperCase(), payRule.currency, payRule.distanceUnit, payRule.id]
    );
    
    for (const item of orderItems) {
      await client.query(
        "INSERT INTO order_items (id, order_id, menu_item_id, quantity, unit_price, special_instructions) VALUES ($1, $2, $3, $4, $5, $6)",
        [uuidv4(), orderId, item.menu_item_id, item.quantity, item.unit_price, item.special_instructions || null]
      );
    }
    
    if (allergies) await client.query("UPDATE orders SET allergies = $2 WHERE id = $1", [orderId, allergies]);
    await client.query("COMMIT");

    // Emit to KDS immediately — don't wait for payment confirmation
    // Emit globally for dashboards
    // Fetch items for socket emit
    const itemsResult = await client.query(
      "SELECT mi.name, oi.quantity, oi.unit_price, oi.special_instructions FROM order_items oi JOIN menu_items mi ON mi.id = oi.menu_item_id WHERE oi.order_id = $1",
      [orderId]
    );
    
    const orderPayload = {
      id: orderId,
      order_id: orderId,
      type: "new_order",
      restaurant_id: restaurant_id,
      customer_name: req.body.customer_name || req.user?.first_name || "Customer",
      subtotal: subtotal,
      total: total,
      tip: tip,
      customer_address: customer_address,
      delivery_type: req.body.delivery_type || "asap",
      is_express: (req.body.delivery_type === "asap"),
      items: itemsResult.rows,
      allergies,
      allergy_flags: allergyFlags(allergies, special_instructions, ...itemsResult.rows.map((i) => i.special_instructions)),
    };
    // Only this restaurant's kitchen and the ops dashboard get the order (it has the customer's address).
    io.to(`restaurant:${restaurant_id}`).emit("new_order", orderPayload);
    io.to("cgo").emit("new_order", orderPayload);

    // Also emit to admin dashboards
    io.emit("order_update", {
      order_id: orderId,
      status: "incoming",
      total: total,
      restaurant_id: restaurant_id,
    });

    res.json({ order_id: orderId, total, status: "pending_payment", province: region.province, lines: quote.lines });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(err.status || 500).json({ error: err.message, code: err.code });
  } finally {
    client.release();
  }
});

// Stripe payment intent
app.post("/api/orders/:id/pay", auth, async (req, res) => {
  try {
    assertExternalSideEffectAllowed(runtime, { user: req.user });
    const orderResult = await pool.query("SELECT * FROM orders WHERE id = $1", [req.params.id]);
    if (orderResult.rows.length === 0) return res.status(404).json({ error: "Order not found" });
    const order = orderResult.rows[0];
    
    const currency = String(order.currency || "").toLowerCase();
    if (!["cad", "usd"].includes(currency)) {
      return res.status(422).json({ error: "The order has no explicit supported settlement currency.", code: "CURRENCY_REQUIRED" });
    }
    const paymentIntent = await stripe.paymentIntents.create({
      amount: Math.round(order.total * 100),
      currency,
      metadata: { order_id: order.id },
    });
    
    await pool.query("INSERT INTO payments (id, order_id, stripe_payment_intent_id, amount, status) VALUES ($1, $2, $3, $4, $5)",
      [uuidv4(), order.id, paymentIntent.id, order.total, "pending"]);
    
    res.json({ client_secret: paymentIntent.client_secret });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message, code: err.code });
  }
});

// Confirm payment & notify restaurant
app.post("/api/orders/:id/confirm-payment", auth, async (req, res) => {
  try {
    await pool.query("UPDATE orders SET status = 'incoming' WHERE id = $1", [req.params.id]);
    
    // Fetch full order for KDS
    const orderResult = await pool.query(
      "SELECT o.*, r.name as restaurant_name FROM orders o JOIN restaurants r ON o.restaurant_id = r.id WHERE o.id = $1",
      [req.params.id]
    );
    const order = orderResult.rows[0];
    
    // Fetch order items
    const itemsResult = await pool.query(
      "SELECT mi.name, oi.quantity FROM order_items oi JOIN menu_items mi ON mi.id = oi.menu_item_id WHERE oi.order_id = $1",
      [req.params.id]
    );
    
    // Emit to restaurant room
    io.to(`restaurant:${order.restaurant_id}`).emit("new_order", {
      id: order.id,
      orderNumber: order.order_number || `ORD-${order.id}`,
      customerName: order.customer_name || "Customer",
      customerPhone: order.customer_phone,
      status: "incoming",
      items: itemsResult.rows,
      total: parseFloat(order.total),
      tip: parseFloat(order.tip || 0),
      createdAt: order.created_at,
      address: order.customer_address,
      orderType: order.order_type || "delivery",
      isExpress: false,
    });
    
    res.json({ status: "paid" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Restaurant accepts order
app.post("/api/orders/:id/accept", auth, async (req, res) => {
  try {
    await pool.query("UPDATE orders SET status = 'confirmed', accepted_at = NOW() WHERE id = $1", [req.params.id]);
    io.emit("order_update", { status: "confirmed" });
    res.json({ status: "confirmed" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Restaurant marks ready
app.post("/api/orders/:id/ready", auth, async (req, res) => {
  try {
    await pool.query("UPDATE orders SET status = 'ready_for_pickup' WHERE id = $1", [req.params.id]);
    // Trigger driver matching
    matchDriver(req.params.id);
    res.json({ status: "ready_for_pickup" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== DRIVER MATCHING ====================
async function matchDriver(orderId) {
  try {
    const orderResult = await pool.query("SELECT * FROM orders WHERE id = $1", [orderId]);
    const order = orderResult.rows[0];
    if (!order) return;
    await requireOrderPayRule(pool, order, new Date());
    if (!runtime.externalSideEffects) {
      console.log(`[DRIVER MATCH SUPPRESSED] ${runtime.appEnv} order ${orderId}`);
      return;
    }
    assertExternalSideEffectAllowed(runtime, { user: { id: order.customer_id } });

    const restResult = await pool.query("SELECT lat, lng FROM restaurants WHERE id = $1", [order.restaurant_id]);
    const restaurant = restResult.rows[0];
    
    // Find nearest online driver not on delivery
    const driverResult = await pool.query(
      "SELECT u.id as driver_id, d.lat, d.lng FROM users u JOIN driver_locations d ON u.id = d.driver_id WHERE u.role = 'driver' AND u.is_online = true AND u.on_delivery = false ORDER BY point(d.lng, d.lat) <-> point($2, $1) LIMIT 1",
      [restaurant.lat, restaurant.lng]
    );
    
    if (driverResult.rows.length > 0) {
      const driver = driverResult.rows[0];
      await pool.query("UPDATE orders SET driver_id = $1, status = 'driver_assigned' WHERE id = $2", [driver.driver_id, orderId]);
      await pool.query("UPDATE driver_locations SET is_on_delivery = true WHERE driver_id = $1", [driver.driver_id]);
      // Emit new_job to all online drivers
    const orderDetails = await pool.query(
      `SELECT o.*, r.name as restaurant_name, r.address as restaurant_address 
       FROM orders o JOIN restaurants r ON r.id = o.restaurant_id 
       WHERE o.id = $1`, [orderId]
    );
    const order = orderDetails.rows[0];
    const jobOrder = order ? await loadJobOrder(orderId) : null;
    if (jobOrder) await offerJob(orderId, jobPayloadFor(jobOrder));
      io.emit("order_update", { order_id: orderId, status: "driver_assigned", driver_id: driver.driver_id });
    }
  } catch (err) {
    console.error("Match driver error:", err);
  }
}

// Driver accepts job
// The driver comes from the login token, not the request body, and only one driver can win an order.
app.post("/api/orders/:id/driver-accept", driverOnly, async (req, res) => {
  try {
    // Kimi's pay-rule and side-effect checks, then the atomic one-driver-only update.
    const orderResult = await pool.query("SELECT * FROM orders WHERE id = $1", [req.params.id]);
    const order = orderResult.rows[0];
    if (!order) return res.status(404).json({ error: "Order not found" });
    await requireOrderPayRule(pool, order, new Date());
    const driverId = req.user.id;
    if (runtime.appEnv === "production") assertExternalSideEffectAllowed(runtime, { user: { id: driverId } });
    // Small active pool: waitlisted drivers can't take jobs; during the first-pick window only founding drivers can.
    const st = await driverStatus(driverId);
    if (!st.active && req.user.role !== "admin") return res.status(403).json({ error: "You're on the Boufet waitlist. We'll let you know as soon as you're activated.", code: "DRIVER_WAITLISTED" });
    if (!st.founding_number && order.priority_until && new Date(order.priority_until) > new Date())
      return res.status(409).json({ error: "Founding drivers get first pick on this job for a few more seconds.", retry_after: Math.ceil((new Date(order.priority_until) - new Date()) / 1000) });
    const foundingBonus = st.founding_number ? Number(st.bonus || 0) : 0;
    const driverName = req.body.driver_name || req.user.first_name || "Boufet Driver";
    const result = await pool.query(
      "UPDATE orders SET status = 'driver_assigned', driver_id = $2, driver_name = $3, driver_accepted_at = NOW(), driver_incentive_bonus = $4, driver_bonus = $4 WHERE id = $1 AND status NOT IN ('driver_assigned','driver_at_restaurant','picked_up','out_for_delivery','arrived','delivered','cancelled') RETURNING id",
      [req.params.id, driverId, driverName, foundingBonus]
    );
    if (result.rowCount === 0) {
      return res.status(409).json({ error: "Already taken" });
    }
    io.emit("job_taken", req.params.id);
    io.emit("order_update", { order_id: req.params.id, status: "driver_assigned", driver_name: driverName, driver_id: driverId, message: "Driver is on the way" });
    activeOrders.delete(req.params.id);
    res.json({ status: "driver_assigned" });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message, code: err.code });
  }
});

// Driver location update
app.post("/api/drivers/location", async (req, res) => {
  const { lat, lng, is_online } = req.body;
  const driver_id = req.body.driver_id || "anonymous";
  try {
    // Save driver location (ignore DB errors — UUID format issues, missing table, etc.)
    try {
      await pool.query(
        "INSERT INTO driver_locations (driver_id, lat, lng, is_online) VALUES ($1, $2, $3, $4) ON CONFLICT (driver_id) DO UPDATE SET lat=$2, lng=$3, is_online=$4",
        [driver_id, lat, lng, is_online]
      );
    } catch (dbErr) {
      console.log("Driver location DB skipped:", dbErr.message);
    }
    
    // Check if driver has active order (ignore errors)
    try {
      const orderResult = await pool.query("SELECT id FROM orders WHERE driver_id = $1 AND status IN ('driver_assigned','driver_at_restaurant','picked_up','out_for_delivery','arrived')", [driver_id]);
      if (orderResult.rows.length > 0) {
        const orderId = orderResult.rows[0].id;
        await pool.query("UPDATE orders SET driver_lat = $1, driver_lng = $2 WHERE id = $3", [lat, lng, orderId]);
        io.to("order:" + orderId).emit("driver_location", { order_id: orderId, lat, lng });
      }
    } catch (orderErr) {}
    
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Driver status updates
app.post("/api/orders/:id/status", driverOrKds, async (req, res) => {
  const { status } = req.body;
  const validStatuses = ['preparing','ready','driver_assigned','picked_up','out_for_delivery','arrived','delivered','cancelled'];
  if (!validStatuses.includes(status)) {
    return res.status(400).json({ error: `Invalid status: "${status}". Must be one of: ${validStatuses.join(', ')}` });
  }
  
  if (req.kds) {
    if (!['preparing', 'ready', 'picked_up', 'cancelled'].includes(status)) return res.status(403).json({ error: "Kitchen screens can't set that status" });
    if (!(await kdsMayActOn(req, res, req.params.id))) return;
  }
  try {
    let settlement = null;
    if (status === 'cancelled') await recordCancellation(req.params.id, req.user, req.body.reason);
    if (status === 'delivered' || status === 'cancelled') {
      const o = (await pool.query("SELECT driver_id FROM orders WHERE id = $1", [req.params.id])).rows[0];
      settlement = await settleDriverOrder(pool, {
        orderId: req.params.id,
        status,
        engagedDistance: req.body.engaged_distance,
        distanceUnit: req.body.distance_unit,
        transportMode: req.body.transport_mode,
        perTripPolicyTopUp: runtime.perTripPolicyTopUp,
        cancellationShare: o?.driver_id ? await driverCancelShare(o.driver_id) : 0.25,
      });
      if (status === 'delivered' && o?.driver_id) await evaluateDriverTier(o.driver_id).catch(() => {});
    } else {
      let query = "UPDATE orders SET status = $1 WHERE id = $2";
      if (status === 'picked_up' || status === 'out_for_delivery') query = "UPDATE orders SET status = $1, picked_up_at = COALESCE(picked_up_at, NOW()) WHERE id = $2";
      else if (status === 'preparing') query = "UPDATE orders SET status = $1, accepted_at = NOW() WHERE id = $2";
      await pool.query(query, [status, req.params.id]);
    }
    
    if (status === 'delivered') {
      await pool.query("UPDATE driver_locations SET is_on_delivery = false WHERE driver_id = (SELECT driver_id FROM orders WHERE id = $1)", [req.params.id]);
    }
    
    io.emit("order_update", { order_id: req.params.id, status });

    // When restaurant marks ready — broadcast job to all online drivers
    if (status === 'ready') {
      const orderResult = await pool.query(
        `SELECT o.*, r.name as restaurant_name, r.address as restaurant_address 
         FROM orders o JOIN restaurants r ON r.id = o.restaurant_id 
         WHERE o.id = $1`, [req.params.id]
      );
      const order = orderResult.rows[0];
      if (order) {
        await requireOrderPayRule(pool, order, new Date());
        if (runtime.externalSideEffects) {
          assertExternalSideEffectAllowed(runtime, { user: { id: order.customer_id } });
          const jobPayload = jobPayloadFor((await loadJobOrder(req.params.id)) || order);
          await offerJob(req.params.id, jobPayload); // active drivers only; founding first
        } else {
          console.log(`[DRIVER OFFER SUPPRESSED] ${runtime.appEnv} order ${req.params.id}`);
        }
      }
    }

    io.emit("order_update", { order_id: req.params.id, status: req.body.status });
    res.json({ status, settlement });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message, code: err.code });
  }
});

// ==================== TRACKING ====================
app.get("/api/orders/:id/track", async (req, res) => {
  try {
    // Simple query without driver_locations join (table may not exist)
    // Validate order ID is a valid UUID
    const isValidUUID = (str) => /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(str);
    if (!isValidUUID(req.params.id)) {
      return res.status(400).json({ error: 'Invalid order ID', id: req.params.id });
    }
    const result = await pool.query(
      "SELECT * FROM orders WHERE id = $1",
      [req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: "Order not found" });
    
    // Add driver info separately if needed
    const order = result.rows[0];
    // Restaurant name, address and map position for the customer's tracking map
    try {
      const r = await pool.query("SELECT name, address, lat, lng FROM restaurants WHERE id = $1", [order.restaurant_id]);
      if (r.rows.length > 0) {
        order.restaurant_name = r.rows[0].name;
        order.restaurant_address = r.rows[0].address;
        order.restaurant_lat = r.rows[0].lat;
        order.restaurant_lng = r.rows[0].lng;
      }
    } catch (e) {
      // Ignore restaurant lookup errors
    }
    if (order.driver_id) {
      try {
        const driverResult = await pool.query(
          "SELECT first_name FROM users WHERE id = $1",
          [order.driver_id]
        );
        if (driverResult.rows.length > 0) {
          order.driver_first_name = driverResult.rows[0].first_name;
        }
      } catch (e) {
        // Ignore driver lookup errors
      }
    }
    
    res.json(order);
  } catch (err) {
    console.error("Track error:", err);
    res.status(500).json({ error: err.message });
  }
});

// ==================== DRIVER DASHBOARD ====================
app.get("/api/drivers/earnings", auth, async (req, res) => {
  // Final settled pay includes base, incentives, distance, separate top-ups, and 100% of tips.
  // Cancelled assignments count when a driver had already accepted and earned engaged-time pay.
  try {
    const mid = "(date_trunc('day', NOW() AT TIME ZONE 'America/Vancouver') AT TIME ZONE 'America/Vancouver')";
    const eventTime = "COALESCE(delivered_at, cancelled_at, created_at)";
    const sum = (where) => pool.query(
      `SELECT COALESCE(SUM(COALESCE(driver_total,0)),0)::float AS earnings,
              COALESCE(SUM(COALESCE(driver_base_pay,0) + COALESCE(driver_peak_bonus,0) + COALESCE(driver_incentive_bonus,0)),0)::float AS base,
              COALESCE(SUM(COALESCE(tip,0)),0)::float AS tips,
              COALESCE(SUM(COALESCE(driver_distance_pay,0)),0)::float AS distance,
              COALESCE(SUM(COALESCE(driver_legal_top_up,0)),0)::float AS legal_top_up,
              COALESCE(SUM(COALESCE(driver_policy_top_up,0)),0)::float AS policy_top_up,
              COUNT(*)::int AS trips
       FROM orders WHERE driver_id = $1 AND status IN ('delivered','cancelled') AND ${where}`, [req.user.id]);
    const [today, week, lifetime, daily] = await Promise.all([
      sum(`${eventTime} >= ${mid}`),
      sum(`${eventTime} >= ${mid} - INTERVAL '6 days'`),
      sum("TRUE"),
      pool.query(
        `SELECT to_char(${eventTime}::timestamptz AT TIME ZONE 'America/Vancouver', 'YYYY-MM-DD') AS day,
                COALESCE(SUM(COALESCE(driver_total,0)),0)::float AS earnings,
                COUNT(*)::int AS trips
         FROM orders WHERE driver_id = $1 AND status IN ('delivered','cancelled')
           AND ${eventTime} >= ${mid} - INTERVAL '6 days'
         GROUP BY 1 ORDER BY 1`, [req.user.id]),
    ]);
    res.json({ today: today.rows[0], week: week.rows[0], lifetime: lifetime.rows[0], daily: daily.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/drivers/earnings/detail — per-order breakdown
app.get("/api/drivers/earnings/detail", auth, async (req, res) => {
  try {
    const period = req.query.period || 'today'; // today, week, month
    let dateFilter;
    switch (period) {
      case 'week': dateFilter = "COALESCE(delivered_at, cancelled_at) >= " + VAN_MIDNIGHT + " - INTERVAL '6 days'"; break;
      case 'month': dateFilter = "COALESCE(delivered_at, cancelled_at) >= " + VAN_MIDNIGHT + " - INTERVAL '29 days'"; break;
      default: dateFilter = "COALESCE(delivered_at, cancelled_at) >= " + VAN_MIDNIGHT;
    }
    
    const result = await pool.query(
      `SELECT id, restaurant_id, delivery_fee, tip, driver_total, driver_base_pay,
              driver_peak_bonus, driver_incentive_bonus, driver_distance_pay,
              driver_legal_top_up, driver_policy_top_up, delivered_at, cancelled_at,
              commission_amount, status, currency, distance_unit
       FROM orders
       WHERE driver_id = $1 AND ${dateFilter} AND status IN ('delivered','cancelled')
       ORDER BY COALESCE(delivered_at, cancelled_at) DESC`,
      [req.user.id]
    );
    
    // Get restaurant names
    const enriched = await Promise.all(result.rows.map(async (order) => {
      const restResult = await pool.query("SELECT name FROM restaurants WHERE id = $1", [order.restaurant_id]);
      return {
        orderId: order.id,
        restaurant: restResult.rows[0]?.name || 'Unknown',
        deliveryFee: order.delivery_fee,
        deliveryEarned: Number(order.driver_base_pay || 0),
        peakBonus: Number(order.driver_peak_bonus || 0),
        incentiveBonus: Number(order.driver_incentive_bonus || 0),
        distanceEarned: Number(order.driver_distance_pay || 0),
        legalTopUp: Number(order.driver_legal_top_up || 0),
        policyTopUp: Number(order.driver_policy_top_up || 0),
        tip: order.tip,
        tipEarned: Number(order.tip || 0),
        totalEarned: Number(order.driver_total || 0),
        commissionTaken: order.commission_amount,
        currency: order.currency,
        distanceUnit: order.distance_unit,
        status: order.status,
        deliveredAt: order.delivered_at,
        cancelledAt: order.cancelled_at
      };
    }));
    
    res.json({ orders: enriched, period });
  } catch (err) {
    console.error('[EARNINGS DETAIL]', err);
    res.status(500).json({ error: err.message });
  }
});


// ==================== PRICING (per province) ====================
// Every customer charge is calculated HERE, per province, from the pricing_regions table.
// The checkout page only displays what this returns; the order route recalculates it, so a
// customer's browser can never set its own fees, tax or total.
// Change a number: Railway → Postgres → Data → pricing_regions → edit that province's settings.
// A province only takes orders when enabled = true AND its taxes and driver minimums are filled in.
// Driver tips are NOT a setting: 100% of every tip goes to the driver (BC law, and our promise).
const PROVINCES = {
  AB: "Alberta", BC: "British Columbia", MB: "Manitoba", NB: "New Brunswick",
  NL: "Newfoundland and Labrador", NS: "Nova Scotia", NT: "Northwest Territories", NU: "Nunavut",
  ON: "Ontario", PE: "Prince Edward Island", QC: "Quebec", SK: "Saskatchewan", YT: "Yukon",
};
const BC_PRICING = {
  timezone: "America/Vancouver",
  currency: "CAD",
  // BC: restaurant meals are PST-exempt; GST 5% applies to the food and to our fees (not to tips).
  taxes: [{ code: "GST", label: "GST (5%)", rate: 0.05, applies_to: ["food", "fees"] }],
  service_fee: { pct: 0.12, min: 0, max: null },
  delivery_fee: 8.29,
  rush_fees: [
    { label: "Peak rush pricing", start: "16:45", end: "18:55", amount: 6.14 },
    { label: "Rush hour pricing", start: "07:00", end: "09:30", amount: 5.69 },
    { label: "Rush hour pricing", start: "11:30", end: "13:30", amount: 5.69 },
  ],
  standard_fee_pct: 0.02,
  small_order: { threshold: 15, fee: 2.0 },
  commission_pct_default: 20,
  // Quote-time base offer only. Legal minimums and distance rules come from pay_rule_versions.
  driver: { delivery_fee_share: 0.5 },
  promos: {},
  sources: [
    "PST exemption for meals: gov.bc.ca PST exemptions",
    "App-based worker minimums (120% of min wage engaged time, $0.35/km delivery, 100% tips): gov.bc.ca, in force Sept 3 2024",
  ],
};
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const ensurePricingTables = async () => {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS pricing_regions (
      province TEXT PRIMARY KEY, name TEXT NOT NULL, enabled BOOLEAN NOT NULL DEFAULT FALSE,
      settings JSONB NOT NULL DEFAULT '{}'::jsonb, notes TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    await pool.query(
      `INSERT INTO pricing_regions (province, name, enabled, settings, notes) VALUES ('BC', $1, TRUE, $2, $3)
       ON CONFLICT (province) DO NOTHING`,
      [PROVINCES.BC, JSON.stringify(BC_PRICING), "Launch province. Verified Dec 2026."]);
    for (const [code, name] of Object.entries(PROVINCES)) {
      if (code === "BC") continue;
      await pool.query(
        `INSERT INTO pricing_regions (province, name, enabled, settings, notes) VALUES ($1, $2, FALSE, '{}'::jsonb, $3)
         ON CONFLICT (province) DO NOTHING`,
        [code, name, "Not launched. Fill in taxes (GST/HST/PST rules for restaurant food and for fees) and the province's gig-worker pay minimums, get them checked, then set enabled = true."]);
    }
    await pool.query("ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS province TEXT DEFAULT 'BC'");
    await pool.query("UPDATE restaurants SET province = 'BC' WHERE province IS NULL");
    await pool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS province TEXT");
    await pool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS fee_breakdown JSONB");
    console.log("[PRICING] regions ready");
  } catch (err) { console.error("[PRICING] setup failed:", err.message); throw err; }
};

let pricingCache = { at: 0, rows: new Map() };
const getRegion = async (province) => {
  if (Date.now() - pricingCache.at > 60000) {
    const r = await pool.query("SELECT province, name, enabled, settings FROM pricing_regions");
    pricingCache = { at: Date.now(), rows: new Map(r.rows.map((x) => [x.province, x])) };
  }
  if (!province) return null;
  return pricingCache.rows.get(String(province).toUpperCase()) || null;
};
const regionProblem = (region, province) => {
  if (!region) return `Boufet isn't set up for ${province || "this area"} yet.`;
  const s = region.settings || {};
  if (!region.enabled) return `Boufet isn't delivering in ${region.name} yet.`;
  if (!Array.isArray(s.taxes) || !s.taxes.length || s.delivery_fee == null || !s.driver) return `Pricing for ${region.name} isn't finished yet.`;
  return null;
};
const minutesIn = (tz, date = new Date()) => {
  const [h, m] = new Intl.DateTimeFormat("en-CA", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .format(date).split(":").map(Number);
  return h * 60 + m;
};
const toMin = (hhmm) => { const [h, m] = String(hhmm).split(":").map(Number); return h * 60 + m; };

// quote({ settings, subtotal, deliveryTime: 'asap'|'standard'|'schedule', tip, promoCode, category, now })
const priceQuote = ({ settings: s, subtotal, deliveryTime = "asap", tip = 0, promoCode = "", category = "food", now = new Date() }) => {
  const sub = round2(Math.max(0, Number(subtotal) || 0));
  const lines = [];
  const add = (key, label, amount, kind) => { const a = round2(amount); if (a !== 0) lines.push({ key, label, amount: a, kind }); return a; };

  const sf = s.service_fee || {};
  let service = sub * (Number(sf.pct) || 0);
  if (sf.min != null) service = Math.max(service, Number(sf.min));
  if (sf.max != null) service = Math.min(service, Number(sf.max));
  const serviceFee = add("service_fee", "Service fee", service, "fee");

  const deliveryFee = add("delivery_fee", "Delivery fee", Number(s.delivery_fee) || 0, "fee");

  const mins = minutesIn(s.timezone || "America/Vancouver", now);
  const rush = (s.rush_fees || []).find((r) => mins >= toMin(r.start) && mins <= toMin(r.end));
  const options = {
    asap: { fee: round2(rush ? rush.amount : 0), label: rush ? rush.label : null },
    standard: { fee: round2(sub * (Number(s.standard_fee_pct) || 0)), label: "Shared delivery" },
    schedule: { fee: 0, label: null },
  };
  const timing = options[deliveryTime] || options.asap;
  const timingFee = add("timing_fee", deliveryTime === "standard" ? "Standard delivery" : deliveryTime === "schedule" ? "Scheduled delivery" : `ASAP${timing.label ? ` (${timing.label})` : ""}`, timing.fee, "fee");

  const so = s.small_order || {};
  const smallFee = sub > 0 && sub < Number(so.threshold || 0) ? add("small_order_fee", `Small order fee (under $${Number(so.threshold).toFixed(2)})`, Number(so.fee) || 0, "fee") : 0;

  let discount = 0, promoError = null, promoApplied = null;
  const code = String(promoCode || "").trim().toUpperCase();
  if (code) {
    const p = (s.promos || {})[code];
    if (!p || p.active === false) promoError = "That promo code isn't valid.";
    else if (p.min_subtotal && sub < Number(p.min_subtotal)) promoError = `This code needs a $${Number(p.min_subtotal).toFixed(2)} minimum.`;
    else {
      discount = p.pct ? sub * Number(p.pct) : Number(p.amount || 0);
      if (p.max != null) discount = Math.min(discount, Number(p.max));
      discount = Math.min(discount, sub);
      promoApplied = code;
      add("discount", `Promo ${code}`, -discount, "discount");
    }
  }

  const fees = serviceFee + deliveryFee + timingFee + smallFee;
  const taxableFood = Math.max(0, sub - discount);
  let taxTotal = 0;
  for (const t of s.taxes || []) {
    const applies = t.applies_to || [];
    const base = (applies.includes(category) ? taxableFood : 0) + (applies.includes("fees") ? fees : 0);
    taxTotal += add(`tax_${t.code}`, t.label || t.code, base * Number(t.rate || 0), "tax");
  }

  const tipAmt = round2(Math.min(Math.max(0, Number(tip) || 0), 1000));
  if (tipAmt) add("tip", "Driver tip (100% to your driver)", tipAmt, "tip");

  const total = round2(sub - discount + fees + taxTotal + tipAmt);
  const driverBase = round2(deliveryFee * (Number(s.driver?.delivery_fee_share) || 0));
  return {
    currency: s.currency || "CAD", subtotal: sub, lines, options,
    service_fee: serviceFee, delivery_fee: deliveryFee, timing_fee: timingFee, small_order_fee: smallFee,
    discount: round2(discount), tax: round2(taxTotal), tip: tipAmt, total,
    promo_applied: promoApplied, promo_error: promoError,
    driver_base_pay: driverBase, driver_total: round2(driverBase + tipAmt),
  };
};

// GET /api/pricing/quote?restaurant_id=&subtotal=&delivery_time=&tip=&promo=
app.get("/api/pricing/quote", async (req, res) => {
  try {
    const { restaurant_id, subtotal, delivery_time, tip, promo } = req.query;
    let province = null, category = "food";
    if (restaurant_id) {
      const r = await pool.query("SELECT province FROM restaurants WHERE id = $1", [restaurant_id]).catch(() => ({ rows: [] }));
      if (r.rows[0]?.province) province = r.rows[0].province;
    }
    const region = await getRegion(province);
    const problem = regionProblem(region, province);
    if (problem) return res.status(422).json({ error: problem, province });
    const q = priceQuote({ settings: region.settings, subtotal, deliveryTime: delivery_time, tip, promoCode: promo, category });
    res.json({ province: region.province, region: region.name, ...q });
  } catch (err) {
    console.error("[PRICING] quote failed:", err.message);
    res.status(500).json({ error: "Couldn't calculate prices right now." });
  }
});

// ==================== DRIVER JOB OFFER ====================
// One shape for every new_job event. Pay comes from the order row, never a placeholder.
//   driver_pay = base pay (delivery share), tip = 100% of customer tip, total_pay = both.
const jobPayloadFor = (order) => {
  const base = Number(order.driver_base_pay ?? 0);
  const tip = Number(order.tip ?? 0);
  return {
    id: order.id,
    order_id: order.id,
    restaurant_name: order.restaurant_name || null,
    restaurant_address: order.restaurant_address || null,
    customer_name: order.customer_name || null,
    customer_address: order.customer_address || null,
    total: Number(order.total ?? 0),
    driver_pay: Math.round(base * 100) / 100,
    tip: Math.round(tip * 100) / 100,
    total_pay: Math.round((base + tip) * 100) / 100,
    distance: null,
    status: "available",
  };
};
const loadJobOrder = async (orderId) => {
  const r = await pool.query(
    `SELECT o.*, r.name AS restaurant_name, r.address AS restaurant_address,
            COALESCE(u.first_name || ' ' || LEFT(u.last_name,1) || '.', 'Customer') AS customer_name
     FROM orders o
     LEFT JOIN restaurants r ON r.id = o.restaurant_id
     LEFT JOIN users u ON u.id = o.customer_id
     WHERE o.id = $1`, [orderId]);
  return r.rows[0] || null;
};

// ==================== LIVE STATS ====================
// Real numbers only. "Today" is the Vancouver calendar day. If a part can't be read it comes back
// as null (the dashboards show "—"); this route never invents numbers.
const DONE_STATUSES = ["delivered", "cancelled", "canceled", "rejected", "refunded"];
const VAN_MIDNIGHT = "(date_trunc('day', NOW() AT TIME ZONE 'America/Vancouver') AT TIME ZONE 'America/Vancouver')";
const safeQuery = async (sql, params = []) => {
  try { return (await pool.query(sql, params)).rows; }
  catch (err) { console.error("[STATS]", err.message); return null; }
};
app.get("/api/stats", async (req, res) => {
  const [today, allTime, active, driversOnline, restaurants, hourly] = await Promise.all([
    safeQuery(`SELECT COUNT(*)::int AS orders,
                      COUNT(*) FILTER (WHERE status = 'delivered')::int AS delivered,
                      COALESCE(SUM(total) FILTER (WHERE status = 'delivered'), 0)::float AS revenue
               FROM orders WHERE created_at >= ${VAN_MIDNIGHT}`),
    safeQuery(`SELECT COUNT(*)::int AS orders,
                      COUNT(*) FILTER (WHERE status = 'delivered')::int AS delivered,
                      COALESCE(SUM(total) FILTER (WHERE status = 'delivered'), 0)::float AS revenue
               FROM orders`),
    safeQuery(`SELECT COUNT(*)::int AS n FROM orders
               WHERE created_at > NOW() - INTERVAL '24 hours' AND status <> ALL($1)`, [DONE_STATUSES]),
    safeQuery(`SELECT COUNT(*)::int AS n FROM driver_locations WHERE is_online = true`),
    safeQuery(`SELECT name FROM restaurants WHERE is_active = true ORDER BY name`),
    safeQuery(`SELECT EXTRACT(HOUR FROM created_at::timestamptz AT TIME ZONE 'America/Vancouver')::int AS hour,
                      COUNT(*)::int AS orders,
                      COALESCE(SUM(total) FILTER (WHERE status = 'delivered'), 0)::float AS revenue
               FROM orders WHERE created_at >= ${VAN_MIDNIGHT} GROUP BY 1 ORDER BY 1`),
  ]);
  const t = today?.[0], a = allTime?.[0];
  res.json({
    total_orders: t ? t.orders : null,
    today_delivered: t ? t.delivered : null,
    today_revenue: t ? t.revenue : null,
    all_time_orders: a ? a.orders : null,
    all_time_delivered: a ? a.delivered : null,
    all_time_revenue: a ? a.revenue : null,
    orders_active: active ? active[0].n : null,
    active_drivers: driversOnline ? driversOnline[0].n : null,
    restaurants_signed: restaurants ? restaurants.length : null,
    restaurant_names: restaurants ? restaurants.map((r) => r.name) : [],
    hourly: hourly || [],
    generated_at: new Date().toISOString(),
  });
});


// ==================== SEED RESTAURANTS ====================
app.post("/api/seed-restaurants", async (req, res) => {
  const { secret } = req.body;
  if (secret !== "BoufetSeed2026!") return res.status(401).json({ error: "Unauthorized" });
  const restaurants = [
    { name: "Cuba Street Food", slug: "cuba-street-food", cuisine: "Cuban/Latin", address: "Vancouver, BC", description: "Authentic Cuban street food — sandwiches, rice bowls, plantains", commission_rate: 20, delivery_time: "25-35 min", is_active: true, is_open: true, rating: 4.8, image_url: "https://cubastreetfood.ca/wp-content/uploads/2023/08/cropped-identidad-cuba-street-food-03_1-300x300.png" },
    { name: "Burger Vault", slug: "burger-vault", cuisine: "American", address: "Yaletown, Vancouver", description: "Smash burgers, truffle fries, craft shakes", commission_rate: 20, delivery_time: "20-30 min", is_active: true, is_open: true, rating: 4.7, image_url: "https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=800" },
    { name: "Papa Johns", slug: "papa-johns", cuisine: "Pizza", address: "Near UBC, Vancouver", description: "Fresh pizza delivered hot", commission_rate: 20, delivery_time: "30-40 min", is_active: true, is_open: true, rating: 4.3, image_url: "https://images.unsplash.com/photo-1565299624946-b28f40a0ae38?w=800" },
    { name: "Smoke2Snack", slug: "smoke2snack", cuisine: "Vape & Convenience", address: "Olympic Village, Vancouver", description: "Vape, snacks and convenience delivered fast", commission_rate: 20, delivery_time: "15-25 min", is_active: true, is_open: true, rating: 4.5, image_url: "https://images.unsplash.com/photo-1601924994987-69e26d50dc26?w=800" },
    { name: "Blue Water Cafe", slug: "blue-water-cafe", cuisine: "Seafood", address: "1095 Hamilton St, Yaletown", description: "Premium seafood in the heart of Yaletown", commission_rate: 20, delivery_time: "30-45 min", is_active: true, is_open: true, rating: 4.9, image_url: "https://images.unsplash.com/photo-1559339352-11d035aa65de?w=800" },
    { name: "Sakura Sushi", slug: "sakura-sushi", cuisine: "Japanese", address: "Downtown Vancouver", description: "Fresh sushi and Japanese cuisine", commission_rate: 20, delivery_time: "25-35 min", is_active: true, is_open: true, rating: 4.6, image_url: "https://images.unsplash.com/photo-1579871494447-9811cf80d66c?w=800" },
  ];
  const results = [];
  for (const r of restaurants) {
    try {
      const existing = await pool.query("SELECT id FROM restaurants WHERE name = $1", [r.name]);
      if (existing.rows.length > 0) { results.push({ name: r.name, status: "exists", id: existing.rows[0].id }); continue; }
      const result = await pool.query(
        "INSERT INTO restaurants (id, name, cuisine_type, address, description, commission_rate, delivery_time, is_active, is_open, rating, image_url, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW()) RETURNING id",
        [uuidv4(), r.name, r.slug, r.cuisine, r.address, r.description, r.commission_rate, r.delivery_time, r.is_active, r.is_open, r.rating, r.image_url]
      );
      results.push({ name: r.name, status: "created", id: result.rows[0].id });
    } catch(err) { results.push({ name: r.name, status: "error", error: err.message }); }
  }
  res.json({ results });
});

// ==================== RESTAURANT SIGNUP ====================
app.post("/api/restaurant/apply", async (req, res) => {
  const clean = (v, max) => String(v ?? "").trim().slice(0, max);
  const application = {
    restaurantName: clean(req.body.restaurantName, 200), ownerName: clean(req.body.ownerName, 200),
    email: clean(req.body.email, 200), phone: clean(req.body.phone, 50), address: clean(req.body.address, 300),
    cuisine: clean(req.body.cuisine, 100), avgMonthlyOrders: clean(req.body.avgMonthlyOrders, 40), message: clean(req.body.message, 2000),
  };
  const { restaurantName, ownerName, email, phone, address } = application;
  if (!restaurantName || !ownerName || !email || !phone || !address || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(422).json({ error: "Please fill in the restaurant name, your name, a valid email, phone and address." });
  }
  // Keep the application in the database and email the team. Only report success when at least one worked.
  let saved = false;
  try {
    await pool.query(
      "INSERT INTO restaurant_applications (id, restaurant_name, owner_name, email, phone, address, cuisine, avg_monthly_orders, message, status, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending',NOW())",
      [uuidv4(), restaurantName, ownerName, email, phone, address, application.cuisine, application.avgMonthlyOrders, application.message]
    );
    saved = true;
  } catch (err) {
    console.error("[RESTAURANT APPLY] could not save application:", err.message);
  }
  const emailed = await sendRestaurantAlert(application);
  if (!saved && !emailed) {
    return res.status(503).json({ error: "We couldn't send your application just now. Please try again in a few minutes." });
  }
  res.json({ success: true, message: "Application received. Our team will contact you within 24 hours." });
});

// ==================== WEBSOCKET ====================
io.on("connection", (socket) => {
  console.log("Client connected:", socket.id);
  
  socket.on("join_order", (orderId) => {
    socket.join("order:" + orderId);
    console.log("Socket joined order room:", orderId);
  });
  
  socket.on("join_driver", (driverId) => {
    socket.join("driver:" + driverId);
    console.log("Socket joined driver room:", driverId);
  });
  
  socket.on("driver_online", (data) => {
    socket.join("drivers_online");
    console.log("Driver joined drivers_online room:", data?.driver_id || socket.id);
  });

  socket.on("driver_offline", () => {
    socket.leave("drivers_online");
    console.log("Driver left drivers_online room");
  });

  socket.on("join_restaurant", (restaurantId) => {
    socket.join("restaurant:" + restaurantId);
    console.log("Socket joined restaurant room:", restaurantId);
  });
  
  socket.on("join_cgo", () => {
    socket.join("cgo");
    console.log("Socket joined cgo room:", socket.id);
  });

  socket.on("disconnect", () => {
    console.log("Client disconnected:", socket.id);
  });
});


// ==================== HEALTH + KEEPALIVE ====================
app.get("/health", (req, res) => {
  res.json({ status: "ok", uptime: process.uptime(), timestamp: new Date().toISOString() });
});

app.get("/", (req, res) => {
  res.json({ name: "Boufet API", status: "running", version: "1.0.0" });
});

// Optional production-only self-ping. Never starts in staging or other non-production environments.
const startKeepalive = () => {
  if (!runtime.keepalive || runtime.appEnv !== "production") return null;
  assertExternalSideEffectAllowed(runtime);
  const selfUrl = process.env.RAILWAY_PUBLIC_DOMAIN
    ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}/health`
    : `http://localhost:${process.env.PORT || 3001}/health`;
  const timer = setInterval(async () => {
    try {
      const { default: transport } = await import(selfUrl.startsWith("https") ? "https" : "http");
      transport.get(selfUrl, (res) => {
        console.log(`[keepalive] ping ${res.statusCode} ${new Date().toISOString()}`);
      }).on("error", (error) => console.error("[keepalive] error:", error.message));
    } catch (error) {
      console.error("[keepalive] failed:", error.message);
    }
  }, 4 * 60 * 1000);
  timer.unref();
  return timer;
};

// ==================== TEAM ROLES + BUSINESS HUB (/biz) ====================
// Staff pages use normal Boufet accounts. Access is decided by users.role, read fresh from the
// database on every request, so changing a role in the database takes effect immediately:
//   give access:   UPDATE users SET role = 'bizdev' WHERE LOWER(email) = 'person@example.com';
//   remove access: UPDATE users SET role = 'customer' WHERE LOWER(email) = 'person@example.com';
// Roles: 'admin' (Jose: CTO, CGO, Business Hub), 'cgo' (CGO page), 'bizdev' (Business Hub).
// Public sign-up can never create these.
const requireRole = (...roles) => async (req, res, next) => {
  try {
    const token = req.headers.authorization?.split(" ")[1];
    const decoded = jwt.verify(token, JWT_SECRET);
    const r = await pool.query("SELECT id, email, role, first_name, last_name FROM users WHERE id = $1", [decoded.id]);
    const user = r.rows[0];
    if (!user) return res.status(401).json({ error: "Please sign in again." });
    if (!roles.includes(user.role) && user.role !== "admin") return res.status(403).json({ error: "This account doesn't have access. Ask Jose." });
    req.user = user;
    next();
  } catch (e) {
    res.status(401).json({ error: "Please sign in again." });
  }
};

const BIZ_STATUSES = ["contacted", "meeting_booked", "signed", "declined"];
const BIZ_FIELDS = { name: "name", ownerName: "owner_name", phone: "phone", email: "email", address: "address",
  cuisine: "cuisine", status: "status", followUpDate: "follow_up_date", notes: "notes", avgMonthlyOrders: "est_monthly_orders" };
const bizRow = (r) => ({
  id: r.id, name: r.name, ownerName: r.owner_name || "", phone: r.phone || "", email: r.email || "",
  address: r.address || "", cuisine: r.cuisine || "", status: r.status, notes: r.notes || "",
  followUpDate: r.follow_up_date ? new Date(r.follow_up_date).toISOString().slice(0, 10) : "",
  avgMonthlyOrders: r.est_monthly_orders || 0,
  dateAdded: r.created_at ? new Date(r.created_at).toISOString().slice(0, 10) : "",
  updatedBy: r.updated_by_name || "", updatedAt: r.updated_at,
  assignedTo: r.owner_name_rep || "", assignedToId: r.owner_rep_id || "", signedBy: r.signed_by_name || "", signedAt: r.signed_at || null,
  restaurantLinked: !!r.restaurant_id,
});
const cleanBiz = (body) => {
  const out = {};
  for (const [k, col] of Object.entries(BIZ_FIELDS)) {
    if (!(k in body)) continue;
    let v = body[k];
    if (k === "status" && !BIZ_STATUSES.includes(v)) continue;
    if (k === "avgMonthlyOrders") v = Math.max(0, parseInt(v, 10) || 0);
    else if (k === "followUpDate") v = /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? v : null;
    else v = String(v ?? "").slice(0, k === "notes" ? 2000 : 200);
    out[col] = v;
  }
  return out;
};

const ensureBizTables = async () => {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS biz_prospects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_name TEXT, phone TEXT, email TEXT, address TEXT, cuisine TEXT,
      status TEXT NOT NULL DEFAULT 'contacted', follow_up_date DATE, notes TEXT, est_monthly_orders INTEGER DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_by TEXT, archived BOOLEAN NOT NULL DEFAULT FALSE)`);
    // Splitting the sales work: each rep has cuisines and/or areas. A restaurant belongs to one rep at a time,
    // and whoever owns it when it's signed gets the credit (locked; only an admin can reassign, and that's logged).
    for (const c of ["owner_rep_id TEXT", "signed_by TEXT", "signed_at TIMESTAMPTZ", "restaurant_id TEXT"])
      await pool.query(`ALTER TABLE biz_prospects ADD COLUMN IF NOT EXISTS ${c}`);
    await pool.query(`CREATE TABLE IF NOT EXISTS sales_reps (
      user_id TEXT PRIMARY KEY, display_name TEXT, cuisines TEXT[] NOT NULL DEFAULT '{}', areas TEXT[] NOT NULL DEFAULT '{}',
      flat_bonus NUMERIC(10,2) NOT NULL DEFAULT 150, commission_pct NUMERIC(5,2) NOT NULL DEFAULT 10, commission_months INTEGER NOT NULL DEFAULT 12,
      active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    // Every change on the Business Hub is recorded here and shown on the CTO and CGO pages. Insert-only.
    await pool.query(`CREATE TABLE IF NOT EXISTS biz_activity (
      id BIGSERIAL PRIMARY KEY, prospect_id TEXT NOT NULL, prospect_name TEXT, action TEXT NOT NULL,
      changes JSONB, actor_id TEXT, actor_name TEXT, actor_email TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    await pool.query(`CREATE OR REPLACE FUNCTION biz_activity_no_edit() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'Business Hub activity history cannot be changed or deleted.'; END; $$ LANGUAGE plpgsql`);
    await pool.query("DROP TRIGGER IF EXISTS trg_biz_activity_no_edit ON biz_activity");
    await pool.query("CREATE TRIGGER trg_biz_activity_no_edit BEFORE UPDATE OR DELETE ON biz_activity FOR EACH ROW EXECUTE FUNCTION biz_activity_no_edit()");
    // Team roles need to be allowed by the users table. Older databases only allow the original four roles.
    const rc = await pool.query(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'users_role_check' AND conrelid = 'users'::regclass`);
    if (rc.rows[0] && !/bizdev/.test(rc.rows[0].def)) {
      await pool.query("ALTER TABLE users DROP CONSTRAINT users_role_check");
      await pool.query(`ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('customer','driver','restaurant','restaurant_admin','admin','cgo','bizdev')) NOT VALID`);
      console.log("[BIZ] users.role now allows cgo and bizdev");
    }
    const n = await pool.query("SELECT COUNT(*)::int AS n FROM biz_prospects");
    if (n.rows[0].n === 0) {
      const seed = BIZ_SEED;
      for (const p of seed) {
        await pool.query(
          `INSERT INTO biz_prospects (id, name, owner_name, phone, email, address, cuisine, status, follow_up_date, notes, est_monthly_orders, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (id) DO NOTHING`,
          [p.id, p.name, p.ownerName, p.phone, p.email, p.address, p.cuisine, p.status, p.followUpDate || null, p.notes, p.avgMonthlyOrders, p.dateAdded]);
      }
      console.log(`[BIZ] pipeline seeded with ${seed.length} prospects`);
    }
  } catch (err) { console.error("[BIZ] setup failed:", err.message); }
};

const bizSelect = `SELECT p.*, NULLIF(TRIM(COALESCE(u.first_name,'') || ' ' || COALESCE(u.last_name,'')), '') AS updated_by_name,
                     COALESCE(ro.display_name, ou.email) AS owner_name_rep, COALESCE(rs.display_name, su.email) AS signed_by_name
                   FROM biz_prospects p LEFT JOIN users u ON u.id::text = p.updated_by
                   LEFT JOIN sales_reps ro ON ro.user_id = p.owner_rep_id LEFT JOIN users ou ON ou.id::text = p.owner_rep_id
                   LEFT JOIN sales_reps rs ON rs.user_id = p.signed_by LEFT JOIN users su ON su.id::text = p.signed_by`;

const logBiz = (user, prospect, action, changes = null) => pool.query(
  `INSERT INTO biz_activity (prospect_id, prospect_name, action, changes, actor_id, actor_name, actor_email) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
  [String(prospect.id), prospect.name || null, action, changes ? JSON.stringify(changes) : null, String(user.id),
   [user.first_name, user.last_name].filter(Boolean).join(" ") || null, user.email || null])
  .catch((e) => console.error("[BIZ] activity log failed:", e.message));
const bizDiff = (before, after, cols) => {
  const out = {};
  for (const c of cols) {
    const a = before[c] instanceof Date ? before[c].toISOString().slice(0, 10) : before[c];
    const b = after[c] instanceof Date ? after[c].toISOString().slice(0, 10) : after[c];
    if (String(a ?? "") !== String(b ?? "")) out[c] = { from: a ?? null, to: b ?? null };
  }
  return out;
};

// Which rep should a restaurant go to? Cuisine match first (e.g. "mexican"), then area (address contains it).
const pickRep = (reps, p) => {
  const cuisine = String(p.cuisine || "").toLowerCase(), addr = String(p.address || "").toLowerCase();
  return reps.find((r) => r.active && r.cuisines.some((c) => c && cuisine.includes(c.toLowerCase())))
      || reps.find((r) => r.active && r.areas.some((a) => a && addr.includes(a.toLowerCase()))) || null;
};
const assignUnowned = async () => {
  const reps = (await pool.query("SELECT * FROM sales_reps WHERE active")).rows;
  if (!reps.length) return 0;
  const open = (await pool.query("SELECT id, cuisine, address FROM biz_prospects WHERE owner_rep_id IS NULL AND NOT archived AND status <> 'signed'")).rows;
  let n = 0;
  for (const p of open) { const r = pickRep(reps, p); if (r) { await pool.query("UPDATE biz_prospects SET owner_rep_id = $2 WHERE id = $1 AND owner_rep_id IS NULL", [p.id, r.user_id]); n++; } }
  return n;
};
const canEditProspect = (user, p) => user.role === "admin" || !p.owner_rep_id || p.owner_rep_id === String(user.id);

// Who is signed in on a staff page (/cto, /cgo, /biz). The page decides what to show; data routes check again.
app.get("/api/staff/me", requireRole("cgo", "bizdev"), (req, res) => {
  const u = req.user;
  res.json({ id: u.id, email: u.email, role: u.role, name: [u.first_name, u.last_name].filter(Boolean).join(" ") || u.email });
});

// CTO and CGO: read-only view of everything on the Business Hub (bizdev accounts can't see this).
app.get("/api/biz/activity", requireRole("cgo"), async (req, res) => {
  try {
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 100));
    const r = await pool.query("SELECT id, prospect_id, prospect_name, action, changes, actor_name, actor_email, created_at FROM biz_activity ORDER BY created_at DESC, id DESC LIMIT $1", [limit]);
    res.json(r.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});
app.get("/api/biz/overview", requireRole("cgo"), async (req, res) => {
  try {
    const st = await pool.query("SELECT status, COUNT(*)::int AS n FROM biz_prospects WHERE NOT archived GROUP BY status");
    const by_status = Object.fromEntries(st.rows.map((x) => [x.status, x.n]));
    const people = await pool.query(`SELECT COALESCE(actor_name, actor_email) AS name, actor_email AS email,
        COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days')::int AS changes_7d,
        COUNT(*) FILTER (WHERE changes->'status'->>'to' = 'signed')::int AS signed, MAX(created_at) AS last_active
      FROM biz_activity GROUP BY 1, 2 ORDER BY last_active DESC NULLS LAST LIMIT 20`);
    const overdue = await pool.query("SELECT COUNT(*)::int AS n FROM biz_prospects WHERE NOT archived AND status IN ('contacted','meeting_booked') AND follow_up_date < CURRENT_DATE");
    res.json({ total: st.rows.reduce((a, x) => a + x.n, 0), by_status, by_person: people.rows, follow_ups_overdue: overdue.rows[0].n });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin: set up a sales rep (their account gets Business Hub access), with their cuisines/areas and commission deal.
app.get("/api/admin/sales-reps", requireRole("admin"), async (req, res) => {
  try {
    const r = await pool.query(`SELECT s.*, u.email FROM sales_reps s LEFT JOIN users u ON u.id::text = s.user_id ORDER BY s.created_at`);
    res.json(r.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});
app.post("/api/admin/sales-reps", requireRole("admin"), async (req, res) => {
  try {
    const b = req.body || {};
    const email = String(b.email || "").trim().toLowerCase();
    const u = (await pool.query("SELECT id, role, first_name, last_name FROM users WHERE LOWER(email) = $1", [email])).rows[0];
    if (!u) return res.status(404).json({ error: "No Boufet account with that email. Ask them to sign up first." });
    const list = (v) => (Array.isArray(v) ? v : String(v || "").split(",")).map((x) => String(x).trim().toLowerCase()).filter(Boolean).slice(0, 30);
    const num = (v, d, max) => (Number.isFinite(Number(v)) ? Math.min(max, Math.max(0, Number(v))) : d);
    await pool.query(`INSERT INTO sales_reps (user_id, display_name, cuisines, areas, flat_bonus, commission_pct, commission_months, active)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT (user_id) DO UPDATE SET display_name = $2, cuisines = $3, areas = $4, flat_bonus = $5, commission_pct = $6, commission_months = $7, active = $8`,
      [String(u.id), String(b.display_name || [u.first_name, u.last_name].filter(Boolean).join(" ") || email).slice(0, 80), list(b.cuisines), list(b.areas),
       num(b.flat_bonus, 150, 5000), num(b.commission_pct, 10, 50), Math.round(num(b.commission_months, 12, 60)), b.active !== false]);
    if (b.active !== false && u.role === "customer") await pool.query("UPDATE users SET role = 'bizdev' WHERE id = $1", [u.id]);
    if (b.active === false && u.role === "bizdev") await pool.query("UPDATE users SET role = 'customer' WHERE id = $1", [u.id]);
    const assigned = await assignUnowned();
    res.json({ ok: true, assigned_now: assigned });
  } catch (err) { res.status(500).json({ error: err.message }); }
});
// Admin: hand a restaurant to another rep, or change who gets the signing credit (always logged).
app.post("/api/admin/biz/prospects/:id/assign", requireRole("admin"), async (req, res) => {
  try {
    const before = (await pool.query(`${bizSelect} WHERE p.id = $1`, [req.params.id])).rows[0];
    if (!before) return res.status(404).json({ error: "Not found." });
    const owner = req.body?.owner_rep_id === null ? null : String(req.body?.owner_rep_id || before.owner_rep_id || "") || null;
    const credit = req.body?.signed_by === undefined ? before.signed_by : (req.body.signed_by ? String(req.body.signed_by) : null);
    const reason = String(req.body?.reason || "").trim();
    if (credit !== before.signed_by && reason.length < 5) return res.status(400).json({ error: "Give a reason for changing the signing credit." });
    await pool.query("UPDATE biz_prospects SET owner_rep_id = $2, signed_by = $3, updated_at = NOW(), updated_by = $4 WHERE id = $1", [req.params.id, owner, credit, String(req.user.id)]);
    const after = (await pool.query(`${bizSelect} WHERE p.id = $1`, [req.params.id])).rows[0];
    await logBiz(req.user, after, "reassigned", { owner: { from: before.owner_name_rep || null, to: after.owner_name_rep || null },
      ...(credit !== before.signed_by ? { signing_credit: { from: before.signed_by_name || null, to: after.signed_by_name || null }, reason: { from: null, to: reason } } : {}) });
    res.json(bizRow(after));
  } catch (err) { res.status(500).json({ error: err.message }); }
});
// Admin: once a signed restaurant is live on Boufet, link it so its real orders count toward the rep's commission.
app.post("/api/admin/biz/prospects/:id/link-restaurant", requireRole("admin"), async (req, res) => {
  try {
    const rid = String(req.body?.restaurant_id || "");
    if (!(await pool.query("SELECT 1 FROM restaurants WHERE id::text = $1", [rid])).rowCount) return res.status(404).json({ error: "Restaurant not found." });
    const taken = (await pool.query("SELECT name FROM biz_prospects WHERE restaurant_id = $1 AND id <> $2 AND NOT archived", [rid, req.params.id])).rows[0];
    if (taken) return res.status(409).json({ error: `That restaurant is already credited to "${taken.name}". One signing per restaurant.` });
    const r = await pool.query("UPDATE biz_prospects SET restaurant_id = $2 WHERE id = $1 RETURNING id, name", [req.params.id, rid]);
    if (!r.rowCount) return res.status(404).json({ error: "Not found." });
    await logBiz(req.user, r.rows[0], "linked", { restaurant_id: { from: null, to: rid } });
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});
// Commission statement. Flat bonus is earned when the signed restaurant completes its first delivered order;
// commission = rep's % of Boufet's commission on that restaurant's delivered orders for N months from that first order.
// Reps see their own; CTO/CGO see everyone.
app.get("/api/biz/commissions", requireRole("bizdev"), async (req, res) => {
  try {
    const everyone = ["admin", "cgo"].includes(req.user.role);
    const r = await pool.query(`
      SELECT p.id, p.name, p.signed_at, p.restaurant_id, s.user_id AS rep_id, COALESCE(s.display_name, u.email) AS rep,
             COALESCE(s.flat_bonus, 150) AS flat_bonus, COALESCE(s.commission_pct, 10) AS commission_pct, COALESCE(s.commission_months, 12) AS commission_months,
             f.first_order_at,
             COALESCE((SELECT SUM(o.commission_amount) FROM orders o WHERE o.restaurant_id::text = p.restaurant_id AND o.status = 'delivered'
                       AND o.delivered_at < f.first_order_at + make_interval(months => COALESCE(s.commission_months, 12))), 0) AS boufet_commission
      FROM biz_prospects p
      LEFT JOIN sales_reps s ON s.user_id = p.signed_by LEFT JOIN users u ON u.id::text = p.signed_by
      LEFT JOIN LATERAL (SELECT MIN(o.delivered_at) AS first_order_at FROM orders o WHERE o.restaurant_id::text = p.restaurant_id AND o.status = 'delivered') f ON TRUE
      WHERE p.signed_by IS NOT NULL AND NOT p.archived ${everyone ? "" : "AND p.signed_by = $1"}
      ORDER BY p.signed_at DESC`, everyone ? [] : [String(req.user.id)]);
    const rows = r.rows.map((x) => {
      const bonus = x.first_order_at ? Number(x.flat_bonus) : 0;
      const commission = round2(Number(x.boufet_commission) * Number(x.commission_pct) / 100);
      return { restaurant: x.name, rep: x.rep, rep_id: x.rep_id, signed_at: x.signed_at, linked: !!x.restaurant_id, first_order_at: x.first_order_at,
        flat_bonus_earned: bonus, commission_earned: commission, total_earned: round2(bonus + commission),
        status: !x.restaurant_id ? "waiting: link to the live restaurant" : !x.first_order_at ? "waiting: first delivered order" : "earning" };
    });
    const byRep = {};
    for (const x of rows) { const k = x.rep || "?"; byRep[k] = byRep[k] || { rep: k, signed: 0, earning: 0, total_earned: 0 }; byRep[k].signed++; if (x.status === "earning") byRep[k].earning++; byRep[k].total_earned = round2(byRep[k].total_earned + x.total_earned); }
    res.json({ rows, by_rep: Object.values(byRep), note: "Amounts owed; payouts are made outside the app." });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get("/api/biz/me", requireRole("bizdev"), (req, res) => {
  const u = req.user;
  res.json({ id: u.id, email: u.email, role: u.role, name: [u.first_name, u.last_name].filter(Boolean).join(" ") || u.email });
});

app.get("/api/biz/prospects", requireRole("bizdev"), async (req, res) => {
  try {
    const r = await pool.query(`${bizSelect} WHERE NOT p.archived ORDER BY p.updated_at DESC`);
    res.json(r.rows.map((x) => ({ ...bizRow(x), mine: x.owner_rep_id === String(req.user.id), canEdit: canEditProspect(req.user, x) })));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post("/api/biz/prospects", requireRole("bizdev"), async (req, res) => {
  try {
    const f = cleanBiz(req.body || {});
    if (!f.name || !f.name.trim()) return res.status(400).json({ error: "Restaurant name is required." });
    const id = uuidv4();
    const cols = Object.keys(f);
    const dup = (await pool.query(`${bizSelect} WHERE LOWER(p.name) = LOWER($1) AND NOT p.archived LIMIT 1`, [f.name.trim()])).rows[0];
    if (dup) return res.status(409).json({ error: `${dup.name} is already in the pipeline${dup.owner_name_rep ? ` (${dup.owner_name_rep}'s)` : ""}.` });
    await pool.query(
      `INSERT INTO biz_prospects (id, ${cols.join(", ")}, updated_by, owner_rep_id) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(", ")}, $${cols.length + 2}, $${cols.length + 3})`,
      [id, ...cols.map((c) => f[c]), String(req.user.id), req.user.role === "admin" ? null : String(req.user.id)]);
    const r = await pool.query(`${bizSelect} WHERE p.id = $1`, [id]);
    await logBiz(req.user, r.rows[0], "created", Object.fromEntries(cols.map((c) => [c, { from: null, to: f[c] }])));
    res.status(201).json(bizRow(r.rows[0]));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.patch("/api/biz/prospects/:id", requireRole("bizdev"), async (req, res) => {
  try {
    const f = cleanBiz(req.body || {});
    const cols = Object.keys(f);
    if (!cols.length) return res.status(400).json({ error: "Nothing to update." });
    const before = (await pool.query(`${bizSelect} WHERE p.id = $1`, [req.params.id])).rows[0];
    if (!before) return res.status(404).json({ error: "Not found." });
    if (!canEditProspect(req.user, before)) return res.status(403).json({ error: `${before.name} is ${before.owner_name_rep}'s restaurant. Ask them or an admin to hand it over.` });
    if (!before.owner_rep_id && req.user.role !== "admin") await pool.query("UPDATE biz_prospects SET owner_rep_id = $2 WHERE id = $1 AND owner_rep_id IS NULL", [req.params.id, String(req.user.id)]);
    if (f.status === "signed" && !before.signed_by) { f.signed_by = before.owner_rep_id || String(req.user.id); f.signed_at = new Date().toISOString(); cols.push("signed_by", "signed_at"); }
    const r0 = await pool.query(
      `UPDATE biz_prospects SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")}, updated_at = NOW(), updated_by = $${cols.length + 2}
       WHERE id = $1 AND NOT archived`,
      [req.params.id, ...cols.map((c) => f[c]), String(req.user.id)]);
    if (!r0.rowCount) return res.status(404).json({ error: "Not found." });
    const r = await pool.query(`${bizSelect} WHERE p.id = $1`, [req.params.id]);
    const changes = bizDiff(before || {}, r.rows[0], cols);
    if (Object.keys(changes).length) await logBiz(req.user, r.rows[0], "updated", changes);
    res.json(bizRow(r.rows[0]));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Remove = archive (kept for the record; only Jose can restore it in the database).
app.delete("/api/biz/prospects/:id", requireRole("bizdev"), async (req, res) => {
  try {
    const cur = (await pool.query(`${bizSelect} WHERE p.id = $1`, [req.params.id])).rows[0];
    if (cur && !canEditProspect(req.user, cur)) return res.status(403).json({ error: `${cur.name} is ${cur.owner_name_rep}'s restaurant.` });
    if (cur && cur.signed_by && req.user.role !== "admin") return res.status(403).json({ error: "Signed restaurants can only be removed by an admin." });
    const r = await pool.query("UPDATE biz_prospects SET archived = TRUE, updated_at = NOW(), updated_by = $2 WHERE id = $1 AND NOT archived RETURNING id, name", [req.params.id, String(req.user.id)]);
    if (!r.rowCount) return res.status(404).json({ error: "Not found." });
    await logBiz(req.user, r.rows[0], "archived");
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Starting pipeline (moved here from the old /biz page so it is no longer published in the website's code).
const BIZ_SEED = [
{
"id": "s1",
"name": "Papa Johns (UBC)",
"ownerName": "Franchise Manager",
"phone": "(604) 000-0001",
"email": "manager@papajohns.ca",
"address": "Near UBC, Vancouver",
"cuisine": "Pizza",
"status": "signed",
"followUpDate": "",
"notes": "SIGNED. First restaurant on platform.",
"avgMonthlyOrders": 900,
"dateAdded": "2026-04-01"
},
{
"id": "s2",
"name": "Smoke2Snack",
"ownerName": "Store Manager",
"phone": "(604) 000-0002",
"email": "info@smoke2snack.com",
"address": "Olympic Village",
"cuisine": "Vape & Convenience",
"status": "signed",
"followUpDate": "",
"notes": "SIGNED. Olympic Village.",
"avgMonthlyOrders": 400,
"dateAdded": "2026-04-01"
},
{
"id": "m1_1",
"name": "Provence Marinaside",
"ownerName": "Marc Dupont",
"phone": "(604) 681-4144",
"email": "marc@provence.ca",
"address": "1177 Marinaside Cr, Yaletown",
"cuisine": "French",
"status": "meeting_booked",
"followUpDate": "2026-05-08",
"notes": "Very interested. Meeting Tue 2pm.",
"avgMonthlyOrders": 800,
"dateAdded": "2026-05-04"
},
{
"id": "m1_2",
"name": "The Keg Yaletown",
"ownerName": "Sandra Li",
"phone": "(604) 685-4388",
"email": "sandra@kegyaletown.ca",
"address": "1011 Mainland St, Yaletown",
"cuisine": "Steakhouse",
"status": "contacted",
"followUpDate": "2026-05-07",
"notes": "Left message. Follow up Wednesday.",
"avgMonthlyOrders": 1200,
"dateAdded": "2026-05-04"
},
{
"id": "m1_3",
"name": "Blue Water Cafe",
"ownerName": "James Olson",
"phone": "(604) 688-8078",
"email": "james@bluewatercafe.net",
"address": "1095 Hamilton St, Yaletown",
"cuisine": "Seafood",
"status": "signed",
"followUpDate": "",
"notes": "SIGNED! 20% commission. Live May 10.",
"avgMonthlyOrders": 950,
"dateAdded": "2026-05-03"
},
{
"id": "m1_4",
"name": "Minami Restaurant",
"ownerName": "Aki Tanaka",
"phone": "(604) 685-8080",
"email": "aki@minamirestaurant.com",
"address": "1118 Mainland St, Yaletown",
"cuisine": "Japanese",
"status": "contacted",
"followUpDate": "2026-05-09",
"notes": "Owner unavailable. Try again Friday.",
"avgMonthlyOrders": 700,
"dateAdded": "2026-05-04"
},
{
"id": "m1_5",
"name": "Cactus Club Yaletown",
"ownerName": "GM",
"phone": "(604) 687-3278",
"email": "yaletown@cactusclub.ca",
"address": "1133 Hamilton St, Yaletown",
"cuisine": "Canadian",
"status": "contacted",
"followUpDate": "2026-05-10",
"notes": "High volume. Speak to GM only.",
"avgMonthlyOrders": 1500,
"dateAdded": "2026-05-04"
},
{
"id": "m1_6",
"name": "Craft Beer Market",
"ownerName": "Tanya Ross",
"phone": "(604) 709-2337",
"email": "tanya@craftbeermarket.ca",
"address": "85 W 1st Ave, Olympic Village",
"cuisine": "Pub/American",
"status": "meeting_booked",
"followUpDate": "2026-05-06",
"notes": "GM receptive. Wants comparison sheet.",
"avgMonthlyOrders": 1100,
"dateAdded": "2026-05-03"
},
{
"id": "m1_7",
"name": "Ask For Luigi",
"ownerName": "Owner",
"phone": "(604) 428-2544",
"email": "info@askforluigi.com",
"address": "305 Alexander St, Vancouver",
"cuisine": "Italian",
"status": "contacted",
"followUpDate": "2026-05-11",
"notes": "Popular brunch. Walk in Tuesday morning.",
"avgMonthlyOrders": 600,
"dateAdded": "2026-05-04"
},
{
"id": "m1_8",
"name": "Tap & Barrel Olympic",
"ownerName": "Kevin Park",
"phone": "(604) 648-2227",
"email": "kevin@tapandbarrel.ca",
"address": "1 Athletes Way, Olympic Village",
"cuisine": "Pub",
"status": "declined",
"followUpDate": "",
"notes": "DoorDash 2-year contract. Revisit Nov 2026.",
"avgMonthlyOrders": 600,
"dateAdded": "2026-05-02"
},
{
"id": "m1_9",
"name": "The Flying Pig Yaletown",
"ownerName": "Owner",
"phone": "(604) 569-8800",
"email": "yaletown@theflyingpig.ca",
"address": "1168 Hamilton St, Yaletown",
"cuisine": "Canadian Bistro",
"status": "contacted",
"followUpDate": "2026-05-08",
"notes": "Great brunch volume.",
"avgMonthlyOrders": 850,
"dateAdded": "2026-05-04"
},
{
"id": "m1_10",
"name": "Hawksworth Restaurant",
"ownerName": "David Hawksworth",
"phone": "(604) 673-7000",
"email": "info@hawksworthrestaurant.com",
"address": "801 W Georgia St, Downtown",
"cuisine": "Fine Dining",
"status": "contacted",
"followUpDate": "2026-05-12",
"notes": "High-end. Use premium pitch angle.",
"avgMonthlyOrders": 500,
"dateAdded": "2026-05-04"
},
{
"id": "m2_1",
"name": "Miku Restaurant",
"ownerName": "GM",
"phone": "(604) 568-3900",
"email": "info@mikurestaurant.com",
"address": "200 Granville St, Downtown",
"cuisine": "Japanese",
"status": "contacted",
"followUpDate": "2026-06-01",
"notes": "High-volume lunch crowd downtown.",
"avgMonthlyOrders": 900,
"dateAdded": "2026-05-05"
},
{
"id": "m2_2",
"name": "Gotham Steakhouse",
"ownerName": "Owner",
"phone": "(604) 605-8282",
"email": "info@gothamsteakhouse.com",
"address": "615 Seymour St, Downtown",
"cuisine": "Steakhouse",
"status": "contacted",
"followUpDate": "2026-06-02",
"notes": "Downtown power lunch.",
"avgMonthlyOrders": 800,
"dateAdded": "2026-05-05"
},
{
"id": "m2_3",
"name": "Bao Bei Chinese Brasserie",
"ownerName": "Tannis Ling",
"phone": "(604) 688-0876",
"email": "info@bao-bei.ca",
"address": "163 Keefer St, Chinatown",
"cuisine": "Chinese",
"status": "contacted",
"followUpDate": "2026-06-03",
"notes": "Trendy Chinatown. Very popular weekends.",
"avgMonthlyOrders": 650,
"dateAdded": "2026-05-05"
},
{
"id": "m2_4",
"name": "Railtown Cafe",
"ownerName": "Owner",
"phone": "(604) 568-8338",
"email": "info@railtowncafe.ca",
"address": "397 Railway St, Railtown",
"cuisine": "Cafe/Brunch",
"status": "contacted",
"followUpDate": "2026-06-04",
"notes": "Walk in before 10am.",
"avgMonthlyOrders": 450,
"dateAdded": "2026-05-05"
},
{
"id": "m2_5",
"name": "Ancora Waterfront",
"ownerName": "GM",
"phone": "(604) 681-1164",
"email": "info@ancoradining.com",
"address": "1600 Howe St, Downtown",
"cuisine": "Seafood/Peruvian",
"status": "contacted",
"followUpDate": "2026-06-05",
"notes": "Strong dinner volume.",
"avgMonthlyOrders": 750,
"dateAdded": "2026-05-05"
},
{
"id": "m2_6",
"name": "Homer St Cafe",
"ownerName": "Owner",
"phone": "(604) 428-4299",
"email": "info@homerst.ca",
"address": "898 Homer St, Yaletown",
"cuisine": "Cafe/Brunch",
"status": "contacted",
"followUpDate": "2026-06-06",
"notes": "Familiar with Boufet from area buzz.",
"avgMonthlyOrders": 500,
"dateAdded": "2026-05-05"
},
{
"id": "m3_1",
"name": "Sophie's Cosmic Cafe",
"ownerName": "Owner",
"phone": "(604) 732-6810",
"email": "info@sophiescosmic.com",
"address": "2095 W 4th Ave, Kitsilano",
"cuisine": "Diner/Brunch",
"status": "contacted",
"followUpDate": "2026-07-01",
"notes": "Kits icon. Very busy weekend brunch.",
"avgMonthlyOrders": 700,
"dateAdded": "2026-05-05"
},
{
"id": "m3_2",
"name": "Fable Kitchen",
"ownerName": "Trevor Bird",
"phone": "(604) 732-1322",
"email": "info@fablekitchen.ca",
"address": "1944 W 4th Ave, Kitsilano",
"cuisine": "Farm-to-Table",
"status": "contacted",
"followUpDate": "2026-07-02",
"notes": "Chef-driven. Sustainability pitch angle.",
"avgMonthlyOrders": 600,
"dateAdded": "2026-05-05"
},
{
"id": "m3_3",
"name": "Suika Snackbar",
"ownerName": "Owner",
"phone": "(604) 730-4786",
"email": "info@suikarestaurant.com",
"address": "1626 W Broadway, Kitsilano",
"cuisine": "Japanese Izakaya",
"status": "contacted",
"followUpDate": "2026-07-03",
"notes": "High order volume after 8pm.",
"avgMonthlyOrders": 800,
"dateAdded": "2026-05-05"
},
{
"id": "m3_4",
"name": "Naam Restaurant",
"ownerName": "Owner",
"phone": "(604) 738-7151",
"email": "info@thenaam.com",
"address": "2724 W 4th Ave, Kitsilano",
"cuisine": "Vegetarian",
"status": "contacted",
"followUpDate": "2026-07-04",
"notes": "Oldest veg restaurant in Vancouver.",
"avgMonthlyOrders": 500,
"dateAdded": "2026-05-05"
},
{
"id": "m3_5",
"name": "Sushi Cocoro",
"ownerName": "Owner",
"phone": "(604) 731-3333",
"email": "info@sushicocoro.ca",
"address": "2232 W 4th Ave, Kitsilano",
"cuisine": "Japanese",
"status": "contacted",
"followUpDate": "2026-07-05",
"notes": "Neighbourhood sushi staple.",
"avgMonthlyOrders": 600,
"dateAdded": "2026-05-05"
},
{
"id": "m4_1",
"name": "Vij's Restaurant",
"ownerName": "Vikram Vij",
"phone": "(604) 736-6664",
"email": "info@vijs.ca",
"address": "3106 Cambie St, Cambie",
"cuisine": "Indian",
"status": "contacted",
"followUpDate": "2026-08-01",
"notes": "Vancouver icon. Delivery = pure upside.",
"avgMonthlyOrders": 900,
"dateAdded": "2026-05-05"
},
{
"id": "m4_2",
"name": "Tractor Foods Dunbar",
"ownerName": "Owner",
"phone": "(604) 222-0330",
"email": "dunbar@tractorfoods.com",
"address": "3604 W 4th Ave, Dunbar",
"cuisine": "Healthy/Bowls",
"status": "contacted",
"followUpDate": "2026-08-02",
"notes": "Good weekday lunch.",
"avgMonthlyOrders": 480,
"dateAdded": "2026-05-05"
},
{
"id": "m4_3",
"name": "Browns Socialhouse Dunbar",
"ownerName": "GM",
"phone": "(604) 222-2220",
"email": "dunbar@brownssocialhouse.com",
"address": "3956 Dunbar St, Dunbar",
"cuisine": "Pub/Canadian",
"status": "contacted",
"followUpDate": "2026-08-03",
"notes": "Try corporate deal angle.",
"avgMonthlyOrders": 700,
"dateAdded": "2026-05-05"
},
{
"id": "m4_4",
"name": "Dunbar Pizzeria",
"ownerName": "Owner",
"phone": "(604) 222-0088",
"email": "info@dunbarpizzeria.ca",
"address": "3847 Dunbar St, Dunbar",
"cuisine": "Pizza",
"status": "contacted",
"followUpDate": "2026-08-04",
"notes": "Easy win — delivery is their main channel.",
"avgMonthlyOrders": 600,
"dateAdded": "2026-05-05"
},
{
"id": "m5_1",
"name": "Salmon House on the Hill",
"ownerName": "GM",
"phone": "(604) 926-3212",
"email": "info@salmonhouseonthehill.com",
"address": "2229 Folkestone Way, West Van",
"cuisine": "Seafood",
"status": "contacted",
"followUpDate": "2026-09-01",
"notes": "North Van landmark.",
"avgMonthlyOrders": 700,
"dateAdded": "2026-05-05"
},
{
"id": "m5_2",
"name": "Cactus Club Metrotown",
"ownerName": "GM",
"phone": "(604) 435-2220",
"email": "metrotown@cactusclub.ca",
"address": "4567 Kingsway, Burnaby",
"cuisine": "Canadian",
"status": "contacted",
"followUpDate": "2026-09-02",
"notes": "High volume mall-adjacent.",
"avgMonthlyOrders": 1400,
"dateAdded": "2026-05-05"
},
{
"id": "m5_3",
"name": "Sushi Garden Burnaby",
"ownerName": "Owner",
"phone": "(604) 298-2666",
"email": "info@sushigarden.ca",
"address": "3608 E Hastings, Burnaby",
"cuisine": "Japanese",
"status": "contacted",
"followUpDate": "2026-09-03",
"notes": "Legendary lineups. Delivery huge untapped revenue.",
"avgMonthlyOrders": 1000,
"dateAdded": "2026-05-05"
},
{
"id": "m5_4",
"name": "Earls Burnaby",
"ownerName": "GM",
"phone": "(604) 433-2750",
"email": "burnaby@earls.ca",
"address": "4413 Kingsway, Burnaby",
"cuisine": "Canadian",
"status": "contacted",
"followUpDate": "2026-09-04",
"notes": "Strong all-day volume.",
"avgMonthlyOrders": 1200,
"dateAdded": "2026-05-05"
},
{
"id": "m6_1",
"name": "Dinesty Dumpling House",
"ownerName": "Owner",
"phone": "(604) 278-2868",
"email": "info@dinesty.ca",
"address": "8171 Ackroyd Rd, Richmond",
"cuisine": "Chinese/Taiwanese",
"status": "contacted",
"followUpDate": "2026-10-01",
"notes": "Always packed. Have Mandarin materials ready.",
"avgMonthlyOrders": 1200,
"dateAdded": "2026-05-05"
},
{
"id": "m6_2",
"name": "Sea Harbour Seafood",
"ownerName": "Owner",
"phone": "(604) 232-0816",
"email": "info@seaharbour.com",
"address": "3711 No 3 Rd, Richmond",
"cuisine": "Chinese Seafood",
"status": "contacted",
"followUpDate": "2026-10-02",
"notes": "Premium dim sum. Very high ticket orders.",
"avgMonthlyOrders": 900,
"dateAdded": "2026-05-05"
},
{
"id": "m6_3",
"name": "Kirin Restaurant Richmond",
"ownerName": "Owner",
"phone": "(604) 303-8833",
"email": "info@kirinrestaurant.com",
"address": "7900 Westminster Hwy, Richmond",
"cuisine": "Chinese",
"status": "contacted",
"followUpDate": "2026-10-03",
"notes": "Good corporate lunch.",
"avgMonthlyOrders": 800,
"dateAdded": "2026-05-05"
},
{
"id": "m6_4",
"name": "Cactus Club Surrey",
"ownerName": "GM",
"phone": "(604) 582-3278",
"email": "surrey@cactusclub.ca",
"address": "10268 King George Blvd, Surrey",
"cuisine": "Canadian",
"status": "contacted",
"followUpDate": "2026-10-04",
"notes": "High volume Surrey location.",
"avgMonthlyOrders": 1300,
"dateAdded": "2026-05-05"
},
{
"id": "m6_5",
"name": "Browns Socialhouse Surrey",
"ownerName": "GM",
"phone": "(604) 503-9990",
"email": "surrey@brownssocialhouse.com",
"address": "7550 120 St, Surrey",
"cuisine": "Pub/Canadian",
"status": "contacted",
"followUpDate": "2026-10-05",
"notes": "Good Surrey suburban volume.",
"avgMonthlyOrders": 750,
"dateAdded": "2026-05-05"
},
{
"id": "lat1",
"name": "La Taqueria Pinche Taco",
"ownerName": "Owner",
"phone": "(604) 568-4406",
"email": "info@lataqueria.ca",
"address": "322 W Hastings St, Downtown",
"cuisine": "Mexican",
"status": "contacted",
"followUpDate": "2026-05-15",
"notes": "Best tacos in Vancouver. Walk in before noon.",
"avgMonthlyOrders": 750,
"dateAdded": "2026-05-05"
},
{
"id": "lat2",
"name": "Tacofino",
"ownerName": "Owner",
"phone": "(604) 899-1070",
"email": "info@tacofino.com",
"address": "2327 E Hastings St, Vancouver",
"cuisine": "Mexican/Surf",
"status": "contacted",
"followUpDate": "2026-05-17",
"notes": "Popular chain. Approach corporate for multi-location deal.",
"avgMonthlyOrders": 900,
"dateAdded": "2026-05-05"
},
{
"id": "lat3",
"name": "El Camino",
"ownerName": "Owner",
"phone": "(604) 709-0072",
"email": "info@elcaminovancouver.com",
"address": "3250 Main St, Main Street",
"cuisine": "Latin American",
"status": "contacted",
"followUpDate": "2026-05-19",
"notes": "Trendy Latin spot on Main St.",
"avgMonthlyOrders": 650,
"dateAdded": "2026-05-05"
},
{
"id": "lat4",
"name": "Chipotle Vancouver",
"ownerName": "GM",
"phone": "(604) 620-0090",
"email": "vancouver@chipotle.com",
"address": "1032 Alberni St, Downtown",
"cuisine": "Mexican",
"status": "contacted",
"followUpDate": "2026-05-18",
"notes": "High volume. Pitch exclusivity window vs competitors.",
"avgMonthlyOrders": 1400,
"dateAdded": "2026-05-05"
},
{
"id": "pet1",
"name": "Global Pet Foods Yaletown",
"ownerName": "Owner",
"phone": "(604) 669-5551",
"email": "yaletown@globalpetfoods.com",
"address": "1095 Homer St, Yaletown",
"cuisine": "Pet Store",
"status": "contacted",
"followUpDate": "2026-05-22",
"notes": "Dog owners in Yaletown = high disposable income. Same-day delivery pitch.",
"avgMonthlyOrders": 400,
"dateAdded": "2026-05-05"
},
{
"id": "pet2",
"name": "Tisol Pet Nutrition",
"ownerName": "Owner",
"phone": "(604) 875-8801",
"email": "info@tisol.ca",
"address": "2476 Kingsway, Vancouver",
"cuisine": "Pet Store",
"status": "contacted",
"followUpDate": "2026-05-23",
"notes": "Local chain. Go for multi-store deal.",
"avgMonthlyOrders": 500,
"dateAdded": "2026-05-05"
},
{
"id": "pet3",
"name": "Pet Valu Olympic Village",
"ownerName": "Manager",
"phone": "(604) 879-0044",
"email": "olympicvillage@petvalu.com",
"address": "180 W 2nd Ave, Olympic Village",
"cuisine": "Pet Store",
"status": "contacted",
"followUpDate": "2026-05-25",
"notes": "Right in our core zone. Olympic Village has tons of dog owners.",
"avgMonthlyOrders": 450,
"dateAdded": "2026-05-05"
}
];

// ==================== FOUNDING DRIVERS (first 17) ====================
// The first 17 drivers to sign up (driver application on boufet.com/driver/signup, or a driver
// account in the driver app — whichever comes first for that email) become Founding Drivers #1–#17.
// They get (1) first pick of every new job for a short window and (2) a bonus on every delivery.
// The window and the bonus are per-province settings in pricing_regions.settings.driver:
//   founding_priority_seconds (default 30), founding_bonus_per_delivery (default $1.00).
// Free a spot (e.g. a test signup):  DELETE FROM founding_drivers WHERE LOWER(email) = 'x@y.com';
//
// START SMALL (no flooding): only the first N founding drivers are ACTIVE and receive jobs; everyone
// else is on the waitlist and is activated in sign-up order as Boufet adds restaurants.
//   N = pricing_regions.settings.driver.active_driver_cap (default 3). Raise it when you add restaurants.
//   Activate one person early:  UPDATE users SET driver_active = TRUE  WHERE LOWER(email) = 'x@y.com';
//   Pause one person:           UPDATE users SET driver_active = FALSE WHERE LOWER(email) = 'x@y.com';
const FOUNDING_DRIVER_SLOTS = 17;
const FOUNDING_DEFAULTS = { priority_seconds: 30, bonus: 1.0, active_cap: 3 };

async function ensureFoundingTables() {  // function declaration: also called from startup code above
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS founding_drivers (
      number INTEGER PRIMARY KEY CHECK (number BETWEEN 1 AND 100), email TEXT NOT NULL UNIQUE,
      name TEXT, source TEXT, assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    await pool.query(`CREATE TABLE IF NOT EXISTS driver_applications (
      id TEXT PRIMARY KEY, first_name TEXT, last_name TEXT, email TEXT NOT NULL, phone TEXT, vehicle TEXT,
      licence_last4 TEXT, city TEXT, availability JSONB, status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    await pool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS driver_bonus NUMERIC DEFAULT 0");
    await pool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS offered_at TIMESTAMPTZ");
    await pool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS priority_until TIMESTAMPTZ");
    await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS driver_active BOOLEAN"); // NULL = follow the cap
  } catch (err) { console.error("[FOUNDING] setup failed:", err.message); }
}

// Returns the founding number for this email (existing or newly assigned), or null if all are taken.
const claimFoundingSpot = async (email, name, source) => {
  const e = String(email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(e)) return null;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(1717)");
    const have = await client.query("SELECT number FROM founding_drivers WHERE LOWER(email) = $1", [e]);
    if (have.rows[0]) { await client.query("COMMIT"); return have.rows[0].number; }
    const used = await client.query("SELECT number FROM founding_drivers ORDER BY number");
    const taken = new Set(used.rows.map((r) => r.number));
    let next = null;
    for (let n = 1; n <= FOUNDING_DRIVER_SLOTS; n++) if (!taken.has(n)) { next = n; break; }
    if (next) await client.query("INSERT INTO founding_drivers (number, email, name, source) VALUES ($1, $2, $3, $4)", [next, e, name || null, source]);
    await client.query("COMMIT");
    if (next) console.log(`[FOUNDING] #${next} → ${e} (${source})`);
    return next;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("[FOUNDING] claim failed:", err.message);
    return null;
  } finally { client.release(); }
};
const foundingNumberForUser = async (userId) => {
  const r = await pool.query(
    "SELECT f.number FROM founding_drivers f JOIN users u ON LOWER(u.email) = LOWER(f.email) WHERE u.id::text = $1", [String(userId)]);
  return r.rows[0]?.number || null;
};
const foundingSettings = async (province = "BC") => {
  const region = await getRegion(province).catch(() => null);
  const d = region?.settings?.driver || {};
  return {
    priority_seconds: Number(d.founding_priority_seconds ?? FOUNDING_DEFAULTS.priority_seconds),
    bonus: Number(d.founding_bonus_per_delivery ?? FOUNDING_DEFAULTS.bonus),
    active_cap: Number(d.active_driver_cap ?? FOUNDING_DEFAULTS.active_cap),
  };
};

// Is this driver allowed to receive and accept jobs right now?
const driverStatus = async (userId) => {
  const fs = await foundingSettings();
  const r = await pool.query(
    `SELECT u.driver_active, f.number FROM users u LEFT JOIN founding_drivers f ON LOWER(f.email) = LOWER(u.email) WHERE u.id::text = $1`,
    [String(userId)]);
  const row = r.rows[0] || {};
  const n = row.number || null;
  const active = row.driver_active === true ? true : row.driver_active === false ? false : !!(n && n <= fs.active_cap);
  return { active, founding_number: n, active_cap: fs.active_cap, bonus: fs.bonus, priority_seconds: fs.priority_seconds };
};

app.get("/api/drivers/founding/spots", async (req, res) => {
  try {
    const r = await pool.query("SELECT COUNT(*)::int AS n FROM founding_drivers WHERE number <= $1", [FOUNDING_DRIVER_SLOTS]);
    const fs = await foundingSettings();
    res.json({ total: FOUNDING_DRIVER_SLOTS, taken: r.rows[0].n, left: Math.max(0, FOUNDING_DRIVER_SLOTS - r.rows[0].n), bonus_per_delivery: fs.bonus, priority_seconds: fs.priority_seconds, active_cap: fs.active_cap });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get("/api/drivers/me/founding", auth, async (req, res) => {
  try {
    const st = await driverStatus(req.user.id);
    const n = st.founding_number;
    res.json({ founding_number: n, total: FOUNDING_DRIVER_SLOTS, active: st.active, active_cap: st.active_cap,
      bonus_per_delivery: n ? st.bonus : 0, priority_seconds: n ? st.priority_seconds : 0 });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin: move a driver off the waitlist (or pause them) without touching the database by hand.
app.post("/api/admin/drivers/:id/active", requireRole("admin"), async (req, res) => {
  try {
    const active = req.body?.active === true ? true : req.body?.active === false ? false : null; // null = follow the cap again
    const r = await pool.query("UPDATE users SET driver_active = $2 WHERE id::text = $1 AND role = 'driver' RETURNING id, email", [String(req.params.id), active]);
    if (!r.rowCount) return res.status(404).json({ error: "Driver not found." });
    console.log(`[FOUNDING] ${r.rows[0].email} driver_active=${active} (by ${req.user.email})`);
    res.json({ ok: true, ...(await driverStatus(req.params.id)) });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Driver application from boufet.com/driver/signup (this route was missing: applications were lost).
app.post("/api/driver/apply", async (req, res) => {
  try {
    const b = req.body || {};
    const email = String(b.email || "").trim().toLowerCase();
    const first = String(b.firstName || "").trim().slice(0, 80), last = String(b.lastName || "").trim().slice(0, 80);
    if (!first || !EMAIL_RE.test(email)) return res.status(400).json({ error: "Please enter your name and a valid email." });
    const licence = String(b.license || "").replace(/\s/g, "");
    await pool.query(
      `INSERT INTO driver_applications (id, first_name, last_name, email, phone, vehicle, licence_last4, city, availability)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [uuidv4(), first, last, email, String(b.phone || "").slice(0, 40), String(b.vehicle || "").slice(0, 40),
       licence ? licence.slice(-4) : null, String(b.city || "").slice(0, 80), JSON.stringify(Array.isArray(b.availability) ? b.availability.slice(0, 20) : [])]);
    const number = await claimFoundingSpot(email, `${first} ${last}`.trim(), "application");
    const fs = await foundingSettings();
    const activeNow = !!(number && number <= fs.active_cap);
    sendEmail({
      to: process.env.OPS_EMAIL || "friendlyconcierge@protonmail.com",
      subject: `New driver application: ${first} ${last}${number ? ` — Founding Driver #${number}` : ""} (${activeNow ? "ACTIVE" : "waitlist"})`,
      html: `<h2>New Boufet driver application</h2>
        <p><b>${escapeHtml(first)} ${escapeHtml(last)}</b>${number ? ` — <b>Founding Driver #${number} of ${FOUNDING_DRIVER_SLOTS}</b>` : ""}</p>
        <p>Email: ${escapeHtml(email)}<br>Phone: ${escapeHtml(b.phone || "")}<br>Vehicle: ${escapeHtml(b.vehicle || "")}<br>City: ${escapeHtml(b.city || "")}<br>
        Availability: ${escapeHtml((Array.isArray(b.availability) ? b.availability : []).join(", "))}<br>Licence on file: ${licence ? "yes (last 4 kept)" : "no"}</p>`,
      text: `New driver application: ${first} ${last} <${email}> ${b.phone || ""}${number ? ` — Founding Driver #${number}` : ""}`,
    }).catch((err) => console.error("[DRIVER APPLY] email failed:", err.message));
    res.json({ success: true, founding_number: number, founding_total: FOUNDING_DRIVER_SLOTS, bonus_per_delivery: number ? fs.bonus : 0, active: activeNow, active_cap: fs.active_cap });
  } catch (err) {
    console.error("[DRIVER APPLY]", err.message);
    res.status(500).json({ error: "Could not submit your application. Please try again." });
  }
});

// Offer a ready job (no flooding): only ACTIVE drivers get offers; founding drivers among them see it
// first for a short window and see their bonus. Waitlisted drivers never get offers.
const offerJob = async (orderId, payload) => {
  activeOrders.set(orderId, payload);
  const fs = await foundingSettings(payload.province || "BC");
  const online = [...onlineDrivers.values()].filter((d) => d.driver_id && d.socket);
  if (!online.length) {
    await pool.query("UPDATE orders SET offered_at = NOW(), priority_until = NULL WHERE id = $1", [orderId]).catch(() => {});
    console.log(`[DISPATCH] ${orderId}: no drivers online`);
    return 0;
  }
  const r = await pool.query(
    `SELECT u.id::text AS id, f.number, u.driver_active FROM users u LEFT JOIN founding_drivers f ON LOWER(f.email) = LOWER(u.email)
     WHERE u.id::text = ANY($1)`, [online.map((d) => String(d.driver_id))]).catch(() => ({ rows: [] }));
  const info = new Map(r.rows.map((x) => [x.id, x]));
  const isActive = (id) => { const x = info.get(String(id)); if (!x) return false; if (x.driver_active === true) return true; if (x.driver_active === false) return false; return !!(x.number && x.number <= fs.active_cap); };
  const isFounding = (id) => !!info.get(String(id))?.number;
  const eligible = online.filter((d) => isActive(d.driver_id));
  const firsts = fs.priority_seconds > 0 ? eligible.filter((d) => isFounding(d.driver_id)) : [];
  const rest = eligible.filter((d) => !firsts.includes(d));
  const bonusPayload = { ...payload, founding_bonus: fs.bonus, total_pay: Math.round((Number(payload.total_pay || 0) + fs.bonus) * 100) / 100 };
  const sendTo = (d) => d.socket.emit("new_job", isFounding(d.driver_id) ? bonusPayload : payload);
  console.log(`[DISPATCH] ${orderId}: ${eligible.length} active of ${online.length} online (${firsts.length} founding first)`);
  if (!firsts.length) {
    await pool.query("UPDATE orders SET offered_at = NOW(), priority_until = NULL WHERE id = $1", [orderId]).catch(() => {});
    rest.forEach(sendTo);
    return eligible.length;
  }
  await pool.query(`UPDATE orders SET offered_at = NOW(), priority_until = NOW() + ($2 || ' seconds')::interval WHERE id = $1`, [orderId, String(fs.priority_seconds)]).catch(() => {});
  firsts.forEach((d) => d.socket.emit("new_job", { ...bonusPayload, priority: true }));
  if (rest.length) setTimeout(async () => {
    try {
      const o = (await pool.query("SELECT status, driver_id FROM orders WHERE id = $1", [orderId])).rows[0];
      if (!o || o.driver_id || !["ready", "ready_for_pickup"].includes(o.status)) return;
      rest.forEach((d) => d.socket.connected && sendTo(d));
    } catch (err) { console.error("[DISPATCH] open-to-all failed:", err.message); }
  }, fs.priority_seconds * 1000);
  return eligible.length;
};

// ==================== CANCELLATIONS ====================
// Who pays when an order is cancelled (shown to the customer before they confirm):
//   before the kitchen starts (unpaid / just paid, not yet accepted) → full refund
//   kitchen has started, no driver yet                              → food + fees + tax charged; tip refunded
//   a driver has accepted                                           → full amount charged, tip included
// When a driver had accepted, they're paid a share of the trip (25%; 50% for Founding and Platinum drivers),
// never less than the legal minimum for their engaged time, plus the full tip if the customer was charged it.
// Shares are settings: pricing_regions.settings.driver.cancel_share (0.25) and cancel_share_vip (0.5).
const cancellationTerms = (o) => {
  const total = Number(o.total || 0), tip = Number(o.tip || 0);
  if (o.driver_id && o.driver_accepted_at) return { stage: "after_driver_accepted", charge: round2(total), refund: 0, tip_charged: round2(tip) };
  if (["confirmed", "preparing", "ready", "ready_for_pickup"].includes(o.status))
    return { stage: "after_kitchen_started", charge: round2(total - tip), refund: round2(tip), tip_charged: 0 };
  return { stage: "before_kitchen_started", charge: 0, refund: round2(total), tip_charged: 0 };
};
const CANCEL_MESSAGES = {
  before_kitchen_started: "You'll get a full refund.",
  after_kitchen_started: "The restaurant has started your food, so the food, fees and tax are charged. Your tip is refunded.",
  after_driver_accepted: "A driver is already on the way, so the full order is charged. Your tip goes to the driver.",
};
async function ensureCancellationColumns() {
  for (const c of ["cancellation_stage TEXT", "cancellation_charge NUMERIC(12,2)", "refund_amount NUMERIC(12,2)", "tip_charged NUMERIC(12,2) NOT NULL DEFAULT 0",
    "cancelled_by TEXT", "cancellation_reason TEXT"]) await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS ${c}`);
}
const recordCancellation = async (orderId, user, reason) => {
  const o = (await pool.query("SELECT * FROM orders WHERE id = $1", [orderId])).rows[0];
  if (!o) return null;
  if (o.cancellation_stage) return { ...cancellationTerms(o), stage: o.cancellation_stage, charge: Number(o.cancellation_charge), refund: Number(o.refund_amount), tip_charged: Number(o.tip_charged) };
  const t = cancellationTerms(o);
  await pool.query(`UPDATE orders SET cancellation_stage = $2, cancellation_charge = $3, refund_amount = $4, tip_charged = $5,
      cancelled_by = $6, cancellation_reason = COALESCE($7, cancellation_reason) WHERE id = $1`,
    [orderId, t.stage, t.charge, t.refund, t.tip_charged, user ? `${user.role}:${user.id}` : null, reason ? String(reason).slice(0, 300) : null]);
  return t;
};
const driverCancelShare = async (driverId) => {
  const d = (await getRegion("BC").catch(() => null))?.settings?.driver || {};
  const base = Number(d.cancel_share ?? 0.25), vip = Number(d.cancel_share_vip ?? 0.5);
  const st = await driverStatus(driverId).catch(() => ({}));
  const tier = await evaluateDriverTier(driverId).catch(() => ({ tier: "green" }));
  return st.founding_number || tier.tier === "platinum" ? vip : base;
};
const loadOwnOrder = async (req) => {
  const o = (await pool.query("SELECT * FROM orders WHERE id = $1", [req.params.id])).rows[0];
  if (!o) return { err: [404, "Order not found."] };
  if (String(o.customer_id) !== String(req.user.id) && req.user.role !== "admin") return { err: [403, "Not your order."] };
  if (["delivered", "cancelled", "canceled", "refunded"].includes(o.status)) return { err: [409, `This order is already ${o.status}.`] };
  return { o };
};
// What would happen if the customer cancelled now (show this before they confirm).
app.get("/api/orders/:id/cancel-terms", auth, async (req, res) => {
  try {
    const { o, err } = await loadOwnOrder(req);
    if (err) return res.status(err[0]).json({ error: err[1] });
    const t = cancellationTerms(o);
    res.json({ ...t, message: CANCEL_MESSAGES[t.stage] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post("/api/orders/:id/cancel", auth, async (req, res) => {
  try {
    const { o, err } = await loadOwnOrder(req);
    if (err) return res.status(err[0]).json({ error: err[1] });
    const t = await recordCancellation(o.id, req.user, req.body?.reason || "Cancelled by customer");
    let settlement = null, driverPayPending = false;
    // Engaged time ends now, at the customer's cancellation, even if the driver reports it a little later.
    await pool.query("UPDATE orders SET status = 'cancelled', cancelled_at = COALESCE(cancelled_at, NOW()) WHERE id = $1", [o.id]);
    if (o.driver_id && o.driver_accepted_at) {
      try {
        settlement = await settleDriverOrder(pool, { orderId: o.id, status: "cancelled", perTripPolicyTopUp: runtime.perTripPolicyTopUp,
          cancellationShare: await driverCancelShare(o.driver_id) });
      } catch (e) {
        // The driver's app hasn't sent their distance/vehicle yet: they get paid when they report the cancellation
        // (POST /api/orders/:id/status {status:"cancelled", engaged_distance, distance_unit, transport_mode}).
        if (!["TRANSPORT_MODE_REQUIRED", "ENGAGED_DISTANCE_REQUIRED", "INVALID_PAY_INPUT"].includes(e.code)) throw e;
        driverPayPending = true;
      }
    }
    // Card capture/refund happens through Stripe once payments are live; the amounts are recorded on the order now.
    io.emit("order_update", { order_id: o.id, status: "cancelled", message: "Order cancelled by the customer" });
    if (o.driver_id) io.emit("job_cancelled", { order_id: o.id, driver_id: o.driver_id });
    res.json({ status: "cancelled", ...t, message: CANCEL_MESSAGES[t.stage], driver_settlement: settlement ? { total_pay_cents: settlement.calculation?.totalPayCents } : null, driver_pay_pending: driverPayPending });
  } catch (e) { res.status(e.status || 500).json({ error: e.message, code: e.code }); }
});

// ==================== DRIVER LEVELS (Green → Silver → Gold → Platinum) ====================
// Level = delivered orders in the last 90 days: Silver 25+, Gold 75+, Platinum 150+ (settings.driver.tier_thresholds).
// Going UP happens right away. Going DOWN is slow on purpose (gentler than DoorDash): at most ONE level every
// 30 days, and never below what the driver's recent work earns. Founding drivers are never below Gold.
// Platinum (like Founding) gets the bigger cancellation share.
const TIERS = ["green", "silver", "gold", "platinum"];
async function ensureDriverTierTable() {
  await pool.query(`CREATE TABLE IF NOT EXISTS driver_tiers (
    driver_id TEXT PRIMARY KEY, tier TEXT NOT NULL DEFAULT 'green', tier_changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deliveries_90d INTEGER NOT NULL DEFAULT 0, evaluated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
}
async function evaluateDriverTier(driverId) {
  const d = (await getRegion("BC").catch(() => null))?.settings?.driver || {};
  const th = { silver: 25, gold: 75, platinum: 150, ...(d.tier_thresholds || {}) };
  const n = (await pool.query(`SELECT COUNT(*)::int AS n FROM orders WHERE driver_id::text = $1 AND status = 'delivered'
      AND delivered_at > NOW() - INTERVAL '90 days'`, [String(driverId)])).rows[0].n;
  let earned = n >= th.platinum ? "platinum" : n >= th.gold ? "gold" : n >= th.silver ? "silver" : "green";
  const st = await driverStatus(driverId).catch(() => ({}));
  if (st.founding_number && TIERS.indexOf(earned) < TIERS.indexOf("gold")) earned = "gold";
  const cur = (await pool.query("SELECT tier, tier_changed_at FROM driver_tiers WHERE driver_id = $1", [String(driverId)])).rows[0];
  let tier = earned, changed = !cur || cur.tier !== earned;
  if (cur && TIERS.indexOf(earned) < TIERS.indexOf(cur.tier)) {
    const monthsSince = (Date.now() - new Date(cur.tier_changed_at).getTime()) / (30 * 86400000);
    tier = monthsSince >= 1 ? TIERS[Math.max(TIERS.indexOf(earned), TIERS.indexOf(cur.tier) - 1)] : cur.tier;
    changed = tier !== cur.tier;
  }
  await pool.query(`INSERT INTO driver_tiers (driver_id, tier, tier_changed_at, deliveries_90d, evaluated_at) VALUES ($1,$2,NOW(),$3,NOW())
    ON CONFLICT (driver_id) DO UPDATE SET tier = $2, deliveries_90d = $3, evaluated_at = NOW(),
      tier_changed_at = CASE WHEN $4 THEN NOW() ELSE driver_tiers.tier_changed_at END`, [String(driverId), tier, n, changed]);
  const next = TIERS[TIERS.indexOf(tier) + 1];
  return { tier, deliveries_90d: n, next_tier: next || null, deliveries_for_next: next ? Math.max(0, th[next] - n) : 0, founding: !!st.founding_number };
}
// ==================== DRIVER ACCOUNT (profile, vehicle, real stats) ====================
async function ensureDriverProfileTables() {
  await pool.query(`CREATE TABLE IF NOT EXISTS driver_vehicles (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    vehicle_type VARCHAR(20) NOT NULL DEFAULT 'car',
    make_model VARCHAR(80),
    colour VARCHAR(40),
    plate VARCHAR(20),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
}
const VEHICLE_TYPES = ["car", "ebike", "bike", "scooter", "motorcycle", "walk"];

app.get("/api/drivers/me/profile", auth, async (req, res) => {
  try {
    const u = (await pool.query("SELECT id, email, first_name, last_name, phone, created_at FROM users WHERE id = $1", [req.user.id])).rows[0];
    if (!u) return res.status(404).json({ error: "Account not found" });
    const v = (await pool.query("SELECT vehicle_type, make_model, colour, plate, updated_at FROM driver_vehicles WHERE user_id = $1", [req.user.id]).catch(() => ({ rows: [] }))).rows[0] || null;
    const st = (await pool.query(`SELECT
        COUNT(*) FILTER (WHERE status = 'delivered')::int AS delivered_total,
        COUNT(*) FILTER (WHERE status = 'delivered' AND delivered_at >= NOW() - INTERVAL '30 days')::int AS delivered_30d,
        COUNT(*) FILTER (WHERE status = 'cancelled' AND COALESCE(cancelled_at, created_at) >= NOW() - INTERVAL '30 days')::int AS cancelled_30d,
        MIN(delivered_at) AS first_delivery_at
      FROM orders WHERE driver_id = $1`, [req.user.id])).rows[0];
    const done30 = st.delivered_30d + st.cancelled_30d;
    res.json({
      id: u.id, email: u.email, first_name: u.first_name || "", last_name: u.last_name || "", phone: u.phone || "", member_since: u.created_at,
      vehicle: v,
      stats: { ...st, completion_rate_30d: done30 ? Math.round((st.delivered_30d / done30) * 100) : null, customer_rating: null },
    });
  } catch (e) { res.status(500).json({ error: "Could not load your account" }); }
});

app.put("/api/drivers/me/profile", auth, async (req, res) => {
  const clean = (v, max) => String(v ?? "").trim().slice(0, max);
  const first = clean(req.body?.first_name, 100), last = clean(req.body?.last_name, 100), phone = clean(req.body?.phone, 20);
  if (!first) return res.status(400).json({ error: "Add your first name" });
  if (phone && phone.replace(/\D/g, "").length < 10) return res.status(400).json({ error: "Check your phone number (10 digits)" });
  try {
    const r = await pool.query("UPDATE users SET first_name = $2, last_name = $3, phone = NULLIF($4, '') WHERE id = $1 RETURNING first_name, last_name, phone", [req.user.id, first, last, phone]);
    res.json({ ok: true, ...r.rows[0] });
  } catch (e) { res.status(500).json({ error: "Could not save. Try again." }); }
});

app.put("/api/drivers/me/vehicle", auth, async (req, res) => {
  const clean = (v, max) => String(v ?? "").trim().slice(0, max);
  const type = clean(req.body?.vehicle_type, 20).toLowerCase();
  if (!VEHICLE_TYPES.includes(type)) return res.status(400).json({ error: "Pick a vehicle type" });
  const needsPlate = ["car", "motorcycle"].includes(type);
  const plate = clean(req.body?.plate, 20).toUpperCase();
  if (needsPlate && !plate) return res.status(400).json({ error: "Add your licence plate" });
  try {
    const r = await pool.query(`INSERT INTO driver_vehicles (user_id, vehicle_type, make_model, colour, plate, updated_at)
      VALUES ($1,$2,NULLIF($3,''),NULLIF($4,''),NULLIF($5,''),NOW())
      ON CONFLICT (user_id) DO UPDATE SET vehicle_type = EXCLUDED.vehicle_type, make_model = EXCLUDED.make_model,
        colour = EXCLUDED.colour, plate = EXCLUDED.plate, updated_at = NOW()
      RETURNING vehicle_type, make_model, colour, plate, updated_at`,
      [req.user.id, type, clean(req.body?.make_model, 80), clean(req.body?.colour, 40), needsPlate ? plate : ""]);
    res.json({ ok: true, vehicle: r.rows[0] });
  } catch (e) { res.status(500).json({ error: "Could not save. Try again." }); }
});

app.get("/api/drivers/me/tier", auth, async (req, res) => {
  try { res.json(await evaluateDriverTier(req.user.id)); } catch (e) { res.status(500).json({ error: e.message }); }
});

// ==================== MONEY TRAIL (CTO + CGO) ====================
// Where every dollar went, for a period: what customers paid → tax (to government) → tips (to drivers) →
// restaurants → driver pay → card fees → Boufet's gross → sales commissions → monthly costs (Railway, Supabase,
// HostGator, …) → Boufet's net. Monthly costs are edited by an admin and every change is logged.
async function ensureKdsHelpTable() {
  await pool.query(`CREATE TABLE IF NOT EXISTS kds_help_requests (
    id UUID PRIMARY KEY,
    restaurant_id UUID REFERENCES restaurants(id) ON DELETE SET NULL,
    topic VARCHAR(100) NOT NULL,
    details TEXT,
    callback_phone VARCHAR(40) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'open',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMPTZ
  )`);
  await pool.query("ALTER TABLE kds_help_requests ADD COLUMN IF NOT EXISTS contact_email VARCHAR(255)");
  await pool.query("ALTER TABLE kds_help_requests ADD COLUMN IF NOT EXISTS lang VARCHAR(2)");
  await pool.query("ALTER TABLE kds_help_requests ADD COLUMN IF NOT EXISTS resolution TEXT");
  await pool.query("ALTER TABLE kds_help_requests ADD COLUMN IF NOT EXISTS resolved_by VARCHAR(20)");
  await pool.query("ALTER TABLE kds_help_requests ADD COLUMN IF NOT EXISTS escalated_at TIMESTAMPTZ");
  await pool.query("ALTER TABLE kds_help_requests ADD COLUMN IF NOT EXISTS checkin_sent_at TIMESTAMPTZ");
}

async function ensureKdsPinsTable() {
  await pool.query(`CREATE TABLE IF NOT EXISTS kds_pins (
    restaurant_id UUID PRIMARY KEY REFERENCES restaurants(id) ON DELETE CASCADE,
    pin_hash TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
}

async function ensureRestaurantApplicationsTable() {
  await pool.query(`CREATE TABLE IF NOT EXISTS restaurant_applications (
    id UUID PRIMARY KEY,
    restaurant_name VARCHAR(200) NOT NULL,
    owner_name VARCHAR(200) NOT NULL,
    email VARCHAR(200) NOT NULL,
    phone VARCHAR(50) NOT NULL,
    address TEXT NOT NULL,
    cuisine VARCHAR(100),
    avg_monthly_orders VARCHAR(40),
    message TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
}

async function ensureMoneyTables() {
  await pool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_fee_actual NUMERIC(12,2)");
  await pool.query(`CREATE TABLE IF NOT EXISTS operating_costs (
    id SERIAL PRIMARY KEY, name TEXT NOT NULL UNIQUE, category TEXT NOT NULL DEFAULT 'software', monthly_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'CAD' CHECK (currency IN ('CAD','USD')), active BOOLEAN NOT NULL DEFAULT TRUE, notes TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_by TEXT)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS operating_cost_changes (
    id BIGSERIAL PRIMARY KEY, cost_name TEXT NOT NULL, change JSONB NOT NULL, changed_by TEXT, changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await pool.query("CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("INSERT INTO app_settings (key, value) VALUES ('fx_usd_cad', '1.38') ON CONFLICT (key) DO NOTHING");
  for (const [name, cat, amt, cur, note] of [
    ["Railway (servers + database)", "hosting", 5, "USD", "Hobby plan, from the Railway bill (Dec 2026: $5/month, usage included)."],
    ["Supabase", "hosting", 25, "USD", "Pro plan $25 US/month (J, Dec 16 2026)."],
    ["HostGator", "hosting", 37, "CAD", "$37/month (J, Dec 16 2026) — confirm the currency on the HostGator bill."],
    ["Claude", "software", 30, "CAD", "About $30 CAD/month (J, Dec 16 2026)."],
    ["Kimi", "software", 60, "CAD", "$60 CAD/month (J, Dec 16 2026)."],
  ]) await pool.query(`INSERT INTO operating_costs (name, category, monthly_amount, currency, notes) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (name) DO NOTHING`, [name, cat, amt, cur, note]);
}
const periodRange = (q) => {
  const today = vanToday();
  const startOf = (ymd) => new Date(`${ymd}T00:00:00-07:00`); // Vancouver is UTC-7 year-round from March 2026
  const addD = (ymd, n) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const p = String(q.period || "month");
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(q.from || "")) && /^\d{4}-\d{2}-\d{2}$/.test(String(q.to || ""))) return { label: `${q.from} to ${q.to}`, from: startOf(q.from), to: startOf(addD(q.to, 1)) };
  if (p === "today") return { label: "Today", from: startOf(today), to: startOf(addD(today, 1)) };
  if (p === "week") return { label: "Last 7 days", from: startOf(addD(today, -6)), to: startOf(addD(today, 1)) };
  if (p === "last_month") { const m = today.slice(0, 7); const first = `${m}-01`; const prev = addD(first, -1).slice(0, 7); return { label: `Month of ${prev}`, from: startOf(`${prev}-01`), to: startOf(first) }; }
  return { label: "This month so far", from: startOf(`${today.slice(0, 7)}-01`), to: startOf(addD(today, 1)) };
};
const vanToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Vancouver" });
app.get("/api/admin/money-trail", requireRole("cgo"), async (req, res) => {
  try {
    const { label, from, to } = periodRange(req.query);
    const orders = (await pool.query(`
      SELECT o.id, o.status, o.created_at, o.delivered_at, o.cancelled_at, o.total, o.subtotal, o.tax, o.tip, o.commission_amount,
             o.driver_total, o.fee_breakdown, o.payment_fee_actual, o.cancellation_stage, o.cancellation_charge, o.tip_charged,
             r.name AS restaurant, a.calculation
      FROM orders o LEFT JOIN restaurants r ON r.id = o.restaurant_id LEFT JOIN driver_pay_assignments a ON a.order_id = o.id
      WHERE (o.status = 'delivered' AND o.delivered_at >= $1 AND o.delivered_at < $2)
         OR (o.status = 'cancelled' AND COALESCE(o.cancellation_charge, 0) > 0 AND o.cancelled_at >= $1 AND o.cancelled_at < $2)
      ORDER BY COALESCE(o.delivered_at, o.cancelled_at) DESC`, [from, to])).rows;
    const n = (v) => Number(v || 0);
    const T = { customers_paid: 0, tax: 0, tax_by_kind: {}, tips_to_drivers: 0, restaurants: 0, driver_pay: 0, card_fees: 0, card_fees_estimated: 0 };
    const detail = orders.map((o) => {
      const delivered = o.status === "delivered";
      const paid = delivered ? n(o.total) : n(o.cancellation_charge);
      const tax = delivered || o.cancellation_stage !== "before_kitchen_started" ? n(o.tax) : 0;
      const tip = delivered ? n(o.tip) : n(o.tip_charged);
      const restaurant = delivered || o.cancellation_stage ? Math.max(0, n(o.subtotal) - n(o.commission_amount)) : 0;
      const calc = o.calculation || null;
      const driver = calc ? Math.max(0, (n(calc.totalPayCents) - n(calc.tipCents)) / 100) : delivered ? Math.max(0, n(o.driver_total) - n(o.tip)) : 0;
      const feeKnown = o.payment_fee_actual !== null && o.payment_fee_actual !== undefined;
      const card = feeKnown ? n(o.payment_fee_actual) : paid > 0 ? round2(paid * 0.029 + 0.3) : 0;
      T.customers_paid += paid; T.tax += tax; T.tips_to_drivers += tip; T.restaurants += restaurant; T.driver_pay += driver; T.card_fees += card;
      if (!feeKnown && card) T.card_fees_estimated += card;
      for (const l of (o.fee_breakdown?.lines || [])) if (l.kind === "tax" && (delivered || o.cancellation_stage !== "before_kitchen_started")) T.tax_by_kind[l.label] = round2((T.tax_by_kind[l.label] || 0) + n(l.amount));
      const boufet = round2(paid - tax - tip - restaurant - driver - card);
      return { order_id: o.id, when: o.delivered_at || o.cancelled_at, restaurant_name: o.restaurant, status: delivered ? "delivered" : `cancelled (${o.cancellation_stage})`,
        customer_paid: round2(paid), tax: round2(tax), tip_to_driver: round2(tip), restaurant_payout: round2(restaurant), driver_pay: round2(driver), card_fee: round2(card), card_fee_estimated: !feeKnown, boufet_gross: boufet };
    });
    const gross = round2(T.customers_paid - T.tax - T.tips_to_drivers - T.restaurants - T.driver_pay - T.card_fees);
    // Sales commissions earned in this period (same rules as the commission statement).
    const sales = (await pool.query(`
      SELECT COALESCE(s.display_name, u.email) AS rep, p.name AS restaurant, COALESCE(s.flat_bonus,150) AS flat_bonus, COALESCE(s.commission_pct,10) AS pct,
             COALESCE(s.commission_months,12) AS months, f.first_order_at,
             COALESCE((SELECT SUM(o.commission_amount) FROM orders o WHERE o.restaurant_id::text = p.restaurant_id AND o.status = 'delivered'
                       AND o.delivered_at >= $1 AND o.delivered_at < $2 AND o.delivered_at < f.first_order_at + make_interval(months => COALESCE(s.commission_months,12))),0) AS period_commission
      FROM biz_prospects p LEFT JOIN sales_reps s ON s.user_id = p.signed_by LEFT JOIN users u ON u.id::text = p.signed_by
      LEFT JOIN LATERAL (SELECT MIN(o.delivered_at) AS first_order_at FROM orders o WHERE o.restaurant_id::text = p.restaurant_id AND o.status = 'delivered') f ON TRUE
      WHERE p.signed_by IS NOT NULL AND p.restaurant_id IS NOT NULL AND NOT p.archived`, [from, to]).catch(() => ({ rows: [] }))).rows;
    const salesLines = sales.map((x) => {
      const bonus = x.first_order_at && new Date(x.first_order_at) >= from && new Date(x.first_order_at) < to ? n(x.flat_bonus) : 0;
      const com = round2(n(x.period_commission) * n(x.pct) / 100);
      return { rep: x.rep, restaurant: x.restaurant, bonus, commission: com, total: round2(bonus + com) };
    }).filter((x) => x.total > 0);
    const salesTotal = round2(salesLines.reduce((a, x) => a + x.total, 0));
    // Monthly costs, prorated to the period by days, converted to CAD.
    const fx = n((await pool.query("SELECT value FROM app_settings WHERE key = 'fx_usd_cad'")).rows[0]?.value || 1.38);
    const days = Math.max(1, (Math.min(to.getTime(), Date.now()) - from.getTime()) / 86400000);
    const costs = (await pool.query("SELECT name, category, monthly_amount, currency, notes, updated_at FROM operating_costs WHERE active ORDER BY name")).rows.map((c) => {
      const monthlyCad = round2(n(c.monthly_amount) * (c.currency === "USD" ? fx : 1));
      return { name: c.name, category: c.category, monthly: n(c.monthly_amount), currency: c.currency, monthly_cad: monthlyCad,
        this_period_cad: round2(monthlyCad * days / 30.4375), needs_amount: n(c.monthly_amount) === 0, notes: c.notes, updated_at: c.updated_at };
    });
    const costsTotal = round2(costs.reduce((a, c) => a + c.this_period_cad, 0));
    const net = round2(gross - salesTotal - costsTotal);
    const r2 = round2;
    res.json({
      period: label, from, to, orders: detail.length, fx_usd_cad: fx,
      trail: [
        { step: "Customers paid", amount: r2(T.customers_paid), note: "Delivered orders plus what late cancellations were charged." },
        { step: "Tax collected (goes to the government)", amount: -r2(T.tax), breakdown: T.tax_by_kind, note: "GST/PST/HST collected on orders. Not Boufet's money." },
        { step: "Tips (100% to drivers)", amount: -r2(T.tips_to_drivers) },
        { step: "Restaurants (food minus Boufet's commission)", amount: -r2(T.restaurants) },
        { step: "Driver pay (not counting tips)", amount: -r2(T.driver_pay), note: "Trip pay, peak and founding bonuses, legal and policy top-ups, distance allowance." },
        { step: "Card processing fees", amount: -r2(T.card_fees), note: T.card_fees_estimated ? `$${r2(T.card_fees_estimated)} is estimated at 2.9% + $0.30 until real Stripe fees are recorded.` : "" },
        { step: "= Boufet gross (before running costs)", amount: gross, subtotal: true },
        { step: "Sales commissions", amount: -salesTotal, lines: salesLines },
        { step: "Monthly running costs (share for this period)", amount: -costsTotal, lines: costs.map((c) => ({ name: c.name, amount: c.this_period_cad, monthly: `${c.monthly} ${c.currency}/month`, needs_amount: c.needs_amount })) },
        { step: "= Boufet net", amount: net, subtotal: true },
      ],
      warnings: [
        ...(costs.some((c) => c.needs_amount) ? [`Monthly amounts missing for: ${costs.filter((c) => c.needs_amount).map((c) => c.name).join(", ")}.`] : []),
        ...(T.card_fees_estimated ? ["Card fees are partly estimated."] : []),
        "GST Boufet pays on its own costs can be claimed back once registered; not shown here. Ask the accountant.",
      ],
      per_order: detail.slice(0, 200),
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});
app.get("/api/admin/operating-costs", requireRole("cgo"), async (req, res) => {
  try {
    const costs = (await pool.query("SELECT * FROM operating_costs ORDER BY active DESC, name")).rows;
    const changes = (await pool.query("SELECT * FROM operating_cost_changes ORDER BY changed_at DESC LIMIT 50")).rows;
    const fx = (await pool.query("SELECT value FROM app_settings WHERE key = 'fx_usd_cad'")).rows[0]?.value;
    res.json({ costs, changes, fx_usd_cad: Number(fx || 1.38) });
  } catch (err) { res.status(500).json({ error: err.message }); }
});
app.post("/api/admin/operating-costs", requireRole("admin"), async (req, res) => {
  try {
    const b = req.body || {};
    const name = String(b.name || "").trim().slice(0, 80);
    if (!name) return res.status(400).json({ error: "Name is required." });
    const amount = Number(b.monthly_amount);
    if (!Number.isFinite(amount) || amount < 0 || amount > 100000) return res.status(400).json({ error: "Monthly amount must be a number from 0 to 100,000." });
    const currency = b.currency === "USD" ? "USD" : "CAD";
    const before = (await pool.query("SELECT monthly_amount, currency, active FROM operating_costs WHERE name = $1", [name])).rows[0] || null;
    await pool.query(`INSERT INTO operating_costs (name, category, monthly_amount, currency, active, notes, updated_at, updated_by) VALUES ($1,$2,$3,$4,$5,$6,NOW(),$7)
      ON CONFLICT (name) DO UPDATE SET category = $2, monthly_amount = $3, currency = $4, active = $5, notes = COALESCE($6, operating_costs.notes), updated_at = NOW(), updated_by = $7`,
      [name, String(b.category || "software").slice(0, 40), round2(amount), currency, b.active !== false, b.notes ? String(b.notes).slice(0, 300) : null, req.user.email]);
    await pool.query("INSERT INTO operating_cost_changes (cost_name, change, changed_by) VALUES ($1,$2,$3)",
      [name, JSON.stringify({ from: before, to: { monthly_amount: round2(amount), currency, active: b.active !== false } }), req.user.email]);
    if (Number.isFinite(Number(b.fx_usd_cad)) && Number(b.fx_usd_cad) > 0.5 && Number(b.fx_usd_cad) < 3)
      await pool.query("UPDATE app_settings SET value = $1, updated_at = NOW() WHERE key = 'fx_usd_cad'", [String(Number(b.fx_usd_cad))]);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== IVRS ====================
initIvrs(app);

// ==================== START ====================
const PORT = process.env.PORT || 3001;

// ============================================
// DRIVER SHIFT TIMER - BC Regulations
// ============================================

// Boufet's operational shift policy is not a provincial wage rule. Pay rates and distance
// allowances come only from approved pay_rule_versions; unknown jurisdictions never inherit BC.
const BOUFET_SHIFT_POLICY = Object.freeze({ maxHours: 12, breakAfterHours: 8, resetHours: 6 });

function getShiftLimits(province) {
  if (!/^[A-Z]{2,3}$/.test(String(province || "").toUpperCase())) {
    const error = new Error("A specific province is required; no default provincial pay rule is applied.");
    error.code = "JURISDICTION_REVIEW_REQUIRED";
    error.status = 422;
    throw error;
  }
  return BOUFET_SHIFT_POLICY;
}

// Auto-create driver_shifts table on startup
const createDriverShiftsTable = async () => {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS driver_shifts (
        id SERIAL PRIMARY KEY,
        driver_id VARCHAR(36) NOT NULL,
        province VARCHAR(10) NOT NULL DEFAULT 'BC',
        started_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
        ended_at TIMESTAMP WITH TIME ZONE,
        last_heartbeat TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        active_minutes INTEGER NOT NULL DEFAULT 0,
        status VARCHAR(20) NOT NULL DEFAULT 'active',
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      )
    `);
    console.log('[DB] driver_shifts table ready');
  } catch (err) {
    console.error('[DB] Failed to create driver_shifts table:', err.message);
    throw err;
  }
};

// Email-verification columns on users (safe to run every startup)
const ensureUserVerificationColumns = async () => {
  try {
    await pool.query(`ALTER TABLE users
      ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS email_verify_token VARCHAR(64),
      ADD COLUMN IF NOT EXISTS email_verify_sent_at TIMESTAMP,
      ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMP,
      ADD COLUMN IF NOT EXISTS password_reset_hash VARCHAR(64),
      ADD COLUMN IF NOT EXISTS password_reset_expires TIMESTAMP,
      ADD COLUMN IF NOT EXISTS password_reset_sent_at TIMESTAMP`);
    console.log("[DB] users email-verification columns ready");
  } catch (err) {
    console.error("[DB] Failed to add email-verification columns:", err.message);
    throw err;
  }
};

// Driver pay = base + 100% of tips (BC rule). Earlier orders stored only 40% of the tip;
// this corrects driver_total and the platform net on any row that still has the old split.
const fixDriverTipShare = async () => {
  try {
    const r = await pool.query(`
      UPDATE orders
         SET driver_total = COALESCE(driver_base_pay,0) + COALESCE(tip,0),
             biteful_net  = COALESCE(total,0) - (COALESCE(subtotal,0) - COALESCE(commission_amount,0)) - (COALESCE(driver_base_pay,0) + COALESCE(tip,0)) - COALESCE(tax,0)
       WHERE driver_base_pay IS NOT NULL
         AND (driver_total IS DISTINCT FROM COALESCE(driver_base_pay,0) + COALESCE(tip,0)
          OR ROUND(biteful_net::numeric, 2) IS DISTINCT FROM ROUND((COALESCE(total,0) - (COALESCE(subtotal,0) - COALESCE(commission_amount,0)) - (COALESCE(driver_base_pay,0) + COALESCE(tip,0)) - COALESCE(tax,0))::numeric, 2))`);
    if (r.rowCount) console.log(`[PAY] corrected driver pay (100% tips) and Boufet net on ${r.rowCount} orders`);
  } catch (err) { console.error("[PAY] tip-share correction failed:", err.message); throw err; }
};

// GET /api/driver/shift-status
app.get('/api/driver/shift-status', auth, async (req, res) => {
  try {
    const driverId = req.user.id;
    const province = String(req.query.province || "").toUpperCase();
    const limits = getShiftLimits(province);

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const result = await pool.query(
      `SELECT * FROM driver_shifts WHERE driver_id = $1 AND started_at >= $2 ORDER BY started_at DESC LIMIT 1`,
      [driverId, todayStart]
    );
    const shift = result.rows[0];

    if (!shift) {
      return res.json({ status: 'ready', canStart: true, canContinue: true, message: 'Ready to start your shift', timeRemaining: limits.maxHours * 60, activeMinutes: 0, breakNeeded: false, province, limits });
    }

    if (shift.status === 'forced_break' || shift.status === 'max_reached') {
      const endedAt = new Date(shift.ended_at || shift.started_at);
      const resetTime = new Date(endedAt.getTime() + limits.resetHours * 3600000);
      const minsUntilReset = Math.max(0, Math.floor((resetTime - Date.now()) / 60000));
      return res.json({ status: minsUntilReset > 0 ? 'forced_break' : 'ready', canStart: minsUntilReset <= 0, canContinue: minsUntilReset <= 0, message: minsUntilReset > 0 ? `Daily limit reached. Wait ${Math.floor(minsUntilReset/60)}h ${minsUntilReset%60}m` : 'Ready to start a new shift', timeRemaining: 0, activeMinutes: shift.active_minutes || 0, breakNeeded: false, minutesUntilReset: minsUntilReset, province, limits });
    }

    const activeMinutes = shift.active_minutes || 0;
    const remainingMinutes = Math.max(0, (limits.maxHours * 60) - activeMinutes);
    const breakNeeded = activeMinutes >= (limits.breakAfterHours * 60);

    if (remainingMinutes <= 0 && shift.status === 'active') {
      await pool.query(`UPDATE driver_shifts SET status = 'max_reached', ended_at = NOW() WHERE id = $1`, [shift.id]);
      return res.json({ status: 'max_reached', canStart: false, canContinue: false, message: '12-hour daily limit reached', timeRemaining: 0, activeMinutes, breakNeeded: true, minutesUntilReset: limits.resetHours * 60, province, limits });
    }

    res.json({ status: shift.status, canStart: true, canContinue: !breakNeeded, message: breakNeeded ? 'You have been active for 8+ hours. Consider taking a break.' : shift.status === 'active' ? 'Shift active' : 'Shift paused', timeRemaining: remainingMinutes, activeMinutes, breakNeeded, province, limits });
  } catch (err) {
    console.error('[SHIFT STATUS]', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/driver/shift-start
app.post('/api/driver/shift-start', auth, async (req, res) => {
  try {
    const driverId = req.user.id;
    const province = String(req.body.province || "").toUpperCase();
    const limits = getShiftLimits(province);

    const existing = await pool.query(`SELECT * FROM driver_shifts WHERE driver_id = $1 AND status = 'active'`, [driverId]);
    if (existing.rows.length > 0) return res.status(400).json({ error: 'Shift already active' });

    const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
    const todayShifts = await pool.query(`SELECT COALESCE(SUM(active_minutes), 0) as total FROM driver_shifts WHERE driver_id = $1 AND started_at >= $2`, [driverId, todayStart]);
    const totalMinutes = parseInt(todayShifts.rows[0].total) || 0;
    if (totalMinutes >= limits.maxHours * 60) return res.status(400).json({ error: 'Daily shift limit reached' });

    const result = await pool.query(`INSERT INTO driver_shifts (driver_id, province, status, started_at, last_heartbeat) VALUES ($1, $2, 'active', NOW(), NOW()) RETURNING *`, [driverId, province]);
    res.json({ success: true, shift: result.rows[0], message: 'Shift started. Drive safe!', timeRemaining: (limits.maxHours * 60) - totalMinutes });
  } catch (err) {
    console.error('[SHIFT START]', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/driver/shift-end
app.post('/api/driver/shift-end', auth, async (req, res) => {
  try {
    const driverId = req.user.id;
    const result = await pool.query(`UPDATE driver_shifts SET status = 'ended', ended_at = NOW(), active_minutes = COALESCE(active_minutes, 0) + EXTRACT(EPOCH FROM (NOW() - last_heartbeat)) / 60 WHERE driver_id = $1 AND status = 'active' RETURNING *`, [driverId]);
    if (result.rows.length === 0) return res.status(400).json({ error: 'No active shift found' });
    res.json({ success: true, shift: result.rows[0], message: 'Shift ended. Great work!' });
  } catch (err) {
    console.error('[SHIFT END]', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/driver/shift-heartbeat
app.post('/api/driver/shift-heartbeat', auth, async (req, res) => {
  try {
    const driverId = req.user.id;
    const province = String(req.body.province || "").toUpperCase();
    const limits = getShiftLimits(province);

    const result = await pool.query(`SELECT * FROM driver_shifts WHERE driver_id = $1 AND status = 'active'`, [driverId]);
    const shift = result.rows[0];
    if (!shift) return res.status(404).json({ error: 'No active shift' });

    const now = new Date();
    const lastBeat = new Date(shift.last_heartbeat);
    const minutesSinceHeartbeat = Math.floor((now - lastBeat) / 60000);
    const cappedMinutes = Math.min(minutesSinceHeartbeat, 2);
    const newActiveMinutes = (shift.active_minutes || 0) + cappedMinutes;

    if (newActiveMinutes >= limits.maxHours * 60) {
      await pool.query(`UPDATE driver_shifts SET status = 'max_reached', ended_at = NOW(), active_minutes = $2, last_heartbeat = NOW() WHERE id = $1`, [shift.id, limits.maxHours * 60]);
      return res.json({ canContinue: false, status: 'max_reached', activeMinutes: limits.maxHours * 60, message: '12-hour limit reached. Shift auto-ended.' });
    }

    const breakNeeded = newActiveMinutes >= limits.breakAfterHours * 60;
    if (breakNeeded && shift.status !== 'break_required') {
      await pool.query(`UPDATE driver_shifts SET status = 'break_required' WHERE id = $1`, [shift.id]);
    }

    await pool.query(`UPDATE driver_shifts SET last_heartbeat = NOW(), active_minutes = $2 WHERE id = $1`, [shift.id, newActiveMinutes]);
    const remainingMinutes = (limits.maxHours * 60) - newActiveMinutes;

    res.json({ canContinue: !breakNeeded, status: breakNeeded ? 'break_required' : 'active', activeMinutes: newActiveMinutes, timeRemaining: remainingMinutes, breakNeeded, message: breakNeeded ? '8+ hours active. Take a break!' : 'Heartbeat OK' });
  } catch (err) {
    console.error('[SHIFT HEARTBEAT]', err);
    res.status(500).json({ error: 'Server error' });
  }
});



// ════════════════════════════════════════════════════════════
// DRIVER SOCKET & REST ENDPOINTS — Added May 2026
// ════════════════════════════════════════════════════════════

const onlineDrivers = new Map();
const activeOrders = new Map();

io.on('connection', (socket) => {
  console.log('Socket connected:', socket.id);

  socket.on('driver_online', (data) => {
    const { driver_id, vehicle_type, lat, lng } = data || {};
    onlineDrivers.set(socket.id, { driver_id, vehicle_type, lat, lng, socket });
    console.log('Driver ' + driver_id + ' online. Total: ' + onlineDrivers.size);
    socket.join('drivers_online');
  });

  socket.on('driver_location', async (coords) => {
    const driver = onlineDrivers.get(socket.id);
    if (!driver) return;
    const lat = Number(coords?.lat), lng = Number(coords?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    driver.lat = lat; driver.lng = lng;
    // Send the driver's live position to the customer of their active order (at most every 4 seconds)
    const now = Date.now();
    if (driver.lastSent && now - driver.lastSent < 4000) return;
    driver.lastSent = now;
    try {
      const r = await pool.query(
        "UPDATE orders SET driver_lat = $1, driver_lng = $2 WHERE driver_id = $3 AND status IN ('driver_assigned','driver_at_restaurant','picked_up','out_for_delivery','arrived') RETURNING id, restaurant_id, status",
        [lat, lng, driver.driver_id]
      );
      for (const row of r.rows) {
        io.to("order:" + row.id).emit("driver_location", { order_id: row.id, lat, lng });
        // The kitchen sees the driver coming until pickup, so food is ready on time.
        if (['driver_assigned', 'driver_at_restaurant'].includes(row.status)) {
          io.to("restaurant:" + row.restaurant_id).emit("driver_location", { order_id: row.id, lat, lng });
        }
      }
    } catch (e) {
      // driver_id may not be a user UUID (signed-out driver); skip
    }
  });

  socket.on('disconnect', () => {
    onlineDrivers.delete(socket.id);
    console.log('Socket ' + socket.id + ' disconnected. Drivers left: ' + onlineDrivers.size);
  });
});

app.post('/api/orders/:id/ready-for-pickup', driverOrKds, async (req, res) => {
  try {
    const orderId = req.params.id;
    if (!(await kdsMayActOn(req, res, orderId))) return;
    const orderResult = await pool.query('SELECT * FROM orders WHERE id = $1', [orderId]);
    const order = orderResult.rows[0];
    if (!order) return res.status(404).json({ error: 'Order not found' });
    await requireOrderPayRule(pool, order, new Date());

    await pool.query('UPDATE orders SET status = $1 WHERE id = $2', ['ready', orderId]);
    io.emit('order_update', { order_id: orderId, status: 'ready', message: 'Ready for Pickup' });

    let driverOfferSuppressed = false;
    let offeredTo = 0;
    if (order.order_type === 'delivery' || !order.order_type) {
      if (runtime.externalSideEffects) {
        assertExternalSideEffectAllowed(runtime, { user: { id: order.customer_id } });
        const jobPayload = jobPayloadFor((await loadJobOrder(orderId)) || order);
        offeredTo = await offerJob(orderId, jobPayload);
      } else {
        driverOfferSuppressed = true;
        console.log(`[DRIVER OFFER SUPPRESSED] ${runtime.appEnv} order ${orderId}`);
      }
    }

    res.json({ success: true, status: 'ready', drivers_notified: driverOfferSuppressed ? 0 : offeredTo, driver_offer_suppressed: driverOfferSuppressed });
  } catch (err) {
    console.error('ready-for-pickup error:', err);
    res.status(err.status || 500).json({ error: err.message, code: err.code });
  }
});

// (The second, unreachable driver-accept route was removed; the one above handles it.)

// Driver arrived at restaurant
app.post('/api/orders/:id/driver-arrived-restaurant', driverOrKds, async (req, res) => {
  try {
    const orderId = req.params.id;
    const driverName = req.body.driver_name || 'Boufet Driver';
    await pool.query(
      "UPDATE orders SET status = 'driver_at_restaurant' WHERE id = $1",
      [orderId]
    );
    io.emit('order_update', {
      order_id: orderId,
      status: 'driver_at_restaurant',
      driver_name: driverName,
      message: 'Driver is at the restaurant waiting for order'
    });
    res.json({ success: true, status: 'driver_at_restaurant' });
  } catch (err) {
    console.error('driver-arrived-restaurant error:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/orders/:id/driver-decline', driverOnly, async (req, res) => {
  try {
    const orderId = req.params.id;
    const { driver_id, declined_at } = req.body;
    console.log('Driver ' + driver_id + ' declined ' + orderId + ' at ' + declined_at);
    
    const orderResult = await pool.query('SELECT status FROM orders WHERE id = $1', [orderId]);
    const order = orderResult.rows[0];
    if (order && order.status === 'ready' && activeOrders.has(orderId)) {
      setTimeout(() => {
        io.to('drivers_online').emit('job_reassigned', activeOrders.get(orderId));
        console.log('Reassigned order ' + orderId);
      }, 5000);
    }
    res.json({ success: true });
  } catch (err) {
    console.error('driver-decline error:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/orders/:id/status', async (req, res) => {
  try {
    const orderId = req.params.id;
    const { status, picked_up_at, wait_minutes, wait_fee } = req.body;
    let settlement = null;
    if (status === 'delivered' || status === 'cancelled') {
      settlement = await settleDriverOrder(pool, {
        orderId,
        status,
        engagedDistance: req.body.engaged_distance,
        distanceUnit: req.body.distance_unit,
        transportMode: req.body.transport_mode,
        perTripPolicyTopUp: runtime.perTripPolicyTopUp,
      });
    } else {
      await pool.query('UPDATE orders SET status = $1 WHERE id = $2', [status, orderId]);
    }

    if (picked_up_at) {
      await pool.query('UPDATE orders SET picked_up_at = $1, wait_minutes = $2, wait_fee = $3 WHERE id = $4',
        [picked_up_at, wait_minutes || 0, wait_fee || 0, orderId]);
    }

    const msgMap = { 'out_for_delivery': 'Out for delivery', 'delivered': 'Delivered!' };
    io.emit('order_update', { order_id: orderId, status, message: msgMap[status] || status, wait_fee: wait_fee || 0 });
    
    if (status === 'delivered') {
      const revResult = await pool.query('SELECT total FROM orders WHERE id = $1', [orderId]);
      io.emit('dashboard_update', { type: 'order_status_change', order_id: orderId, status, revenue: revResult.rows[0]?.total || 0 });
      io.to("cgo").emit("status_change", { order_id: orderId, status, revenue: revResult.rows[0]?.total || 0 });
    }

    res.json({ success: true, status, settlement });
  } catch (err) {
    console.error('status update error:', err);
    res.status(err.status || 500).json({ error: err.message, code: err.code });
  }
});


// The listener starts only after database identity verification and any explicitly enabled jobs.

// ==================== SEED RESTAURANTS ====================
app.post("/api/seed-restaurants", async (req, res) => {
  const { secret } = req.body;
  if (secret !== "BoufetSeed2026!") return res.status(401).json({ error: "Unauthorized" });
  const restaurants = [
    { name: "Cuba Street Food", slug: "cuba-street-food", cuisine: "Cuban/Latin", address: "Vancouver, BC", description: "Authentic Cuban street food", commission_rate: 20, delivery_time: "25-35 min", is_active: true, is_open: true, rating: 4.8, image_url: "https://images.unsplash.com/photo-1555396273-367ea4eb4db5?w=800" },
    { name: "Burger Vault", slug: "burger-vault", cuisine: "American", address: "Yaletown, Vancouver", description: "Smash burgers and craft shakes", commission_rate: 20, delivery_time: "20-30 min", is_active: true, is_open: true, rating: 4.7, image_url: "https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=800" },
    { name: "Papa Johns", slug: "papa-johns", cuisine: "Pizza", address: "Near UBC, Vancouver", description: "Fresh pizza delivered hot", commission_rate: 20, delivery_time: "30-40 min", is_active: true, is_open: true, rating: 4.3, image_url: "https://images.unsplash.com/photo-1565299624946-b28f40a0ae38?w=800" },
    { name: "Smoke2Snack", slug: "smoke2snack", cuisine: "Vape & Convenience", address: "Olympic Village, Vancouver", description: "Vape and snacks delivered fast", commission_rate: 20, delivery_time: "15-25 min", is_active: true, is_open: true, rating: 4.5, image_url: "https://images.unsplash.com/photo-1601924994987-69e26d50dc26?w=800" },
    { name: "Blue Water Cafe", slug: "blue-water-cafe", cuisine: "Seafood", address: "1095 Hamilton St, Yaletown", description: "Premium seafood in Yaletown", commission_rate: 20, delivery_time: "30-45 min", is_active: true, is_open: true, rating: 4.9, image_url: "https://images.unsplash.com/photo-1559339352-11d035aa65de?w=800" },
  ];
  const results = [];
  for (const r of restaurants) {
    try {
      const existing = await pool.query("SELECT id FROM restaurants WHERE name = $1", [r.name]);
      if (existing.rows.length > 0) { results.push({ name: r.name, status: "exists" }); continue; }
        await pool.query("INSERT INTO restaurants (id, name, cuisine, address, commission_rate, is_active, is_open, image_url, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())", [uuidv4(), r.name, r.cuisine, r.address, r.commission_rate, r.is_active, r.is_open, r.image_url]);
      results.push({ name: r.name, status: "created" });
    } catch(err) { results.push({ name: r.name, status: "error", error: err.message }); }
  }
  res.json({ results });
});

// ==================== SEED RESTAURANTS ====================
app.post("/api/seed-restaurants", async (req, res) => {
  const { secret } = req.body;
  if (secret !== "BoufetSeed2026!") return res.status(401).json({ error: "Unauthorized" });
  const restaurants = [
    { name: "Cuba Street Food", slug: "cuba-street-food", cuisine: "Cuban/Latin", address: "Vancouver, BC", description: "Authentic Cuban street food", commission_rate: 20, delivery_time: "25-35 min", is_active: true, is_open: true, rating: 4.8, image_url: "https://images.unsplash.com/photo-1555396273-367ea4eb4db5?w=800" },
    { name: "Burger Vault", slug: "burger-vault", cuisine: "American", address: "Yaletown, Vancouver", description: "Smash burgers and craft shakes", commission_rate: 20, delivery_time: "20-30 min", is_active: true, is_open: true, rating: 4.7, image_url: "https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=800" },
    { name: "Papa Johns", slug: "papa-johns", cuisine: "Pizza", address: "Near UBC, Vancouver", description: "Fresh pizza delivered hot", commission_rate: 20, delivery_time: "30-40 min", is_active: true, is_open: true, rating: 4.3, image_url: "https://images.unsplash.com/photo-1565299624946-b28f40a0ae38?w=800" },
    { name: "Smoke2Snack", slug: "smoke2snack", cuisine: "Vape & Convenience", address: "Olympic Village, Vancouver", description: "Vape and snacks delivered fast", commission_rate: 20, delivery_time: "15-25 min", is_active: true, is_open: true, rating: 4.5, image_url: "https://images.unsplash.com/photo-1601924994987-69e26d50dc26?w=800" },
    { name: "Blue Water Cafe", slug: "blue-water-cafe", cuisine: "Seafood", address: "1095 Hamilton St, Yaletown", description: "Premium seafood in Yaletown", commission_rate: 20, delivery_time: "30-45 min", is_active: true, is_open: true, rating: 4.9, image_url: "https://images.unsplash.com/photo-1559339352-11d035aa65de?w=800" },
  ];
  const results = [];
  for (const r of restaurants) {
    try {
      const existing = await pool.query("SELECT id FROM restaurants WHERE name = $1", [r.name]);
      if (existing.rows.length > 0) { results.push({ name: r.name, status: "exists" }); continue; }
        await pool.query("INSERT INTO restaurants (id, name, cuisine, address, commission_rate, is_active, is_open, image_url, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())", [uuidv4(), r.name, r.cuisine, r.address, r.commission_rate, r.is_active, r.is_open, r.image_url]);
      results.push({ name: r.name, status: "created" });
    } catch(err) { results.push({ name: r.name, status: "error", error: err.message }); }
  }
  res.json({ results });
});

// DIRECT INSERT - Cuba Street Food and all restaurants
app.get("/api/add-restaurants-now", async (req, res) => {
  const items = [
    { name: "Cuba Street Food", cuisine: "Cuban/Latin", address: "Vancouver, BC", image_url: "https://cubastreetfood.ca/wp-content/uploads/2023/08/cropped-identidad-cuba-street-food-03_1-300x300.png" },
    { name: "Burger Vault", cuisine: "American", address: "Yaletown, Vancouver", image_url: "https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=800" },
    { name: "Papa Johns", cuisine: "Pizza", address: "Near UBC, Vancouver", image_url: "https://images.unsplash.com/photo-1565299624946-b28f40a0ae38?w=800" },
    { name: "Smoke2Snack", cuisine: "Vape & Convenience", address: "Olympic Village, Vancouver", image_url: "https://images.unsplash.com/photo-1601924994987-69e26d50dc26?w=800" },
    { name: "Blue Water Cafe", cuisine: "Seafood", address: "1095 Hamilton St, Yaletown", image_url: "https://images.unsplash.com/photo-1559339352-11d035aa65de?w=800" },
    { name: "Sakura Sushi", cuisine: "Japanese", address: "Downtown Vancouver", image_url: "https://images.unsplash.com/photo-1579871494447-9811cf80d66c?w=800" },
  ];
  const results = [];
  for (const r of items) {
    try {
      const ex = await pool.query("SELECT id FROM restaurants WHERE name=$1", [r.name]);
      if (ex.rows.length > 0) { results.push({ name: r.name, status: "exists", id: ex.rows[0].id }); continue; }
      const ins = await pool.query("INSERT INTO restaurants (id,name,cuisine,address,commission_rate,is_active,is_open,image_url,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW()) RETURNING id",
        [uuidv4(), r.name, r.cuisine, r.address, 20, true, true, r.image_url]);
      results.push({ name: r.name, status: "created", id: ins.rows[0].id });
    } catch(e) { results.push({ name: r.name, status: "error", error: e.message }); }
  }
  res.json({ results });
});

// Seed Cuba Street Food menu
app.get("/api/seed-cuba-menu", async (req, res) => {
  const restaurantId = "bd67f62d-cdd9-4541-b6cd-d140be14fe1a";
  const items = [
    { name: "Cuban Sandwich", description: "Includes ham, cheese and roast pork. A Havana classic.", price: 15.00, category: "Mains", is_popular: true, image_url: "https://images.unsplash.com/photo-1553909489-cd47e0907980?w=800" },
    { name: "Chicken Sandwich", description: "Juicy grilled chicken on a fresh pressed bun.", price: 15.00, category: "Mains", is_popular: false, image_url: "https://images.unsplash.com/photo-1606755962773-d324e0a13086?w=800" },
    { name: "Cuban Sandwich + Pop", description: "Cuban sandwich with ham, cheese and roast pork plus your choice of pop.", price: 18.00, category: "Combos", is_popular: true, image_url: "https://images.unsplash.com/photo-1553909489-cd47e0907980?w=800" },
    { name: "Chicken Sandwich + Pop", description: "Grilled chicken sandwich plus your choice of pop.", price: 18.00, category: "Combos", is_popular: false, image_url: "https://images.unsplash.com/photo-1606755962773-d324e0a13086?w=800" },
    { name: "El Clasico Plate", description: "Rice, black beans, roast pork and sweet plantains. The full Cuban experience.", price: 19.00, category: "Mains", is_popular: true, image_url: "https://images.unsplash.com/photo-1555396273-367ea4eb4db5?w=800" },
    { name: "La Habanera Plate", description: "Rice, black beans, grilled chicken, avocado and plantains.", price: 19.00, category: "Mains", is_popular: true, image_url: "https://images.unsplash.com/photo-1512621776951-a57141f2eefd?w=800" },
    { name: "Roast Chicken Plate", description: "Quarter roast chicken with rice, beans and plantains.", price: 19.00, category: "Mains", is_popular: false, image_url: "https://images.unsplash.com/photo-1598103442097-8b74394b95c4?w=800" },
    { name: "El Clasico + Pop", description: "El Clasico plate with your choice of pop. Add coffee for $3.", price: 22.00, category: "Combos", is_popular: false, image_url: "https://images.unsplash.com/photo-1555396273-367ea4eb4db5?w=800" },
    { name: "La Habanera + Pop", description: "La Habanera plate with your choice of pop. Add coffee for $3.", price: 22.00, category: "Combos", is_popular: false, image_url: "https://images.unsplash.com/photo-1512621776951-a57141f2eefd?w=800" },
    { name: "Roast Chicken + Pop", description: "Roast chicken plate with your choice of pop. Add coffee for $3.", price: 22.00, category: "Combos", is_popular: false, image_url: "https://images.unsplash.com/photo-1598103442097-8b74394b95c4?w=800" },
  ];
  const results = [];
  for (const item of items) {
    try {
      const ex = await pool.query("SELECT id FROM menu_items WHERE restaurant_id=$1 AND name=$2", [restaurantId, item.name]);
      if (ex.rows.length > 0) { results.push({ name: item.name, status: "exists" }); continue; }
      await pool.query("INSERT INTO menu_items (id, restaurant_id, name, description, price, category, is_popular, is_available, image_url, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())",
        [uuidv4(), restaurantId, item.name, item.description, item.price, item.category, item.is_popular, true, item.image_url]);
      results.push({ name: item.name, status: "created" });
    } catch(e) { results.push({ name: item.name, status: "error", error: e.message }); }
  }
  res.json({ results });
});

app.get("/api/seed-cuba-now", async (req, res) => {
  const rid = "bd67f62d-cdd9-4541-b6cd-d140be14fe1a";
  const items = [
    ["Cuban Sandwich", "Ham, cheese and roast pork on a pressed bun.", 15.00, "Mains", true],
    ["Chicken Sandwich", "Juicy grilled chicken on a fresh pressed bun.", 15.00, "Mains", false],
    ["Cuban Sandwich + Pop", "Cuban sandwich plus your choice of pop.", 18.00, "Combos", true],
    ["Chicken Sandwich + Pop", "Chicken sandwich plus your choice of pop.", 18.00, "Combos", false],
    ["El Clasico Plate", "Rice, black beans, roast pork and sweet plantains.", 19.00, "Mains", true],
    ["La Habanera Plate", "Rice, black beans, grilled chicken, avocado and plantains.", 19.00, "Mains", true],
    ["Roast Chicken Plate", "Quarter roast chicken with rice, beans and plantains.", 19.00, "Mains", false],
    ["El Clasico + Pop", "El Clasico plate with pop. Add coffee for $3.", 22.00, "Combos", false],
    ["La Habanera + Pop", "La Habanera plate with pop. Add coffee for $3.", 22.00, "Combos", false],
    ["Roast Chicken + Pop", "Roast chicken plate with pop. Add coffee for $3.", 22.00, "Combos", false],
  ];
  // Check actual columns first
  const cols = await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name='menu_items'");
  const colNames = cols.rows.map(r => r.column_name);
  const results = [];
  for (const [name, desc, price, cat, popular] of items) {
    try {
      const ex = await pool.query("SELECT id FROM menu_items WHERE restaurant_id=$1 AND name=$2", [rid, name]);
      if (ex.rows.length > 0) { results.push({ name, status: "exists" }); continue; }
      await pool.query(
        "INSERT INTO menu_items (id, restaurant_id, name, description, price, category, is_popular, is_available) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        [uuidv4(), rid, name, desc, price, cat, popular, true]
      );
      results.push({ name, status: "created" });
    } catch(e) { results.push({ name, status: "error", error: e.message }); }
  }
  res.json({ columns: colNames, results });
});

// Add slug column and set slugs for all restaurants
app.get("/api/add-slugs", async (req, res) => {
  try {
    // Add slug column if not exists
    await pool.query("ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS slug VARCHAR(255)").catch(()=>{});
    
    // Update slugs for all restaurants
    const updates = [
      ["cuba-street-food", "Cuba Street Food"],
      ["burger-vault", "Burger Vault"],
      ["papa-johns", "Papa Johns"],
      ["smoke2snack", "Smoke2Snack"],
      ["blue-water-cafe", "Blue Water Cafe"],
      ["sakura-sushi", "Sakura Sushi"],
      ["the-maple-table", "The Maple Table"],
    ];
    
    for (const [slug, name] of updates) {
      await pool.query("UPDATE restaurants SET slug=$1 WHERE name=$2", [slug, name]);
    }
    
    const result = await pool.query("SELECT name, slug, id FROM restaurants");
    res.json({ restaurants: result.rows });
  } catch(e) {
    res.json({ error: e.message });
  }
});

app.get("/api/seed-papajohns-menu", async (req, res) => {
  const rid = "5a3ac06e-7a5d-4e5c-ba4c-4dac89a2e79d";
  const items = [
    ["Pepperoni Pizza", "Classic pepperoni with mozzarella on our fresh dough.", 18.99, "Pizza", true],
    ["BBQ Chicken Pizza", "Grilled chicken, BBQ sauce, red onions, mozzarella.", 20.99, "Pizza", true],
    ["Veggie Supreme Pizza", "Bell peppers, mushrooms, onions, olives, tomatoes.", 17.99, "Pizza", false],
    ["Cheese Pizza", "Pure mozzarella on our signature tomato sauce.", 15.99, "Pizza", false],
    ["Meat Lovers Pizza", "Pepperoni, sausage, beef, bacon on our fresh dough.", 22.99, "Pizza", true],
    ["Garlic Breadsticks", "Fresh baked breadsticks with garlic butter.", 7.99, "Sides", true],
    ["Chicken Wings", "8 crispy wings with your choice of sauce.", 12.99, "Sides", true],
    ["Caesar Salad", "Romaine, parmesan, croutons, caesar dressing.", 8.99, "Sides", false],
    ["Cinnamon Pulls", "Sweet cinnamon pull-apart bread with icing.", 6.99, "Desserts", false],
    ["2L Pop", "Your choice of Pepsi, Diet Pepsi, or 7UP.", 3.99, "Drinks", false],
  ];
  const results = [];
  for (const [name, desc, price, cat, popular] of items) {
    try {
      const ex = await pool.query("SELECT id FROM menu_items WHERE restaurant_id=$1 AND name=$2", [rid, name]);
      if (ex.rows.length > 0) { results.push({ name, status: "exists" }); continue; }
      await pool.query(
        "INSERT INTO menu_items (id, restaurant_id, name, description, price, category, is_popular, is_available) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        [uuidv4(), rid, name, desc, price, cat, popular, true]
      );
      results.push({ name, status: "created" });
    } catch(e) { results.push({ name, status: "error", error: e.message }); }
  }
  res.json({ results });
});

app.get("/api/check-orders-schema", async (req, res) => {
  const cols = await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name='orders' ORDER BY ordinal_position");
  res.json({ columns: cols.rows.map(r => r.column_name) });
});

// Get active orders for a restaurant
app.get("/api/restaurants/:id/active-orders", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT o.*,
        COALESCE(u.first_name || ' ' || LEFT(u.last_name,1) || '.', 'Customer') as customer_name,
        json_agg(json_build_object('id', oi.id, 'name', mi.name, 'quantity', oi.quantity, 'unit_price', oi.unit_price)) as items
       FROM orders o
       LEFT JOIN users u ON u.id = o.customer_id
       LEFT JOIN order_items oi ON oi.order_id = o.id
       LEFT JOIN menu_items mi ON mi.id = oi.menu_item_id
       WHERE o.restaurant_id = $1
       AND o.status NOT IN ('delivered', 'cancelled')
       AND DATE(o.created_at) = CURRENT_DATE
       GROUP BY o.id, u.first_name, u.last_name
       ORDER BY o.created_at DESC`,
      [req.params.id]
    );
    res.json(result.rows);
  } catch(e) {
    res.json([]);
  }
});

app.get("/api/all-orders-debug", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT o.id, o.total, o.status, o.restaurant_id, o.created_at,
        r.name as restaurant_name,
        COALESCE(u.first_name || ' ' || LEFT(u.last_name,1) || '.', 'Customer') as customer_name
       FROM orders o
       LEFT JOIN restaurants r ON r.id = o.restaurant_id
       LEFT JOIN users u ON u.id = o.customer_id
       ORDER BY o.created_at DESC LIMIT 20`
    );
    res.json(result.rows);
  } catch(e) { res.json({ error: e.message }); }
});

// ==================== KITCHEN SCREEN (KDS) ====================
// Each restaurant has its own 6-digit PIN, stored only as a hash. An admin sets it from the CGO page.
const kdsAttempts = new Map(); // ip -> { count, since }
const kdsAuth = (req, res, next) => {
  try {
    const decoded = jwt.verify(req.headers.authorization?.split(" ")[1], JWT_SECRET);
    if (decoded.type !== "kds" || !decoded.restaurant_id) throw new Error("not kds");
    req.kds = { restaurant_id: decoded.restaurant_id };
    next();
  } catch { res.status(401).json({ error: "Sign in to the kitchen screen again" }); }
};

app.post("/api/kds/verify-pin", async (req, res) => {
  const ip = req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || req.socket.remoteAddress || "?";
  const now = Date.now();
  const a = kdsAttempts.get(ip);
  if (a && now - a.since < 15 * 60 * 1000 && a.count >= 10) {
    return res.status(429).json({ error: "Too many wrong PINs. Wait 15 minutes, or call Boufet." });
  }
  const pin = String(req.body.pin || "").trim();
  if (!/^\d{6}$/.test(pin)) return res.status(400).json({ error: "Enter your 6-digit restaurant PIN" });
  try {
    const rows = (await pool.query(
      "SELECT k.restaurant_id, k.pin_hash, r.name FROM kds_pins k JOIN restaurants r ON r.id = k.restaurant_id"
    )).rows;
    for (const row of rows) {
      if (await bcrypt.compare(pin, row.pin_hash)) {
        kdsAttempts.delete(ip);
        const token = jwt.sign({ restaurant_id: row.restaurant_id, type: "kds" }, JWT_SECRET, { expiresIn: "30d" });
        return res.json({ restaurant_id: row.restaurant_id, name: row.name, token });
      }
    }
  } catch (e) {
    console.error("[KDS] PIN check failed:", e.message);
    return res.status(503).json({ error: "Can't check PINs right now. Try again in a minute." });
  }
  kdsAttempts.set(ip, a && now - a.since < 15 * 60 * 1000 ? { count: a.count + 1, since: a.since } : { count: 1, since: now });
  res.status(401).json({ error: "Invalid PIN" });
});

// Admin sets or resets a restaurant's kitchen PIN.
app.post("/api/admin/restaurants/:id/kds-pin", auth, async (req, res) => {
  if (req.user.role !== "admin") return res.status(403).json({ error: "Admins only" });
  const pin = String(req.body.pin || "").trim();
  if (!/^\d{6}$/.test(pin)) return res.status(400).json({ error: "PIN must be exactly 6 digits" });
  if (/^(\d)\1{5}$/.test(pin) || ["123456", "654321", "012345"].includes(pin)) return res.status(400).json({ error: "Pick a PIN that's harder to guess" });
  try {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.id);
    const r = isUuid
      ? await pool.query("SELECT id FROM restaurants WHERE id = $1", [req.params.id])
      : await pool.query("SELECT id FROM restaurants WHERE slug = $1", [req.params.id]).catch(() => ({ rows: [] }));
    if (!r.rows.length) return res.status(404).json({ error: "Restaurant not found" });
    const restaurantId = r.rows[0].id;
    for (const row of (await pool.query("SELECT restaurant_id, pin_hash FROM kds_pins WHERE restaurant_id <> $1", [restaurantId])).rows) {
      if (await bcrypt.compare(pin, row.pin_hash)) return res.status(409).json({ error: "Another restaurant already uses that PIN" });
    }
    await pool.query(
      "INSERT INTO kds_pins (restaurant_id, pin_hash, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (restaurant_id) DO UPDATE SET pin_hash = EXCLUDED.pin_hash, updated_at = NOW()",
      [restaurantId, await bcrypt.hash(pin, 10)]
    );
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Kitchen screen settings: restaurant name and the Boufet support line.
app.get("/api/kds/me", kdsAuth, async (req, res) => {
  const r = await pool.query("SELECT id, name, address, lat, lng FROM restaurants WHERE id = $1", [req.kds.restaurant_id]).catch(() => ({ rows: [] }));
  res.json({
    restaurant: r.rows[0] || null,
    support_phone: process.env.BOUFET_SUPPORT_PHONE || null,
  });
});

// Built-in help: when the kitchen screen's step-by-step fixes don't work, the restaurant asks for a callback.
// Kitchen help: saved, shown live on the CGO dashboard, emailed to ops, and (if the kitchen gave an
// email) a confirmation with the quick fixes goes to the restaurant, so they are never left waiting.
const SUPPORT_REPLY_TO = process.env.SUPPORT_EMAIL || "support@boufet.com";
const KDS_HELP_TEXT = {
  en: {
    subject: (ref) => `We got your request (#${ref}) – Boufet Kitchen support`,
    hello: (name) => `Hi ${name},`,
    got: (topic) => `We received your request about: <b>${topic}</b>. A Boufet team member will call you back at the number you gave.`,
    meanwhile: "While you wait, these fix most problems:",
    fixes: [
      ["Red OFFLINE bar", "Keep cooking from the tickets on screen. Taps are saved and sync when the Wi-Fi is back. Check the router."],
      ["Screen frozen", "Close the app and open it again. Orders are saved on Boufet."],
      ["No chime", "Tap Sound to On and turn up the tablet volume."],
      ["Locked out", "Too many wrong PINs lock the screen for 15 minutes."],
      ["Accept is greyed out", "Read the allergy note and tap \u201cI've read\u201d."],
    ],
    reply: (e) => `Fixed already, or need to add something? Reply to this email or write to ${e}.`,
    resolvedSubject: (ref) => `Resolved: your Boufet Kitchen request (#${ref})`,
    resolved: (topic) => `Your request about <b>${topic}</b> has been marked resolved.`,
    note: "What we did:",
    reopen: (e) => `Still not working? Reply to this email or write to ${e} and we'll jump back on it.`,
    sign: "The Boufet team",
    fixedLink: "It's working now",
    checkinSubject: (ref) => `Is your kitchen screen working now? (#${ref})`,
    checkin: (topic) => `Checking in on your request about <b>${topic}</b>. If it's working now, tap the button below and we'll close it. If not, reply to this email and we'll call you.`,
    byKitchen: "Fixed by the kitchen",
  },
  fr: {
    subject: (ref) => `Demande reçue (n° ${ref}) – Soutien Boufet Cuisine`,
    hello: (name) => `Bonjour ${name},`,
    got: (topic) => `Nous avons reçu votre demande au sujet de : <b>${topic}</b>. Un membre de l'équipe Boufet vous rappellera au numéro indiqué.`,
    meanwhile: "En attendant, ces solutions règlent la plupart des problèmes :",
    fixes: [
      ["Barre rouge HORS LIGNE", "Continuez à cuisiner à partir des billets affichés. Les touches sont gardées et se synchronisent au retour du Wi-Fi. Vérifiez le routeur."],
      ["Écran figé", "Fermez l'appli et rouvrez-la. Les commandes sont gardées chez Boufet."],
      ["Pas de son", "Mettez Son sur Activé et montez le volume de la tablette."],
      ["Écran verrouillé", "Trop de NIP erronés verrouillent l'écran 15 minutes."],
      ["Accepter est grisé", "Lisez la note d'allergie et touchez « J'ai lu »."],
    ],
    reply: (e) => `Déjà réglé ou autre chose à ajouter? Répondez à ce courriel ou écrivez à ${e}.`,
    resolvedSubject: (ref) => `Réglé : votre demande Boufet Cuisine (n° ${ref})`,
    resolved: (topic) => `Votre demande au sujet de <b>${topic}</b> est marquée comme réglée.`,
    note: "Ce que nous avons fait :",
    reopen: (e) => `Toujours un problème? Répondez à ce courriel ou écrivez à ${e} et nous reprenons le dossier.`,
    sign: "L'équipe Boufet",
    fixedLink: "Ça fonctionne maintenant",
    checkinSubject: (ref) => `Votre écran de cuisine fonctionne-t-il? (n° ${ref})`,
    checkin: (topic) => `Petit suivi de votre demande au sujet de <b>${topic}</b>. Si tout fonctionne, touchez le bouton ci-dessous et nous fermerons la demande. Sinon, répondez à ce courriel et nous vous rappellerons.`,
    byKitchen: "Réglé par la cuisine",
  },
};
const helpRef = (id) => String(id).slice(0, 6).toUpperCase();
// One-click "it's working now" link in emails: an HMAC of the request id, so only the emailed link closes it.
const helpFixToken = (id) => crypto.createHmac("sha256", JWT_SECRET).update(`kds-help-fixed:${id}`).digest("hex").slice(0, 32);
const helpFixUrl = (id) => `${API_PUBLIC_URL}/api/kds/help/${id}/fixed?t=${helpFixToken(id)}`;
const helpFixButton = (id, T) => `<p style="margin:18px 0"><a href="${helpFixUrl(id)}" style="background:#0b7d71;color:#fff;padding:12px 18px;border-radius:10px;text-decoration:none;font-weight:700">✓ ${T.fixedLink}</a></p>`;

// Close a help request once, whoever closes it (CGO, the kitchen screen, or the email link), and tell the restaurant.
// Returns null if it was already closed, so nobody is emailed twice.
const resolveKdsHelp = async (id, note, by) => {
  const r = await pool.query(
    `UPDATE kds_help_requests SET status = 'resolved', resolved_at = NOW(), resolution = COALESCE(NULLIF($2, ''), resolution), resolved_by = $3
     WHERE id = $1 AND status <> 'resolved' RETURNING *`, [id, note || "", by]
  ).catch(() => ({ rows: [] }));
  const h = r.rows[0];
  if (!h) return null;
  io.to("cgo").emit("kds_help_resolved", { id: h.id, by });
  let emailed = false;
  // The kitchen told us itself, so it doesn't need an email saying so.
  if (h.contact_email && by !== "kitchen" && by !== "email_link") {
    const T = KDS_HELP_TEXT[h.lang === "fr" ? "fr" : "en"];
    const rn = await pool.query("SELECT name FROM restaurants WHERE id = $1", [h.restaurant_id]).catch(() => ({ rows: [] }));
    const name = rn.rows[0]?.name || "there";
    emailed = await sendEmail({
      to: h.contact_email,
      replyTo: SUPPORT_REPLY_TO,
      subject: T.resolvedSubject(helpRef(h.id)),
      html: helpEmailWrap(`<p>${T.hello(escapeHtml(name))}</p><p>${T.resolved(escapeHtml(h.topic))}</p>${h.resolution ? `<p><b>${T.note}</b><br>${escapeHtml(h.resolution)}</p>` : ""}<p>${T.reopen(SUPPORT_REPLY_TO)}</p><p>${T.sign}</p>`),
      text: `${T.hello(name)}\n\n${T.resolved(h.topic).replace(/<[^>]+>/g, "")}\n${h.resolution ? `\n${T.note}\n${h.resolution}\n` : ""}\n${T.reopen(SUPPORT_REPLY_TO)}\n\n${T.sign}`,
    }).then(() => true).catch(e => { console.error("[KDS HELP] resolve email failed:", e.message); return false; });
  }
  return { ...h, emailed };
};
const helpEmailWrap = (body) => `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#0f172a">
  <div style="background:#0b7d71;padding:18px 22px;border-radius:12px 12px 0 0;color:#fff;font-size:20px;font-weight:700">Boufet Kitchen</div>
  <div style="border:1px solid #e2e8f0;border-top:0;padding:22px;border-radius:0 0 12px 12px;line-height:1.5">${body}</div></div>`;

app.post("/api/kds/help-request", kdsAuth, async (req, res) => {
  const clean = (v, max) => String(v ?? "").trim().slice(0, max);
  const topic = clean(req.body.topic, 100), details = clean(req.body.details, 1000), phone = clean(req.body.callback_phone, 40);
  const email = clean(req.body.contact_email, 255).toLowerCase();
  const lang = req.body.lang === "fr" ? "fr" : "en";
  if (!topic || !/[0-9]{7,}/.test(phone.replace(/\D/g, ""))) return res.status(400).json({ error: "Add a phone number we can call back" });
  if (email && !EMAIL_RE.test(email)) return res.status(400).json({ error: "Check the email address" });
  try {
    const r = await pool.query("SELECT name FROM restaurants WHERE id = $1", [req.kds.restaurant_id]);
    const name = r.rows[0]?.name || "A restaurant";
    const id = uuidv4();
    await pool.query(
      "INSERT INTO kds_help_requests (id, restaurant_id, topic, details, callback_phone, contact_email, lang) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [id, req.kds.restaurant_id, topic, details, phone, email || null, lang]
    );
    io.to("cgo").emit("kds_help", { id, restaurant_name: name, topic, details, callback_phone: phone, contact_email: email || null, created_at: new Date().toISOString() });
    sendEmail({
      to: process.env.OPS_EMAIL || "friendlyconcierge@protonmail.com",
      subject: `Kitchen help needed: ${name} (${topic})`.slice(0, 150),
      html: `<p><b>${escapeHtml(name)}</b> needs help with: <b>${escapeHtml(topic)}</b></p><p>${escapeHtml(details) || "(no details)"}</p><p>Call back: <b>${escapeHtml(phone)}</b>${email ? ` · Email: ${escapeHtml(email)}` : ""}</p><p>Ref #${helpRef(id)}</p>`,
    }).catch(e => console.error("[KDS HELP] ops email failed:", e.message));
    let emailed = false;
    if (email) {
      const T = KDS_HELP_TEXT[lang];
      const fixes = T.fixes.map(([k, v]) => `<li style="margin-bottom:6px"><b>${k}</b>: ${v}</li>`).join("");
      emailed = await sendEmail({
        to: email,
        replyTo: SUPPORT_REPLY_TO,
        subject: T.subject(helpRef(id)),
        html: helpEmailWrap(`<p>${T.hello(escapeHtml(name))}</p><p>${T.got(escapeHtml(topic))}</p><p><b>${T.meanwhile}</b></p><ul>${fixes}</ul>${helpFixButton(id, T)}<p>${T.reply(SUPPORT_REPLY_TO)}</p><p>${T.sign}</p>`),
        text: `${T.hello(name)}\n\n${T.got(topic).replace(/<[^>]+>/g, "")}\n\n${T.meanwhile}\n${T.fixes.map(([k, v]) => `- ${k}: ${v}`).join("\n")}\n\n${T.fixedLink}: ${helpFixUrl(id)}\n\n${T.reply(SUPPORT_REPLY_TO)}\n\n${T.sign}`,
      }).then(() => true).catch(e => { console.error("[KDS HELP] restaurant email failed:", e.message); return false; });
    }
    res.json({ ok: true, ref: helpRef(id), emailed });
  } catch (e) { res.status(500).json({ error: "Couldn't send. Try again in a minute." }); }
});

app.get("/api/admin/kds-help", auth, async (req, res) => {
  if (!["admin", "cgo"].includes(req.user.role)) return res.status(403).json({ error: "Admins only" });
  const r = await pool.query(
    `SELECT h.*, r.name AS restaurant_name FROM kds_help_requests h LEFT JOIN restaurants r ON r.id = h.restaurant_id
     ORDER BY (h.status = 'open') DESC, (h.escalated_at IS NOT NULL) DESC, h.created_at DESC LIMIT 50`
  ).catch(() => ({ rows: [] }));
  res.json(r.rows);
});

app.post("/api/admin/kds-help/:id/resolve", auth, async (req, res) => {
  if (!["admin", "cgo"].includes(req.user.role)) return res.status(403).json({ error: "Admins only" });
  const h = await resolveKdsHelp(req.params.id, String(req.body?.note ?? "").trim().slice(0, 1000), "staff");
  res.json({ ok: true, found: !!h, emailed: !!h?.emailed });
});

// The kitchen screen asks "Is it working now?" after a help request; these power that banner.
app.get("/api/kds/help-requests/open", kdsAuth, async (req, res) => {
  const r = await pool.query(
    `SELECT id, topic, created_at, escalated_at FROM kds_help_requests WHERE restaurant_id = $1 AND status = 'open' ORDER BY created_at DESC LIMIT 5`,
    [req.kds.restaurant_id]
  ).catch(() => ({ rows: [] }));
  res.json(r.rows.map((h) => ({ ...h, ref: helpRef(h.id) })));
});

app.post("/api/kds/help-requests/:id/answer", kdsAuth, async (req, res) => {
  const own = await pool.query("SELECT * FROM kds_help_requests WHERE id::text = $1 AND restaurant_id = $2", [String(req.params.id), req.kds.restaurant_id]).catch(() => ({ rows: [] }));
  const h = own.rows[0];
  if (!h) return res.status(404).json({ error: "Request not found" });
  if (h.status !== "open") return res.json({ ok: true, status: h.status });
  if (req.body?.fixed === true) {
    const T = KDS_HELP_TEXT[h.lang === "fr" ? "fr" : "en"];
    await resolveKdsHelp(h.id, T.byKitchen, "kitchen");
    return res.json({ ok: true, status: "resolved" });
  }
  // Still broken: put it back at the top of the CGO list and alert ops again.
  await pool.query("UPDATE kds_help_requests SET escalated_at = NOW() WHERE id = $1", [h.id]).catch(() => {});
  const rn = await pool.query("SELECT name FROM restaurants WHERE id = $1", [h.restaurant_id]).catch(() => ({ rows: [] }));
  const name = rn.rows[0]?.name || "A restaurant";
  io.to("cgo").emit("kds_help", { id: h.id, restaurant_name: name, topic: h.topic, details: h.details, callback_phone: h.callback_phone, contact_email: h.contact_email, escalated: true, created_at: h.created_at });
  sendEmail({
    to: process.env.OPS_EMAIL || "friendlyconcierge@protonmail.com",
    subject: `STILL BROKEN: ${name} (${h.topic}) #${helpRef(h.id)}`.slice(0, 150),
    html: `<p><b>${escapeHtml(name)}</b> says their kitchen screen is still not working: <b>${escapeHtml(h.topic)}</b>.</p><p>Call them now: <b>${escapeHtml(h.callback_phone)}</b></p>`,
  }).catch(e => console.error("[KDS HELP] escalation email failed:", e.message));
  res.json({ ok: true, status: "escalated" });
});

// One-click link from the confirmation or check-in email.
app.get("/api/kds/help/:id/fixed", async (req, res) => {
  const id = String(req.params.id);
  const good = /^[0-9a-f-]{36}$/i.test(id) && typeof req.query.t === "string" && req.query.t.length === 32
    && crypto.timingSafeEqual(Buffer.from(req.query.t), Buffer.from(helpFixToken(id)));
  const page = (msg) => res.type("html").send(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Boufet Kitchen</title>${helpEmailWrap(`<p style="font-size:18px">${msg}</p>`)}`);
  if (!good) { res.status(400); return page("This link isn't valid. Write to " + SUPPORT_REPLY_TO + " and we'll help."); }
  const cur = await pool.query("SELECT status, lang FROM kds_help_requests WHERE id = $1", [id]).catch(() => ({ rows: [] }));
  const fr = cur.rows[0]?.lang === "fr";
  if (!cur.rows[0]) return page(fr ? "Demande introuvable." : "We couldn't find that request.");
  await resolveKdsHelp(id, fr ? "Réglé par la cuisine (lien courriel)" : "Fixed by the kitchen (email link)", "email_link");
  page(fr ? "Merci! Votre demande est fermée. Si le problème revient, touchez Aide sur l'écran de cuisine." : "Thanks! Your request is closed. If it happens again, tap Help on the kitchen screen.");
});

// Two hours after a request with no answer, email the kitchen once to ask if it's working.
const kdsHelpCheckin = async () => {
  try {
    const r = await pool.query(
      `UPDATE kds_help_requests SET checkin_sent_at = NOW() WHERE status = 'open' AND contact_email IS NOT NULL AND checkin_sent_at IS NULL
         AND created_at < NOW() - INTERVAL '2 hours' AND created_at > NOW() - INTERVAL '3 days' RETURNING *`
    );
    for (const h of r.rows) {
      const T = KDS_HELP_TEXT[h.lang === "fr" ? "fr" : "en"];
      const rn = await pool.query("SELECT name FROM restaurants WHERE id = $1", [h.restaurant_id]).catch(() => ({ rows: [] }));
      const name = rn.rows[0]?.name || "there";
      await sendEmail({
        to: h.contact_email,
        replyTo: SUPPORT_REPLY_TO,
        subject: T.checkinSubject(helpRef(h.id)),
        html: helpEmailWrap(`<p>${T.hello(escapeHtml(name))}</p><p>${T.checkin(escapeHtml(h.topic))}</p>${helpFixButton(h.id, T)}<p>${T.sign}</p>`),
        text: `${T.hello(name)}\n\n${T.checkin(h.topic).replace(/<[^>]+>/g, "")}\n\n${T.fixedLink}: ${helpFixUrl(h.id)}\n\n${T.sign}`,
      }).catch(e => console.error("[KDS HELP] check-in email failed:", e.message));
    }
  } catch (e) { if (!/column .* does not exist|relation .* does not exist/.test(e.message)) console.error("[KDS HELP CHECK-IN]", e.message); }
};
setInterval(kdsHelpCheckin, 5 * 60 * 1000).unref?.();

// Is real ordering open in this province? Closed until a qualified reviewer approves the driver-pay rule there
// (and live effects are switched on). The website shows "Ordering opens soon" instead of failing at the last step.
app.get("/api/ordering-status", async (req, res) => {
  const province = String(req.query.province || "BC").toUpperCase().slice(0, 3);
  const country = String(req.query.country || "CA").toUpperCase().slice(0, 2);
  let approved = false;
  try { approved = !!(await getApprovedPayRule(pool, { country, region: province, at: new Date() })); } catch { approved = false; }
  const open = approved && !!runtime.externalSideEffects;
  res.json({ open, province, approved_pay_rule: approved, reason: open ? null : (approved ? "LIVE_EFFECTS_OFF" : "JURISDICTION_REVIEW_REQUIRED") });
});

// Postal code / ZIP lookup with no API key (Zippopotam.us, free). Used by the website when no Google Maps
// key is configured. Canadian codes are looked up by their first 3 characters (the area), which is
// precise enough to list nearby restaurants. Results are cached in memory.
const geoCache = new Map();
app.get("/api/geo/postal", async (req, res) => {
  const raw = String(req.query.code || "").trim().toUpperCase().replace(/\s+/g, "");
  let country, key;
  if (/^[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z]\d[ABCEGHJ-NPRSTV-Z]\d$/.test(raw)) { country = "CA"; key = raw.slice(0, 3); }
  else if (/^\d{5}(-?\d{4})?$/.test(raw)) { country = "US"; key = raw.slice(0, 5); }
  else return res.status(400).json({ error: "Enter a valid Canadian postal code or U.S. ZIP code.", code: "INVALID_POSTAL_CODE" });
  const ck = `${country}:${key}`;
  const hit = geoCache.get(ck);
  if (hit && Date.now() - hit.at < 7 * 24 * 3600 * 1000) return res.json(hit.data);
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6000);
    const r = await fetch(`https://api.zippopotam.us/${country}/${key}`, { signal: ctl.signal }).finally(() => clearTimeout(timer));
    if (r.status === 404) return res.status(404).json({ error: "We could not find that postal code or ZIP code.", code: "LOCATION_NOT_FOUND" });
    if (!r.ok) throw new Error(`lookup ${r.status}`);
    const j = await r.json();
    const places = Array.isArray(j.places) ? j.places : [];
    const pts = places.map((p) => ({ lat: Number(p.latitude), lng: Number(p.longitude) })).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
    if (!pts.length) return res.status(404).json({ error: "We could not find that postal code or ZIP code.", code: "LOCATION_NOT_FOUND" });
    const latitude = pts.reduce((a, p) => a + p.lat, 0) / pts.length;
    const longitude = pts.reduce((a, p) => a + p.lng, 0) / pts.length;
    const first = places[0] || {};
    const locality = String(first["place name"] || "").split("(")[0].trim();
    const region = String(first["state abbreviation"] || j["country abbreviation"] || "");
    const data = { country, area: key, latitude, longitude, locality, region, displayName: [locality, region, country === "CA" ? "Canada" : "USA"].filter(Boolean).join(", ") };
    geoCache.set(ck, { at: Date.now(), data });
    if (geoCache.size > 5000) geoCache.delete(geoCache.keys().next().value);
    res.json(data);
  } catch (e) {
    console.error("[GEO] postal lookup failed:", e.message);
    res.status(502).json({ error: "Location search is temporarily unavailable. Please try again.", code: "LOCATION_LOOKUP_FAILED" });
  }
});

// Menu with sold-out switches.
app.get("/api/kds/menu", kdsAuth, async (req, res) => {
  try {
    const r = await pool.query("SELECT id, name, category, price, is_available FROM menu_items WHERE restaurant_id = $1 ORDER BY category NULLS LAST, name", [req.kds.restaurant_id]);
    res.json(r.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post("/api/kds/menu/:itemId/availability", kdsAuth, async (req, res) => {
  if (typeof req.body.available !== "boolean") return res.status(400).json({ error: "available must be true or false" });
  try {
    const r = await pool.query(
      "UPDATE menu_items SET is_available = $1 WHERE id = $2 AND restaurant_id = $3 RETURNING id, name, is_available",
      [req.body.available, req.params.itemId, req.kds.restaurant_id]
    );
    if (!r.rows.length) return res.status(404).json({ error: "Menu item not found" });
    io.to(`restaurant:${req.kds.restaurant_id}`).emit("menu_update", r.rows[0]);
    res.json(r.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ==================== KITCHEN ORDERS (prep times, allergies, reject reasons, missed-order alarm) ====================
const KITCHEN_REJECT_REASONS = ["Item unavailable", "Out of ingredients", "Kitchen too busy", "Closing soon", "Kitchen issue", "Order too large", "Other",
  // older names kept so existing screens keep working
  "Item Unavailable", "Restaurant Too Busy", "Closing Soon", "Kitchen Issue", "Order Too Large", "Restaurant is closed", "No time to prepare", "Kitchen at capacity"];
const PREP_CHOICES = [5, 10, 15, 20, 25, 30, 45, 60];
const KITCHEN_NEW = ["pending_payment", "incoming", "paid", "confirmed"];
const KITCHEN_ACTIVE = [...KITCHEN_NEW, "preparing", "ready", "ready_for_pickup", "driver_assigned", "picked_up", "out_for_delivery", "arrived"];
// Common allergens (Health Canada's priority list), matched in English and French in checkout notes, ticket notes and item instructions.
const ALLERGENS = [["peanut", /peanut|arachide|cacahu[eè]te/i],
  ["tree nuts", /\b(tree ?nuts?|nuts?|almonds?|cashews?|walnuts?|pecans?|hazelnuts?|pistachios?|noix|amandes?|noisettes?|pistaches?)\b/i],
  ["milk / dairy", /\b(milk|dairy|lactose|cheese|butter|cream|lait|laitiers?|fromages?|beurre|cr[eè]me)\b/i],
  ["egg", /\beggs?\b|(?:oe|œ)ufs?/i], ["wheat / gluten", /\b(gluten|wheat|celiac|coeliac|bl[eé]|c[eé]liaque)\b/i],
  ["soy", /\bsoy|\bsoja/i], ["sesame", /s[eé]same/i], ["fish", /\b(fish|poissons?)\b/i],
  ["shellfish", /\b(shellfish|shrimps?|prawns?|crabs?|lobsters?|clams?|mussels?|oysters?|scallops?|fruits de mer|crustac[eé]s?|crevettes?|homards?|moules?|hu[iî]tres?|p[eé]toncles?|palourdes?)\b/i],
  ["mustard", /mustard|moutarde/i], ["sulphites", /sulph|sulfite/i]];
const allergyFlags = (...texts) => {
  const t = texts.filter(Boolean).join(" \n ");
  if (!t) return [];
  const flags = ALLERGENS.filter(([, re]) => re.test(t)).map(([n]) => n);
  if (!flags.length && /allerg|anaphyla|epipen|[eé]pip[eé]n/i.test(t)) flags.push("allergy (see note)");
  return flags;
};
async function ensureKitchenTables() {
  await pool.query(`ALTER TABLE IF EXISTS kds_pins ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
  for (const c of ["allergies TEXT", "allergy_checked_at TIMESTAMPTZ", "prep_minutes INTEGER", "ready_by TIMESTAMPTZ", "rejected_reason TEXT",
    "kitchen_seen_at TIMESTAMPTZ", "kitchen_unseen_alert_at TIMESTAMPTZ"])
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS ${c}`);
}
// Kitchen sign-in: a KDS PIN token, or a signed-in restaurant owner/admin. Sets req.kitchenRestaurantId (null = admin, any restaurant).
const kitchenAuth = (req, res, next) => {
  try {
    const d = jwt.verify(req.headers.authorization?.split(" ")[1], JWT_SECRET);
    if (d.type === "kds" && d.restaurant_id) { req.kitchenRestaurantId = String(d.restaurant_id); req.kitchenWho = `kds:${d.restaurant_id}`; return next(); }
    if (d.role === "admin") { req.kitchenRestaurantId = null; req.kitchenWho = `admin:${d.id}`; req.user = d; return next(); }
    if (["restaurant", "restaurant_admin"].includes(d.role) && d.restaurant_id) { req.kitchenRestaurantId = String(d.restaurant_id); req.kitchenWho = `restaurant:${d.id}`; req.user = d; return next(); }
    return res.status(403).json({ error: "Kitchen sign-in required." });
  } catch { return res.status(401).json({ error: "Kitchen sign-in required." }); }
};
const kitchenOrder = async (req) => {
  const o = (await pool.query("SELECT * FROM orders WHERE id::text = $1", [req.params.id])).rows[0];
  if (!o) return { err: [404, "Order not found."] };
  if (req.kitchenRestaurantId && String(o.restaurant_id) !== req.kitchenRestaurantId) return { err: [403, "That order belongs to another restaurant."] };
  return { o };
};
const kitchenView = (o) => {
  const items = (o.items || []).filter((i) => i && i.name);
  const flags = allergyFlags(o.allergies, o.special_instructions, ...items.map((i) => i.special_instructions));
  return { id: o.id, status: o.status, created_at: o.created_at, accepted_at: o.accepted_at, customer_name: o.customer_name || "Customer",
    customer_address: o.customer_address, total: Number(o.total || 0), tip: Number(o.tip || 0), subtotal: Number(o.subtotal || 0),
    delivery_type: o.fee_breakdown?.delivery_type || "asap", special_instructions: o.special_instructions || null,
    allergies: o.allergies || null, allergy_flags: flags, allergy_checked_at: o.allergy_checked_at,
    prep_minutes: o.prep_minutes, ready_by: o.ready_by, items };
};
const tellOrder = (o, extra = {}) => {
  const msg = { order_id: o.id, status: o.status, ready_by: o.ready_by, prep_minutes: o.prep_minutes, ...extra };
  io.to(`restaurant:${o.restaurant_id}`).emit("order_update", msg);
  if (o.customer_id) io.to(`customer:${o.customer_id}`).emit("order_update", msg);
  io.to("cgo").emit("order_update", msg);
};

// Today's open orders for this kitchen, with item notes, allergy flags and the promised ready time.
app.get("/api/kitchen/orders", kitchenAuth, async (req, res) => {
  try {
    const rid = req.kitchenRestaurantId || req.query.restaurant_id;
    if (!rid) return res.status(400).json({ error: "restaurant_id is required." });
    const r = await pool.query(
      `SELECT o.*, COALESCE(NULLIF(o.customer_name,''), u.first_name || ' ' || LEFT(COALESCE(u.last_name,''),1) || '.', 'Customer') AS customer_name,
         COALESCE(json_agg(json_build_object('id', oi.id, 'name', mi.name, 'quantity', oi.quantity, 'special_instructions', oi.special_instructions)
           ORDER BY mi.name) FILTER (WHERE oi.id IS NOT NULL), '[]') AS items
       FROM orders o LEFT JOIN users u ON u.id = o.customer_id LEFT JOIN order_items oi ON oi.order_id = o.id LEFT JOIN menu_items mi ON mi.id = oi.menu_item_id
       WHERE o.restaurant_id::text = $1 AND o.status = ANY($2) AND o.created_at > NOW() - INTERVAL '18 hours'
       GROUP BY o.id, u.first_name, u.last_name ORDER BY o.created_at ASC`, [String(rid), KITCHEN_ACTIVE]);
    const tk = await pool.query(`SELECT * FROM kitchen_tickets WHERE restaurant_id::text = $1 AND status IN ('new','preparing','ready')
      AND created_at > NOW() - INTERVAL '18 hours' ORDER BY created_at ASC`, [String(rid)]);
    const all = [...r.rows.map((o) => ({ kind: "delivery", source: "boufet", ...kitchenView(o) })), ...tk.rows.map(ticketView)]
      .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    res.json({ orders: all, plan: await kitchenPlanOf(rid), reject_reasons: KITCHEN_REJECT_REASONS.slice(0, 7), prep_choices: PREP_CHOICES, ticket_sources: TICKET_SOURCES });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// The screen reports which new orders it is actually showing. Orders no screen has shown within 60 s raise an alarm,
// so a dead tablet or dropped Wi-Fi can't silently lose an order (the #1 complaint about other kitchen screens).
app.post("/api/kitchen/seen", kitchenAuth, async (req, res) => {
  try {
    const ids = (Array.isArray(req.body?.order_ids) ? req.body.order_ids : []).map(String).filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 100);
    if (!ids.length) return res.json({ seen: 0 });
    const r = await pool.query(`UPDATE orders SET kitchen_seen_at = NOW() WHERE id::text = ANY($1) AND kitchen_seen_at IS NULL
      ${req.kitchenRestaurantId ? "AND restaurant_id::text = $2" : ""} RETURNING id`, req.kitchenRestaurantId ? [ids, req.kitchenRestaurantId] : [ids]);
    const t = await pool.query(`UPDATE kitchen_tickets SET kitchen_seen_at = NOW() WHERE id::text = ANY($1) AND kitchen_seen_at IS NULL
      ${req.kitchenRestaurantId ? "AND restaurant_id::text = $2" : ""}`, req.kitchenRestaurantId ? [ids, req.kitchenRestaurantId] : [ids]);
    res.json({ seen: r.rowCount + t.rowCount });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
const kitchenWatchdog = async () => {
  try {
    const r = await pool.query(`UPDATE orders o SET kitchen_unseen_alert_at = NOW() FROM restaurants r
      WHERE r.id = o.restaurant_id AND o.status = ANY($1) AND o.kitchen_seen_at IS NULL AND o.kitchen_unseen_alert_at IS NULL
        AND o.created_at < NOW() - INTERVAL '60 seconds' AND o.created_at > NOW() - INTERVAL '6 hours'
      RETURNING o.id, o.restaurant_id, r.name AS restaurant_name, r.phone AS restaurant_phone`, [KITCHEN_NEW]);
    for (const o of r.rows) {
      console.warn(`[KITCHEN ALERT] order ${o.id} not shown on any ${o.restaurant_name} screen after 60 s`);
      io.to("cgo").emit("kitchen_unseen", { order_id: o.id, restaurant_id: o.restaurant_id, restaurant: o.restaurant_name, phone: o.restaurant_phone || null,
        message: `${o.restaurant_name}'s kitchen screen hasn't shown order ${o.id.slice(0, 8)} — call the restaurant.` });
      io.to(`restaurant:${o.restaurant_id}`).emit("order_update", { order_id: o.id, status: "incoming", alarm: true });
    }
  } catch (e) { if (!/column .* does not exist/.test(e.message)) console.error("[KITCHEN WATCHDOG]", e.message); }
};
setInterval(kitchenWatchdog, 30000).unref?.();

// Cook confirms they've read the allergy note. Required before an order with an allergy can be accepted.
app.post("/api/kitchen/orders/:id/allergy-checked", kitchenAuth, async (req, res) => {
  try {
    const { o, err } = await kitchenOrder(req); if (err) return res.status(err[0]).json({ error: err[1] });
    const u = (await pool.query("UPDATE orders SET allergy_checked_at = COALESCE(allergy_checked_at, NOW()) WHERE id = $1 RETURNING *", [o.id])).rows[0];
    console.log(`[KITCHEN] allergy note checked on ${o.id} by ${req.kitchenWho}`);
    res.json({ ok: true, allergy_checked_at: u.allergy_checked_at });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Accept with a prep time: the customer sees when it'll be ready.
app.post("/api/kitchen/orders/:id/accept", kitchenAuth, async (req, res) => {
  try {
    const { o, err } = await kitchenOrder(req); if (err) return res.status(err[0]).json({ error: err[1] });
    if (!KITCHEN_NEW.includes(o.status)) return res.status(409).json({ error: `This order is already ${o.status}.` });
    const mins = Number(req.body?.prep_minutes);
    if (!PREP_CHOICES.includes(mins)) return res.status(400).json({ error: `Pick a prep time: ${PREP_CHOICES.join(", ")} minutes.`, code: "PREP_TIME_REQUIRED" });
    const items = (await pool.query("SELECT special_instructions FROM order_items WHERE order_id = $1", [o.id])).rows;
    if (allergyFlags(o.allergies, o.special_instructions, ...items.map((i) => i.special_instructions)).length && !o.allergy_checked_at)
      return res.status(409).json({ error: "This order has an allergy note. Confirm the kitchen has read it first.", code: "ALLERGY_CHECK_REQUIRED" });
    const u = (await pool.query(`UPDATE orders SET status = 'preparing', accepted_at = COALESCE(accepted_at, NOW()), prep_minutes = $2::int,
        ready_by = NOW() + make_interval(mins => $2::int) WHERE id = $1 AND status = ANY($3) RETURNING *`, [o.id, mins, KITCHEN_NEW])).rows[0];
    if (!u) return res.status(409).json({ error: "This order was just changed. Refresh." });
    tellOrder(u, { message: `The restaurant is making your order. Ready in about ${mins} minutes.` });
    res.json({ status: u.status, prep_minutes: u.prep_minutes, ready_by: u.ready_by });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Running late: add minutes to the ready time (customer is told).
app.post("/api/kitchen/orders/:id/more-time", kitchenAuth, async (req, res) => {
  try {
    const { o, err } = await kitchenOrder(req); if (err) return res.status(err[0]).json({ error: err[1] });
    if (o.status !== "preparing") return res.status(409).json({ error: "Only orders being prepared can get more time." });
    const add = Number(req.body?.minutes || 5);
    if (![5, 10, 15].includes(add)) return res.status(400).json({ error: "Add 5, 10 or 15 minutes." });
    const u = (await pool.query(`UPDATE orders SET prep_minutes = COALESCE(prep_minutes,0) + $2::int,
        ready_by = GREATEST(COALESCE(ready_by, NOW()), NOW()) + make_interval(mins => $2::int) WHERE id = $1 RETURNING *`, [o.id, add])).rows[0];
    tellOrder(u, { message: `The restaurant needs about ${add} more minutes.` });
    res.json({ status: u.status, prep_minutes: u.prep_minutes, ready_by: u.ready_by });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Food's up: hand to the driver flow (offers go to active drivers, founding first).
app.post("/api/kitchen/orders/:id/ready", kitchenAuth, async (req, res) => {
  try {
    const { o, err } = await kitchenOrder(req); if (err) return res.status(err[0]).json({ error: err[1] });
    if (o.status !== "preparing") return res.status(409).json({ error: `This order is ${o.status}, not being prepared.` });
    const u = (await pool.query("UPDATE orders SET status = 'ready' WHERE id = $1 AND status = 'preparing' RETURNING *", [o.id])).rows[0];
    if (!u) return res.status(409).json({ error: "This order was just changed. Refresh." });
    tellOrder(u, { message: "Your food is ready and waiting for the driver." });
    let offered = 0;
    try {
      const full = (await pool.query(`SELECT o.*, r.name as restaurant_name, r.address as restaurant_address FROM orders o JOIN restaurants r ON r.id = o.restaurant_id WHERE o.id = $1`, [o.id])).rows[0];
      await requireOrderPayRule(pool, full, new Date());
      if (runtime.externalSideEffects) {
        assertExternalSideEffectAllowed(runtime, { user: { id: full.customer_id } });
        offered = await offerJob(o.id, jobPayloadFor((await loadJobOrder(o.id)) || full));
      } else console.log(`[DRIVER OFFER SUPPRESSED] ${runtime.appEnv} order ${o.id}`);
    } catch (e) { console.error("[KITCHEN] ready → driver offer failed:", e.code || e.message); }
    res.json({ status: "ready", drivers_offered: offered });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Restaurant can't make it: the customer gets a full refund and is told why. Boufet and the restaurant are paid nothing.
const kitchenReject = async (req, res) => {
  try {
    const { o, err } = await kitchenOrder(req); if (err) return res.status(err[0]).json({ error: err[1] });
    const reason = String(req.body?.reason || "");
    if (!KITCHEN_REJECT_REASONS.includes(reason)) return res.status(400).json({ error: "Pick a reason.", reasons: KITCHEN_REJECT_REASONS.slice(0, 7) });
    const note = reason === "Other" ? String(req.body?.note || "").trim().slice(0, 200) : "";
    if (reason === "Other" && !note) return res.status(400).json({ error: "Say briefly what happened." });
    if (!KITCHEN_NEW.includes(o.status)) return res.status(409).json({ error: `This order is already ${o.status}. Call support to cancel it now.` });
    const full = note ? `${reason}: ${note}` : reason;
    const u = (await pool.query(`UPDATE orders SET status = 'cancelled', cancelled_at = NOW(), rejected_reason = $2, cancellation_reason = $2,
        cancellation_stage = 'rejected_by_restaurant', cancellation_charge = 0, refund_amount = total, tip_charged = 0, cancelled_by = $3
        WHERE id = $1 AND status = ANY($4) RETURNING *`, [o.id, full, req.kitchenWho, KITCHEN_NEW])).rows[0];
    if (!u) return res.status(409).json({ error: "This order was just changed. Refresh." });
    io.to(`customer:${u.customer_id}`).emit("order_rejected", { order_id: u.id, reason: full, message: `Sorry, the restaurant couldn't take your order (${reason}). You'll get a full refund.` });
    tellOrder(u, { cancellation_reason: full });
    res.json({ success: true, order_id: u.id, status: "cancelled", reason: full, refund: Number(u.refund_amount) });
  } catch (e) { res.status(500).json({ error: e.message }); }
};
app.post("/api/kitchen/orders/:id/reject", kitchenAuth, kitchenReject);
// Old reject address: same rules, now needs the kitchen sign-in.
app.post("/api/orders/:id/reject", kitchenAuth, kitchenReject);

// ==================== RESTAURANT TICKETS (dine-in, takeout, phone, other delivery apps) ====================
// A full-service kitchen sees every order on one screen, not only Boufet deliveries. Tickets come from the screen itself
// ("+ New ticket") or from the restaurant's own POS / other systems with a kitchen API key. They never touch payments or drivers.
const TICKET_SOURCES = ["dine_in", "takeout", "phone", "other_app", "catering", "room_service"];
// Plans: "partner" (free with Boufet delivery), "premium" (every order source, POS intake, offline taps), "enterprise" (premium + in-restaurant hub, SLA).
const KITCHEN_PLANS = ["partner", "premium", "enterprise"];
const PREMIUM_PLANS = ["premium", "enterprise"];
const kitchenPlanOf = async (restaurantId) => {
  const r = await pool.query("SELECT kitchen_plan FROM restaurants WHERE id::text = $1", [String(restaurantId)]).catch(() => ({ rows: [] }));
  return r.rows[0]?.kitchen_plan || "partner";
};
const needPremium = async (restaurantId, res) => {
  if (PREMIUM_PLANS.includes(await kitchenPlanOf(restaurantId))) return true;
  res.status(402).json({ error: "Dine-in, takeout, phone and POS tickets are part of Boufet Kitchen Premium. Ask Boufet to upgrade.", code: "PLAN_UPGRADE_REQUIRED" });
  return false;
};
async function ensureTicketTables() {
  await pool.query(`ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS kitchen_plan TEXT NOT NULL DEFAULT 'partner'`);
  await pool.query(`CREATE TABLE IF NOT EXISTS kitchen_tickets (
    id UUID PRIMARY KEY, restaurant_id UUID NOT NULL, source TEXT NOT NULL, label TEXT, guest_name TEXT,
    items JSONB NOT NULL DEFAULT '[]', notes TEXT, allergies TEXT, allergy_checked_at TIMESTAMPTZ,
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','preparing','ready','done','cancelled')),
    prep_minutes INTEGER, ready_by TIMESTAMPTZ, accepted_at TIMESTAMPTZ, ready_at TIMESTAMPTZ, done_at TIMESTAMPTZ,
    cancel_reason TEXT, external_ref TEXT, created_via TEXT, kitchen_seen_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await pool.query(`CREATE INDEX IF NOT EXISTS kitchen_tickets_open ON kitchen_tickets (restaurant_id, status, created_at)`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS kitchen_tickets_ext ON kitchen_tickets (restaurant_id, external_ref) WHERE external_ref IS NOT NULL`);
  await pool.query(`CREATE TABLE IF NOT EXISTS kitchen_api_keys (
    restaurant_id UUID PRIMARY KEY, key_hash TEXT NOT NULL, key_hint TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
}
const cleanItems = (raw) => (Array.isArray(raw) ? raw : []).slice(0, 60).map((i) => ({
  name: String(i?.name || "").trim().slice(0, 120), quantity: Math.max(1, Math.min(99, parseInt(i?.quantity, 10) || 1)),
  special_instructions: i?.note || i?.special_instructions ? String(i.note || i.special_instructions).trim().slice(0, 200) : null,
})).filter((i) => i.name);
const ticketView = (t) => {
  const items = (t.items || []).map((i, n) => ({ id: `${t.id}-${n}`, ...i }));
  return { kind: "ticket", id: t.id, source: t.source, label: t.label, status: t.status === "new" ? "incoming" : t.status,
    created_at: t.created_at, accepted_at: t.accepted_at, customer_name: t.guest_name || t.label || "Guest", total: 0, tip: 0,
    delivery_type: t.source, special_instructions: t.notes, allergies: t.allergies,
    allergy_flags: allergyFlags(t.allergies, t.notes, ...items.map((i) => i.special_instructions)), allergy_checked_at: t.allergy_checked_at,
    prep_minutes: t.prep_minutes, ready_by: t.ready_by, done_at: t.done_at, items };
};
async function createTicket(restaurantId, body, via) {
  const source = String(body?.source || "");
  if (!TICKET_SOURCES.includes(source)) return { err: [400, `source must be one of: ${TICKET_SOURCES.join(", ")}`] };
  const items = cleanItems(body?.items);
  if (!items.length) return { err: [400, "Add at least one item."] };
  // A ticket made offline on the tablet carries its own id, so syncing it twice never makes two tickets.
  const id = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(body?.id || "")) ? String(body.id).toLowerCase() : uuidv4();
  if (body?.id) {
    const had = (await pool.query("SELECT * FROM kitchen_tickets WHERE id = $1", [id])).rows[0];
    if (had) return String(had.restaurant_id) === String(restaurantId) ? { t: had, existed: true } : { err: [409, "That ticket id is taken."] };
  }
  const ext = body?.external_ref ? String(body.external_ref).slice(0, 80) : null;
  try {
    const r = await pool.query(`INSERT INTO kitchen_tickets (id, restaurant_id, source, label, guest_name, items, notes, allergies, external_ref, created_via)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [id, restaurantId, source, body?.label ? String(body.label).slice(0, 60) : null, body?.guest_name ? String(body.guest_name).slice(0, 60) : null,
       JSON.stringify(items), body?.notes ? String(body.notes).slice(0, 300) : null, body?.allergies ? String(body.allergies).slice(0, 300) : null, ext, via]);
    const t = r.rows[0];
    io.to(`restaurant:${restaurantId}`).emit("new_order", { order_id: t.id, kind: "ticket" });
    return { t };
  } catch (e) {
    if (e.code === "23505") return { err: [409, "That ticket was already sent (same external_ref)."] };
    throw e;
  }
}
// From the kitchen screen: phone orders, walk-ins, or a ticket typed in from another app's tablet.
app.post("/api/kitchen/tickets", kitchenAuth, async (req, res) => {
  try {
    const rid = req.kitchenRestaurantId || req.body?.restaurant_id;
    if (!rid) return res.status(400).json({ error: "restaurant_id is required." });
    if (!(await needPremium(rid, res))) return;
    const { t, err, existed } = await createTicket(String(rid), req.body, req.kitchenWho);
    if (err) return res.status(err[0]).json({ error: err[1] });
    res.status(existed ? 200 : 201).json(ticketView(t));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// From the restaurant's own POS or ordering system: header X-Kitchen-Key (one key per restaurant, set by an admin).
const kitchenKeyAuth = async (req, res, next) => {
  const key = String(req.headers["x-kitchen-key"] || "");
  const m = /^bk_([0-9a-f-]{36})_([A-Za-z0-9]{32})$/.exec(key);
  if (!m) return res.status(401).json({ error: "Send your kitchen key in the X-Kitchen-Key header." });
  try {
    const row = (await pool.query("SELECT key_hash FROM kitchen_api_keys WHERE restaurant_id::text = $1", [m[1]])).rows[0];
    if (!row || !(await bcrypt.compare(m[2], row.key_hash))) return res.status(401).json({ error: "Kitchen key not recognised." });
    req.kitchenRestaurantId = m[1]; req.kitchenWho = `pos:${m[1]}`; next();
  } catch (e) { res.status(500).json({ error: e.message }); }
};
app.post("/api/kitchen/intake", kitchenKeyAuth, async (req, res) => {
  try {
    if (!(await needPremium(req.kitchenRestaurantId, res))) return;
    const { t, err } = await createTicket(req.kitchenRestaurantId, req.body, req.kitchenWho);
    if (err) return res.status(err[0]).json({ error: err[1] });
    res.status(201).json({ id: t.id, status: t.status });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post("/api/admin/restaurants/:id/kitchen-key", requireRole("admin"), async (req, res) => {
  try {
    const r = (await pool.query("SELECT id, name FROM restaurants WHERE id::text = $1", [req.params.id])).rows[0];
    if (!r) return res.status(404).json({ error: "Restaurant not found." });
    const secret = crypto.randomBytes(24).toString("base64").replace(/[^A-Za-z0-9]/g, "").padEnd(32, "x").slice(0, 32);
    await pool.query(`INSERT INTO kitchen_api_keys (restaurant_id, key_hash, key_hint) VALUES ($1,$2,$3)
      ON CONFLICT (restaurant_id) DO UPDATE SET key_hash = EXCLUDED.key_hash, key_hint = EXCLUDED.key_hint, created_at = NOW()`, [r.id, await bcrypt.hash(secret, 10), secret.slice(-4)]);
    res.json({ restaurant: r.name, key: `bk_${r.id}_${secret}`, note: "Shown once. Give it to the restaurant's POS provider; a new key replaces this one." });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post("/api/admin/restaurants/:id/kitchen-plan", requireRole("admin"), async (req, res) => {
  const plan = String(req.body?.plan || "");
  if (!KITCHEN_PLANS.includes(plan)) return res.status(400).json({ error: `plan must be one of: ${KITCHEN_PLANS.join(", ")}` });
  try {
    const r = (await pool.query("UPDATE restaurants SET kitchen_plan = $2 WHERE id::text = $1 RETURNING id, name, kitchen_plan", [req.params.id, plan])).rows[0];
    if (!r) return res.status(404).json({ error: "Restaurant not found." });
    console.log(`[KITCHEN PLAN] ${r.name} -> ${plan} by admin ${req.user.id}`);
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
const myTicket = async (req) => {
  const t = (await pool.query("SELECT * FROM kitchen_tickets WHERE id::text = $1", [req.params.id])).rows[0];
  if (!t) return { err: [404, "Ticket not found."] };
  if (req.kitchenRestaurantId && String(t.restaurant_id) !== req.kitchenRestaurantId) return { err: [403, "That ticket belongs to another restaurant."] };
  return { t };
};
const ticketAction = (fn) => async (req, res) => {
  try {
    const { t, err } = await myTicket(req); if (err) return res.status(err[0]).json({ error: err[1] });
    const out = await fn(t, req, res); if (!out) return;
    io.to(`restaurant:${out.restaurant_id}`).emit("order_update", { order_id: out.id, kind: "ticket", status: out.status });
    res.json(ticketView(out));
  } catch (e) { res.status(500).json({ error: e.message }); }
};
app.post("/api/kitchen/tickets/:id/allergy-checked", kitchenAuth, ticketAction(async (t) =>
  (await pool.query("UPDATE kitchen_tickets SET allergy_checked_at = COALESCE(allergy_checked_at, NOW()) WHERE id = $1 RETURNING *", [t.id])).rows[0]));
app.post("/api/kitchen/tickets/:id/accept", kitchenAuth, ticketAction(async (t, req, res) => {
  if (t.status !== "new") { res.status(409).json({ error: `This ticket is already ${t.status}.` }); return; }
  const mins = Number(req.body?.prep_minutes);
  if (!PREP_CHOICES.includes(mins)) { res.status(400).json({ error: "Pick a prep time.", code: "PREP_TIME_REQUIRED" }); return; }
  if (allergyFlags(t.allergies, t.notes, ...(t.items || []).map((i) => i.special_instructions)).length && !t.allergy_checked_at) {
    res.status(409).json({ error: "This ticket has an allergy note. Confirm the kitchen has read it first.", code: "ALLERGY_CHECK_REQUIRED" }); return; }
  return (await pool.query(`UPDATE kitchen_tickets SET status='preparing', accepted_at=NOW(), prep_minutes=$2::int, ready_by=NOW() + make_interval(mins => $2::int)
    WHERE id=$1 AND status='new' RETURNING *`, [t.id, mins])).rows[0];
}));
app.post("/api/kitchen/tickets/:id/more-time", kitchenAuth, ticketAction(async (t, req, res) => {
  const add = Number(req.body?.minutes || 5);
  if (t.status !== "preparing" || ![5, 10, 15].includes(add)) { res.status(409).json({ error: "Only tickets being prepared can get 5, 10 or 15 more minutes." }); return; }
  return (await pool.query(`UPDATE kitchen_tickets SET prep_minutes = COALESCE(prep_minutes,0) + $2::int,
    ready_by = GREATEST(COALESCE(ready_by, NOW()), NOW()) + make_interval(mins => $2::int) WHERE id=$1 RETURNING *`, [t.id, add])).rows[0];
}));
app.post("/api/kitchen/tickets/:id/ready", kitchenAuth, ticketAction(async (t, req, res) => {
  if (t.status !== "preparing") { res.status(409).json({ error: `This ticket is ${t.status}.` }); return; }
  return (await pool.query("UPDATE kitchen_tickets SET status='ready', ready_at=NOW() WHERE id=$1 RETURNING *", [t.id])).rows[0];
}));
// "Served" / "Picked up": clears it from the screen. Recall brings the last one back.
app.post("/api/kitchen/tickets/:id/done", kitchenAuth, ticketAction(async (t, req, res) => {
  if (t.status !== "ready") { res.status(409).json({ error: `This ticket is ${t.status}.` }); return; }
  return (await pool.query("UPDATE kitchen_tickets SET status='done', done_at=NOW() WHERE id=$1 RETURNING *", [t.id])).rows[0];
}));
app.post("/api/kitchen/tickets/:id/recall", kitchenAuth, ticketAction(async (t, req, res) => {
  if (t.status !== "done") { res.status(409).json({ error: "Only cleared tickets can be recalled." }); return; }
  return (await pool.query("UPDATE kitchen_tickets SET status='ready', done_at=NULL WHERE id=$1 RETURNING *", [t.id])).rows[0];
}));
app.post("/api/kitchen/tickets/:id/cancel", kitchenAuth, ticketAction(async (t, req, res) => {
  if (!["new", "preparing"].includes(t.status)) { res.status(409).json({ error: `This ticket is ${t.status}.` }); return; }
  return (await pool.query("UPDATE kitchen_tickets SET status='cancelled', cancel_reason=$2 WHERE id=$1 RETURNING *", [t.id, String(req.body?.reason || "Cancelled").slice(0, 120)])).rows[0];
}));
// The last cleared ticket, for the Recall button.
app.get("/api/kitchen/tickets/last-done", kitchenAuth, async (req, res) => {
  const rid = req.kitchenRestaurantId || req.query.restaurant_id;
  const t = (await pool.query("SELECT * FROM kitchen_tickets WHERE restaurant_id::text = $1 AND status='done' AND done_at IS NOT NULL ORDER BY done_at DESC LIMIT 1", [String(rid)])).rows[0];
  res.json(t ? ticketView(t) : null);
});

// ==================== ORDER HISTORY ====================
app.get("/api/orders/history", async (req, res) => {
  try {
    const { restaurant_id, start_date, end_date, status, limit = '50', offset = '0' } = req.query;
    
    if (!restaurant_id) {
      return res.status(400).json({ error: "restaurant_id is required" });
    }

    let query = `
      SELECT o.id, o.order_id, o.customer_name, o.status, o.subtotal, o.total, 
             o.delivery_fee, o.service_fee, o.tip, o.tax, o.created_at,
             o.customer_address, o.restaurant_id
      FROM orders o
      WHERE o.restaurant_id = $1
    `;
    const params = [restaurant_id];
    let paramIdx = 2;

    // Default to completed orders if no status specified
    if (status && status !== "all") {
      query += ` AND o.status = $${paramIdx}`;
      params.push(status);
      paramIdx++;
    } else {
      query += ` AND o.status IN ('delivered', 'processed', 'cancelled')`;
    }

    // Date range filter
    if (start_date) {
      query += ` AND o.created_at >= $${paramIdx}`;
      params.push(start_date);
      paramIdx++;
    }
    if (end_date) {
      query += ` AND o.created_at <= $${paramIdx}`;
      params.push(end_date);
      paramIdx++;
    }

    query += ` ORDER BY o.created_at DESC LIMIT $${paramIdx} OFFSET $${paramIdx + 1}`;
    params.push(parseInt(limit), parseInt(offset));

    const result = await pool.query(query, params);
    
    // Fetch items for each order
    const ordersWithItems = await Promise.all(
      result.rows.map(async (order) => {
        const itemsResult = await pool.query(
          `SELECT mi.name, oi.quantity, oi.unit_price, oi.special_instructions
           FROM order_items oi
           JOIN menu_items mi ON mi.id = oi.menu_item_id
           WHERE oi.order_id = $1`,
          [order.id]
        );
        return {
          ...order,
          items: itemsResult.rows,
          created_at: order.created_at,
        };
      })
    );

    res.json(ordersWithItems);
  } catch (err) {
    console.error("History error:", err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// ============================================
// RESTAURANT-TO-CUSTOMER MESSAGING
// ============================================

const createMessagesTable = async () => {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS order_messages (
        id            SERIAL PRIMARY KEY,
        order_id      VARCHAR(36) NOT NULL,
        restaurant_id VARCHAR(36),
        sender_type   VARCHAR(20) NOT NULL CHECK (sender_type IN ('restaurant','customer')),
        message       TEXT NOT NULL,
        message_type  VARCHAR(30) DEFAULT 'text' CHECK (message_type IN ('out_of_stock','delay','substitution','confirmation','custom')),
        status        VARCHAR(20) DEFAULT 'sent' CHECK (status IN ('sent','read','responded')),
        response      TEXT,
        created_at    TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      )
    `);
    console.log('[DB] order_messages table ready');
  } catch (err) {
    console.error('[DB] Failed to create order_messages table:', err.message);
    throw err;
  }
};

// POST /api/orders/:id/message — restaurant sends message to customer
app.post("/api/orders/:id/message", async (req, res) => {
  try {
    const { message, message_type = 'custom', sender_type = 'restaurant' } = req.body;
    const orderId = req.params.id;

    const orderCheck = await pool.query("SELECT * FROM orders WHERE id = $1", [orderId]);
    if (orderCheck.rows.length === 0) return res.status(404).json({ error: "Order not found" });
    const order = orderCheck.rows[0];

    const result = await pool.query(
      `INSERT INTO order_messages (order_id, restaurant_id, sender_type, message, message_type, status)
       VALUES ($1, $2, $3, $4, $5, 'sent') RETURNING *`,
      [orderId, order.restaurant_id, sender_type, message, message_type]
    );
    const msg = result.rows[0];

    io.to(`order:${orderId}`).emit("order_message", {
      order_id: orderId, message_id: msg.id, sender_type, message, message_type,
      restaurant_id: order.restaurant_id, created_at: msg.created_at
    });

    io.to(`restaurant:${order.restaurant_id}`).emit("message_sent", {
      order_id: orderId, message_id: msg.id, message, status: 'sent'
    });

    res.json({ success: true, message: msg });
  } catch (err) {
    console.error('[SEND MESSAGE]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/orders/:id/messages — get all messages for an order
app.get("/api/orders/:id/messages", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM order_messages WHERE order_id = $1 ORDER BY created_at ASC`,
      [req.params.id]
    );
    res.json({ messages: result.rows });
  } catch (err) {
    console.error('[GET MESSAGES]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/orders/:id/message/:messageId/respond — customer responds
app.post("/api/orders/:id/message/:messageId/respond", async (req, res) => {
  try {
    const { response } = req.body;
    const { id: orderId, messageId } = req.params;

    await pool.query(
      `UPDATE order_messages SET status = 'responded', response = $1 WHERE id = $2 AND order_id = $3`,
      [response, messageId, orderId]
    );

    const orderCheck = await pool.query("SELECT restaurant_id FROM orders WHERE id = $1", [orderId]);
    const restaurantId = orderCheck.rows[0]?.restaurant_id;

    io.to(`restaurant:${restaurantId}`).emit("message_response", {
      order_id: orderId, message_id: parseInt(messageId), response,
      responded_at: new Date().toISOString()
    });

    io.to(`order:${orderId}`).emit("message_response", {
      order_id: orderId, message_id: parseInt(messageId), response,
      responded_at: new Date().toISOString()
    });

    res.json({ success: true });
  } catch (err) {
    console.error('[MESSAGE RESPONSE]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/orders/:id/messages/read — mark messages as read
app.post("/api/orders/:id/messages/read", async (req, res) => {
  try {
    await pool.query(
      `UPDATE order_messages SET status = 'read' WHERE order_id = $1 AND sender_type = 'restaurant' AND status = 'sent'`,
      [req.params.id]
    );
    res.json({ success: true });
  } catch (err) {
    console.error('[MARK READ]', err);
    res.status(500).json({ error: err.message });
  }

});
registerPayAdminRoutes({ app, pool, auth, calculateDriverStatement, runtime });
registerShopDeliverRoutes({ app, pool, auth, runtime });

runStartupSafely({
  env: process.env,
  pool,
  migrate: async () => {
    await ensurePricingTables();
    await createDriverShiftsTable();
    await ensureUserVerificationColumns();
    await createMessagesTable();
    await ensureFoundingTables();
    await ensureBizTables();
    await ensureCancellationColumns();
    await ensureKitchenTables();
    await ensureTicketTables();
    await ensureDriverTierTable();
    await ensureMoneyTables();
    await ensureRestaurantApplicationsTable();
    await ensureKdsPinsTable();
    await ensureKdsHelpTable();
    await ensureDriverProfileTables();
    await ensureShopDeliverTables(pool);
  },
  backfill: fixDriverTipShare,
  listen: () => new Promise((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(PORT, () => {
      httpServer.off("error", reject);
      console.log(`Boufet API running on port ${PORT}`);
      console.log(`Health check: http://localhost:${PORT}/health`);
      console.log(`Environment: ${runtime.appEnv}`);
      startKeepalive();
      resolve();
    });
  }),
}).then(({ identity }) => {
  console.log(`[STARTUP] verified ${identity.appEnv} database ${identity.databaseName}`);
}).catch((error) => {
  console.error(`[STARTUP BLOCKED] ${error.code || "STARTUP_FAILED"}: ${error.message}`);
  process.exitCode = 1;
});

export { app, pool, io };
