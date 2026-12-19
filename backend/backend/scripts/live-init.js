// Prepares an EXISTING database (production, or a rehearsal copy of it) for the current server:
//  1. checks it is the database we expect (name + identity marker),
//  2. applies sql/pay-rules.sql (idempotent: tables, triggers, DRAFT pay rules; nothing is approved here),
//  3. writes the boufet_runtime_identity marker if it is missing,
//  4. sets kitchen screen PINs from KDS_PINS_JSON ({"123456": {"id": "<restaurant uuid>", "name": "..."}}), stored hashed.
// It never deletes or edits orders, users, statements or restaurants.
//
// Run before the server:  node scripts/live-init.js && node src/server.js
// Needs: LIVE_INIT=true, APP_ENV (production | staging), DATABASE_URL, EXPECTED_DATABASE_NAME, EXPECTED_DATABASE_ID.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import pkg from "pg";
import bcrypt from "bcryptjs";
const { Pool } = pkg;

const PRODUCTION_RAILWAY_PROJECT_ID = "e6a1e7df-7724-4d54-8349-29869930d578"; // grateful-empathy (live)
const die = (msg) => { console.error(`[LIVE-INIT] REFUSED: ${msg}`); process.exit(1); };

if (process.env.LIVE_INIT !== "true") { console.log("[LIVE-INIT] skipped (LIVE_INIT is not 'true')"); process.exit(0); }
const appEnv = String(process.env.APP_ENV || "");
if (!["production", "staging"].includes(appEnv)) die("APP_ENV must be 'production' or 'staging'.");
const inProdProject = process.env.RAILWAY_PROJECT_ID === PRODUCTION_RAILWAY_PROJECT_ID;
if (appEnv === "production" && !inProdProject) die("APP_ENV=production outside the production Railway project.");
if (appEnv === "staging" && inProdProject) die("APP_ENV=staging inside the production Railway project.");
const dbId = String(process.env.EXPECTED_DATABASE_ID || "");
if (!/^[0-9a-f-]{36}$/i.test(dbId)) die("EXPECTED_DATABASE_ID must be a UUID.");

const url = process.env.DATABASE_URL || "";
const pool = new Pool({ connectionString: url });
const here = path.dirname(fileURLToPath(import.meta.url));
try {
  const id = (await pool.query("SELECT current_database() AS db")).rows[0];
  console.log(`[LIVE-INIT] connected: database=${id.db} env=${appEnv}`);
  if (id.db !== process.env.EXPECTED_DATABASE_NAME) die(`database is '${id.db}', expected '${process.env.EXPECTED_DATABASE_NAME}'.`);
  const hasOrders = (await pool.query("SELECT to_regclass('public.orders') IS NOT NULL AS t")).rows[0].t;
  if (!hasOrders) die("this database has no app tables. live-init is for an existing database; use staging-init for an empty one.");

  const hasMarker = (await pool.query("SELECT to_regclass('public.boufet_runtime_identity') IS NOT NULL AS t")).rows[0].t;
  if (hasMarker) {
    const m = (await pool.query("SELECT environment, database_id::text AS id FROM boufet_runtime_identity")).rows;
    if (m.length && (m[0].environment !== appEnv || m[0].id !== dbId)) die(`database is already marked '${m[0].environment}' (${m[0].id}).`);
  }
  const counts = async () => (await pool.query(`SELECT
      (SELECT count(*) FROM orders)::int AS orders, (SELECT count(*) FROM users)::int AS users,
      (SELECT count(*) FROM restaurants)::int AS restaurants`)).rows[0];
  const before = await counts();
  console.log(`[LIVE-INIT] before: ${JSON.stringify(before)}`);

  await pool.query(fs.readFileSync(path.join(here, "..", "sql", "pay-rules.sql"), "utf8"));
  console.log("[LIVE-INIT] applied sql/pay-rules.sql (draft rules only; none approved)");
  await pool.query(`INSERT INTO boufet_runtime_identity (singleton, environment, database_id) VALUES (TRUE, $1, $2)
                    ON CONFLICT (singleton) DO NOTHING`, [appEnv, dbId]);
  const m = (await pool.query("SELECT environment, database_id::text AS id FROM boufet_runtime_identity")).rows[0];
  if (m.environment !== appEnv || m.id !== dbId) die("marker check failed after insert.");
  console.log(`[LIVE-INIT] marker ok: environment=${m.environment}`);

  await pool.query(`CREATE TABLE IF NOT EXISTS kds_pins (
    restaurant_id UUID PRIMARY KEY REFERENCES restaurants(id) ON DELETE CASCADE,
    pin_hash TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  let pins = {};
  try { pins = JSON.parse(process.env.KDS_PINS_JSON || "{}") || {}; } catch { console.warn("[LIVE-INIT] KDS_PINS_JSON is not valid JSON; no PINs set"); }
  for (const [pin, r] of Object.entries(pins)) {
    if (!/^\d{6}$/.test(pin) || !/^[0-9a-f-]{36}$/i.test(String(r?.id || ""))) { console.warn("[LIVE-INIT] skipped a PIN entry that is not 6 digits + restaurant id"); continue; }
    const exists = (await pool.query("SELECT name FROM restaurants WHERE id = $1", [r.id])).rows[0];
    if (!exists) { console.warn(`[LIVE-INIT] no restaurant ${r.id}; PIN not set`); continue; }
    const cur = (await pool.query("SELECT pin_hash FROM kds_pins WHERE restaurant_id = $1", [r.id])).rows[0];
    if (cur && (await bcrypt.compare(pin, cur.pin_hash))) continue;
    await pool.query(`INSERT INTO kds_pins (restaurant_id, pin_hash, updated_at) VALUES ($1, $2, NOW())
                      ON CONFLICT (restaurant_id) DO UPDATE SET pin_hash = EXCLUDED.pin_hash, updated_at = NOW()`, [r.id, await bcrypt.hash(pin, 10)]);
    console.log(`[LIVE-INIT] kitchen PIN set for ${exists.name}`);
  }
  const after = await counts();
  if (after.orders !== before.orders || after.users !== before.users || after.restaurants !== before.restaurants) die(`row counts changed: ${JSON.stringify(after)}`);
  console.log(`[LIVE-INIT] done; orders/users/restaurants unchanged: ${JSON.stringify(after)}`);
} catch (e) {
  die(e.message);
} finally {
  await pool.end().catch(() => {});
}
