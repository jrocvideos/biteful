// STAGING ONLY. Prepares an EMPTY, isolated staging database so the server's startup guard can verify it:
// applies sql/schema.sql and sql/pay-rules.sql, writes the boufet_runtime_identity marker ('staging'),
// and (optionally) creates a staging admin account. It refuses to run anywhere that could be production.
//
// Run (Railway staging service start command):  node scripts/staging-init.js && node src/server.js
// Needs: APP_ENV=staging, STAGING_INIT=true, DATABASE_URL, EXPECTED_DATABASE_NAME, EXPECTED_DATABASE_ID,
//        optional STAGING_ADMIN_EMAIL + STAGING_ADMIN_PASSWORD.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import pkg from "pg";
import bcrypt from "bcryptjs";
const { Pool } = pkg;

const PRODUCTION_RAILWAY_PROJECT_ID = "e6a1e7df-7724-4d54-8349-29869930d578"; // grateful-empathy (live)
const die = (msg) => { console.error(`[STAGING-INIT] REFUSED: ${msg}`); process.exit(1); };

if (process.env.STAGING_INIT !== "true") { console.log("[STAGING-INIT] skipped (STAGING_INIT is not 'true')"); process.exit(0); }
if (process.env.APP_ENV !== "staging") die("APP_ENV must be 'staging'.");
if (process.env.RAILWAY_PROJECT_ID === PRODUCTION_RAILWAY_PROJECT_ID) die("this is the production Railway project.");
if (process.env.ALLOW_EXTERNAL_SIDE_EFFECTS === "true") die("ALLOW_EXTERNAL_SIDE_EFFECTS must not be set in staging.");
const dbId = String(process.env.EXPECTED_DATABASE_ID || "");
if (!/^[0-9a-f-]{36}$/i.test(dbId)) die("EXPECTED_DATABASE_ID must be a UUID.");

const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: /sslmode=require|railway/.test(process.env.DATABASE_URL || "") && !/railway\.internal/.test(process.env.DATABASE_URL || "") ? { rejectUnauthorized: false } : false });
const here = path.dirname(fileURLToPath(import.meta.url));
try {
  const id = (await pool.query("SELECT current_database() AS db, inet_server_addr()::text AS addr")).rows[0];
  console.log(`[STAGING-INIT] connected: database=${id.db} server=${id.addr || "socket"}`);
  if (id.db !== process.env.EXPECTED_DATABASE_NAME) die(`database is '${id.db}', expected '${process.env.EXPECTED_DATABASE_NAME}'.`);
  // An existing marker must already say staging with this ID; anything else (production, other ID) stops here.
  const hasMarker = (await pool.query("SELECT to_regclass('public.boufet_runtime_identity') IS NOT NULL AS t")).rows[0].t;
  if (hasMarker) {
    const m = (await pool.query("SELECT environment, database_id::text AS id FROM boufet_runtime_identity")).rows;
    if (m.length && (m[0].environment !== "staging" || m[0].id !== dbId)) die(`database is marked '${m[0].environment}' (${m[0].id}).`);
  } else {
    // No marker: only an EMPTY database (no orders table yet) may be initialised.
    const hasOrders = (await pool.query("SELECT to_regclass('public.orders') IS NOT NULL AS t")).rows[0].t;
    if (hasOrders) die("database already has app tables but no staging marker — it may be a copy of production.");
  }
  await pool.query(fs.readFileSync(path.join(here, "..", "sql", "schema.sql"), "utf8"));
  console.log("[STAGING-INIT] applied sql/schema.sql");
  // Make the staging tables match production's current columns (production evolved past schema.sql).
  const hasBoufetNet = (await pool.query("SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='boufet_net'")).rowCount;
  if (hasBoufetNet) await pool.query("ALTER TABLE orders RENAME COLUMN boufet_net TO biteful_net");
  for (const c of ["driver_name TEXT", "customer_name TEXT", "total_cents BIGINT", "commission_cents BIGINT", "biteful_net_cents BIGINT",
    "lifecycle_status TEXT", "payment_status TEXT", "province TEXT", "fee_breakdown JSONB"]) await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS ${c}`);
  await pool.query("ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS province TEXT");
  console.log("[STAGING-INIT] columns aligned with production");
  await pool.query(fs.readFileSync(path.join(here, "..", "sql", "pay-rules.sql"), "utf8"));
  console.log("[STAGING-INIT] applied sql/pay-rules.sql");
  await pool.query(`INSERT INTO boufet_runtime_identity (singleton, environment, database_id) VALUES (TRUE, 'staging', $1)
                    ON CONFLICT (singleton) DO NOTHING`, [dbId]);
  const m = (await pool.query("SELECT environment, database_id::text AS id FROM boufet_runtime_identity")).rows[0];
  if (m.environment !== "staging" || m.id !== dbId) die("marker check failed after insert.");
  console.log(`[STAGING-INIT] marker: environment=${m.environment} database_id=${m.id}`);
  const email = String(process.env.STAGING_ADMIN_EMAIL || "").trim().toLowerCase();
  if (email && process.env.STAGING_ADMIN_PASSWORD) {
    const hash = await bcrypt.hash(process.env.STAGING_ADMIN_PASSWORD, 10);
    await pool.query(`INSERT INTO users (email, password_hash, first_name, last_name, role) VALUES ($1, $2, 'Staging', 'Admin', 'admin')
                      ON CONFLICT (email) DO UPDATE SET role = 'admin', password_hash = EXCLUDED.password_hash`, [email, hash]);
    console.log(`[STAGING-INIT] staging admin ready: ${email}`);
  }
  if (process.env.STAGING_SEED_TEST_DATA === "true") {
    // Two TEST restaurants with fixed IDs for the smoke test: one in BC, one in Alberta (no pay rule → must be blocked).
    for (const [rid, mid, name, prov] of [["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "STAGING TEST Kitchen (BC)", "BC"],
                                         ["33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444", "STAGING TEST Kitchen (AB)", "AB"]]) {
      await pool.query("ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS province TEXT");
      await pool.query("ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS country TEXT");
      await pool.query(`INSERT INTO restaurants (id, name, address, commission_rate, is_active, province, country) VALUES ($1,$2,'Staging only',20,TRUE,$3,'CA')
                        ON CONFLICT (id) DO NOTHING`, [rid, name, prov]);
      await pool.query(`INSERT INTO menu_items (id, restaurant_id, name, price, is_available) VALUES ($1,$2,'Test meal',20.00,TRUE) ON CONFLICT (id) DO NOTHING`, [mid, rid]);
    }
    // Kitchen PIN for the BC test kitchen (staging only; the hash is all that's stored).
    await pool.query(`CREATE TABLE IF NOT EXISTS kds_pins (restaurant_id UUID PRIMARY KEY REFERENCES restaurants(id) ON DELETE CASCADE, pin_hash TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    await pool.query(`ALTER TABLE kds_pins ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
    const kdsHash = await bcrypt.hash(process.env.STAGING_KDS_PIN || "246813", 10);
    await pool.query(`INSERT INTO kds_pins (restaurant_id, pin_hash) VALUES ($1,$2)
                      ON CONFLICT (restaurant_id) DO UPDATE SET pin_hash = EXCLUDED.pin_hash`, ["11111111-1111-4111-8111-111111111111", kdsHash]);
    // The BC test kitchen is on Premium (every order source); the AB one stays on the free partner plan.
    await pool.query(`ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS kitchen_plan TEXT NOT NULL DEFAULT 'partner'`);
    await pool.query(`UPDATE restaurants SET kitchen_plan = 'premium' WHERE id = $1`, ["11111111-1111-4111-8111-111111111111"]);
    console.log("[STAGING-INIT] test restaurants ready (BC and AB)");
  }
} catch (err) { die(err.message); } finally { await pool.end().catch(() => {}); }
