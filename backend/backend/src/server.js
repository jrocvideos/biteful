import dotenv from "dotenv";
dotenv.config();

import express from "express";
import cors from "cors";
import pkg from "pg";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { v4 as uuidv4 } from "uuid";
import crypto from "crypto";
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

const runtime = resolveRuntimeConfig(process.env);
const { Pool } = pkg;
const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: { origin: ["https://boufet-kds-app.vercel.app", "https://boufet-kds-standalone.vercel.app", "https://biteful.vercel.app", "https://boufet.com", "https://www.boufet.com", "http://localhost:5173", "https://localhost", "capacitor://localhost", "https://boufet-driver-standalone.vercel.app"], methods: ["GET", "POST"], credentials: true },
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
// RESEND_API_KEY (preferred) or SENDGRID_API_KEY. The sender is FROM_EMAIL and must be verified
// with that provider. Throws on failure so callers can log the reason.
const sendEmail = async ({ to, subject, html, text }) => {
  assertExternalSideEffectAllowed(runtime);
  const fromAddr = process.env.FROM_EMAIL || process.env.NOTIFY_EMAIL_1 || "friendlyconcierge@protonmail.com";
  const recipients = String(to).split(",").map((t) => t.trim()).filter(Boolean);
  if (process.env.RESEND_API_KEY) {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: `Boufet <${fromAddr}>`, to: recipients, subject, html, text }),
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
        subject,
        content,
      }),
    });
    if (!r.ok) throw new Error(`SendGrid ${r.status}: ${(await r.text()).slice(0, 300)}`);
    return;
  }
  throw new Error("No email service configured: set RESEND_API_KEY (or SENDGRID_API_KEY) and FROM_EMAIL on Railway");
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
  } catch (err) {
    console.error("Email error:", err.message);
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

app.use(cors({ origin: ["https://boufet-kds-app.vercel.app", "https://boufet-kds-standalone.vercel.app", "https://biteful.vercel.app", "https://boufet.com", "https://www.boufet.com", "http://localhost:5173", "https://localhost", "capacitor://localhost", "http://localhost:19006", "https://boufet-driver-standalone.vercel.app"], credentials: true }));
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
    if (kdsSecret === (process.env.KDS_SECRET || "BoufetKDS2026")) { req.isKds = true; return next(); }
    return res.status(401).json({ error: "Invalid KDS secret" });
  }
  try {
    const token = req.headers.authorization?.split(" ")[1];
    const decoded = jwt.verify(token, JWT_SECRET);
    if (!["driver", "admin", "restaurant"].includes(decoded.role)) return res.status(403).json({ error: "Not allowed" });
    req.user = decoded;
    next();
  } catch (e) {
    res.status(401).json({ error: "Unauthorized" });
  }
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
    };
    io.emit("new_order", orderPayload);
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
    if (jobOrder) io.emit("new_job", jobPayloadFor(jobOrder));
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
    const driverName = req.body.driver_name || req.user.first_name || "Boufet Driver";
    const result = await pool.query(
      "UPDATE orders SET status = 'driver_assigned', driver_id = $2, driver_name = $3, driver_accepted_at = NOW() WHERE id = $1 AND status NOT IN ('driver_assigned','driver_at_restaurant','picked_up','out_for_delivery','arrived','delivered','cancelled') RETURNING id",
      [req.params.id, driverId, driverName]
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
  
  try {
    let settlement = null;
    if (status === 'delivered' || status === 'cancelled') {
      settlement = await settleDriverOrder(pool, {
        orderId: req.params.id,
        status,
        engagedDistance: req.body.engaged_distance,
        distanceUnit: req.body.distance_unit,
        transportMode: req.body.transport_mode,
        perTripPolicyTopUp: runtime.perTripPolicyTopUp,
      });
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
          io.to('drivers_online').emit('new_job', jobPayload);
          io.emit('new_job', jobPayload);
          console.log('new_job emitted for order:', req.params.id);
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
  const { restaurantName, ownerName, email, phone, address, cuisine, avgMonthlyOrders, message } = req.body;
  try {
    // Save to DB
    await pool.query(
      "INSERT INTO restaurant_applications (id, restaurant_name, owner_name, email, phone, address, cuisine, avg_monthly_orders, message, status, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending',NOW()) ON CONFLICT DO NOTHING",
      [uuidv4(), restaurantName, ownerName, email, phone, address, cuisine, avgMonthlyOrders || 0, message || ""]
    ).catch(() => {}); // Table may not exist yet, dont block

    // Send email notification
    await sendRestaurantAlert({ restaurantName, ownerName, email, phone, address, cuisine, avgMonthlyOrders, message });

    res.json({ success: true, message: "Application received. Our team will contact you within 24 hours." });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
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
        "UPDATE orders SET driver_lat = $1, driver_lng = $2 WHERE driver_id = $3 AND status IN ('driver_assigned','driver_at_restaurant','picked_up','out_for_delivery','arrived') RETURNING id",
        [lat, lng, driver.driver_id]
      );
      for (const row of r.rows) io.to("order:" + row.id).emit("driver_location", { order_id: row.id, lat, lng });
    } catch (e) {
      // driver_id may not be a user UUID (signed-out driver); skip
    }
  });

  socket.on('disconnect', () => {
    onlineDrivers.delete(socket.id);
    console.log('Socket ' + socket.id + ' disconnected. Drivers left: ' + onlineDrivers.size);
  });
});

app.post('/api/orders/:id/ready-for-pickup', async (req, res) => {
  try {
    const orderId = req.params.id;
    const orderResult = await pool.query('SELECT * FROM orders WHERE id = $1', [orderId]);
    const order = orderResult.rows[0];
    if (!order) return res.status(404).json({ error: 'Order not found' });
    await requireOrderPayRule(pool, order, new Date());

    await pool.query('UPDATE orders SET status = $1 WHERE id = $2', ['ready', orderId]);
    io.emit('order_update', { order_id: orderId, status: 'ready', message: 'Ready for Pickup' });

    let driverOfferSuppressed = false;
    if (order.order_type === 'delivery' || !order.order_type) {
      if (runtime.externalSideEffects) {
        assertExternalSideEffectAllowed(runtime, { user: { id: order.customer_id } });
        const jobPayload = jobPayloadFor((await loadJobOrder(orderId)) || order);
        activeOrders.set(orderId, jobPayload);
        io.to('drivers_online').emit('new_job', jobPayload);
        console.log('Emitted new_job for ' + orderId + ' to ' + onlineDrivers.size + ' drivers');
      } else {
        driverOfferSuppressed = true;
        console.log(`[DRIVER OFFER SUPPRESSED] ${runtime.appEnv} order ${orderId}`);
      }
    }

    res.json({ success: true, status: 'ready', drivers_notified: driverOfferSuppressed ? 0 : onlineDrivers.size, driver_offer_suppressed: driverOfferSuppressed });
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

// REJECT ORDER (restaurant declines incoming order)
app.post("/api/orders/:id/reject", async (req, res) => {
  const { reason } = req.body;
  const orderId = req.params.id;
  const validReasons = [
    'Item Unavailable',
    'Restaurant Too Busy',
    'Closing Soon',
    'Kitchen Issue',
    'Order Too Large',
    'Other',
    'Restaurant is closed',
    'No time to prepare',
    'Out of ingredients',
    'Kitchen at capacity',
  ];
  
  if (!validReasons.includes(reason)) {
    return res.status(400).json({ error: "Invalid rejection reason" });
  }
  
  try {
    const result = await pool.query(
      "UPDATE orders SET status = 'cancelled', cancelled_at = NOW(), cancellation_reason = $1 WHERE id = $2 AND status = 'pending_payment' RETURNING *",
      [reason, orderId]
    );
    
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Order not found or already processed" });
    }
    
    const order = result.rows[0];
    
    // Notify customer via socket
    io.to(`customer:${order.customer_id}`).emit("order_rejected", {
      order_id: orderId,
      reason: reason,
      message: `Your order was rejected: ${reason}`
    });
    
    // Broadcast to KDS to remove the order
    io.emit("order_update", {
      order_id: orderId,
      status: "cancelled",
      cancellation_reason: reason
    });
    
    res.json({ success: true, order_id: orderId, status: "cancelled", reason });
  } catch (err) {
    console.error("POST /api/orders/:id/reject error:", err);
    res.status(500).json({ error: err.message });
  }
});



// KDS PIN verification
const KDS_PINS = {
  "4821": { id: "bd67f62d-cdd9-4541-b6cd-d140be14fe1a", name: "Cuba Street Food" },
  "7392": { id: "5a3ac06e-7a5d-4e5c-ba4c-4dac89a2e79d", name: "Papa Johns" },
  "1056": { id: "cb8b55eb-118b-4895-9277-93847a329533", name: "Burger Vault" },
};

app.post("/api/kds/verify-pin", async (req, res) => {
  const { pin } = req.body;
  const restaurant = KDS_PINS[pin];
  if (!restaurant) return res.status(401).json({ error: "Invalid PIN" });
  const token = jwt.sign(
    { restaurant_id: restaurant.id, type: "kds" },
    JWT_SECRET,
    { expiresIn: "7d" }
  );
  res.json({ restaurant_id: restaurant.id, name: restaurant.name, token });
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
