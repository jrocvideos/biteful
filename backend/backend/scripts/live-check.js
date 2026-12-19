// Checks a running Boufet API end to end WITHOUT changing anything (safe on production):
// health, restaurants, location lookup, kitchen PIN sign-in + order board, driver endpoints need sign-in,
// and that ordering stays paused while no driver-pay rule is approved.
// Usage: BASE_URL=https://api.boufet.com CHECK_KDS_PIN=123456 node scripts/live-check.js
const BASE = String(process.env.BASE_URL || "").replace(/\/+$/, "");
if (!BASE) { console.error("[CHECK] set BASE_URL"); process.exit(1); }
let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => { cond ? pass++ : fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? `  — ${extra}` : ""}`); };
const call = async (method, path, body, token) => {
  try {
    const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const t = await r.text(); let b = null; try { b = JSON.parse(t); } catch { b = t; }
    return { s: r.status, b };
  } catch (e) { return { s: 0, b: { error: e.message } }; }
};

const h = await call("GET", "/health");
ok("API is up", h.s === 200, `${h.s}`);
const rs = await call("GET", "/api/restaurants");
const list = Array.isArray(rs.b) ? rs.b : rs.b?.restaurants || [];
ok("Restaurants load", rs.s === 200 && list.length > 0, `${rs.s} · ${list.length} restaurants`);
const geo = await call("GET", "/api/geo/postal?code=V7S1B7");
ok("Location search finds a Vancouver postal code", geo.s === 200 && geo.b?.country === "CA", `${geo.s} ${geo.b?.locality || geo.b?.error || ""}`);
if (list[0]?.id) {
  const menu = await call("GET", `/api/restaurants/${list[0].id}/menu`);
  ok("A restaurant menu loads", menu.s === 200, `${menu.s}`);
  const q = await call("GET", `/api/pricing/quote?restaurant_id=${list[0].id}&subtotal=40&delivery_time=asap&tip=0`);
  ok("Checkout prices calculate from the server", q.s === 200 && Number(q.b?.subtotal) === 40, `${q.s} subtotal=${q.b?.subtotal} total=${q.b?.total}`);
}
if (process.env.CHECK_KDS_PIN) {
  const k = await call("POST", "/api/kds/verify-pin", { pin: process.env.CHECK_KDS_PIN });
  ok("Kitchen screen signs in with its 6-digit PIN", k.s === 200 && !!k.b?.token, `${k.s} ${k.b?.name || k.b?.error || ""}`);
  if (k.b?.token) {
    const feed = await call("GET", "/api/kitchen/orders", null, k.b.token);
    ok("Kitchen order board loads", feed.s === 200, `${feed.s}`);
  }
}
ok("Driver earnings need a sign-in", (await call("GET", "/api/drivers/earnings")).s === 401);
const order = await call("POST", "/api/orders", { restaurant_id: list[0]?.id, items: [] });
ok("Orders need a sign-in", order.s === 401, `${order.s}`);
const st = await call("GET", "/api/ordering-status?province=BC");
ok(`Ordering status answers (${process.env.EXPECT_ORDERING_OPEN === "true" ? "open" : "paused until BC pay rule approval"})`,
  st.s === 200 && st.b?.open === (process.env.EXPECT_ORDERING_OPEN === "true"), JSON.stringify(st.b));

console.log(`\n[CHECK] ${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
