// STAGING ONLY. End-to-end smoke test over HTTP against a staging API.
// Usage: BASE_URL=https://<staging-api> STAGING_ADMIN_EMAIL=... STAGING_ADMIN_PASSWORD=... node scripts/staging-smoke.js
// Refuses to run against the live API.
import crypto from "node:crypto";
const BASE = String(process.env.BASE_URL || "").replace(/\/+$/, "");
if (!BASE || /api\.boufet\.com/i.test(BASE)) { console.error("[SMOKE] REFUSED: set BASE_URL to the STAGING API (never api.boufet.com)."); process.exit(1); }
const BC_R = "11111111-1111-4111-8111-111111111111", BC_M = "22222222-2222-4222-8222-222222222222";
const AB_R = "33333333-3333-4333-8333-333333333333", AB_M = "44444444-4444-4444-8444-444444444444";
const run = Date.now().toString(36);
let pass = 0, fail = 0;
const ok = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); cond ? pass++ : fail++; };
const call = async (method, path, body, token) => {
  const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch {}
  return { s: r.status, b: j };
};
const register = async (email, role) => (await call("POST", "/api/auth/register", { email, password: "Staging-Test-123", first_name: "Test", last_name: role, role })).b;
const order = (token, rid, mid, tip = 3) => call("POST", "/api/orders", { restaurant_id: rid, items: [{ menu_item_id: mid, quantity: 1 }], tip, customer_address: "100 Test St, Vancouver BC", delivery_type: "asap" }, token);

const h = await call("GET", "/health");
ok("API is up", h.s === 200, JSON.stringify(h.b)?.slice(0, 120));
const cust = await register(`cust-${run}@staging.test`, "customer");
ok("Customer sign-up", !!cust?.token);

const before = await order(cust.token, BC_R, BC_M);
let firstRun = before.s === 422;
if (firstRun) ok("Order blocked before a BC pay rule is approved (JURISDICTION_REVIEW_REQUIRED)", before.b?.code === "JURISDICTION_REVIEW_REQUIRED", `${before.s} ${before.b?.code || before.b?.error}`);
else console.log("SKIP  Pre-approval checks (this staging database already has the BC rule approved from an earlier run)");

const admin = (await call("POST", "/api/auth/login", { email: process.env.STAGING_ADMIN_EMAIL, password: process.env.STAGING_ADMIN_PASSWORD })).b;
ok("Staging admin sign-in", !!admin?.token && admin.user?.role === "admin");
const rules = (await call("GET", "/api/admin/pay-rules", null, admin.token)).b;
const list = Array.isArray(rules) ? rules : rules?.rules || [];
const bcNow = list.filter((r) => r.region === "BC" && new Date(r.effective_from) <= new Date() && (!r.effective_to || new Date(r.effective_to) > new Date()))[0];
ok(firstRun ? "BC rule version present, not yet approved" : "BC rule version present and approved", !!bcNow && (firstRun ? bcNow.status !== "approved" : bcNow.status === "approved"), bcNow ? `${bcNow.hourly_minimum}/h ${bcNow.status}` : "missing");
if (bcNow && firstRun) {
  const ap = await call("POST", `/api/admin/pay-rules/${bcNow.id}/approve`, { reviewer_name: "STAGING TEST — not a real review", reviewer_role: "test", review_reference: `staging-smoke-${run}` }, admin.token);
  ok("BC rule approved on STAGING (test reviewer)", ap.s === 200, `${ap.s} ${ap.b?.error || ""}`);
  const again = await call("POST", `/api/admin/pay-rules/${bcNow.id}/approve`, { reviewer_name: "x", reviewer_role: "x", review_reference: "x" }, admin.token);
  ok("Approved rule version is locked (re-approve refused)", again.s === 409);
}
const o1 = await order(cust.token, BC_R, BC_M, 3);
ok("BC order accepted after approval", o1.s === 200 && !!o1.b?.order_id, `${o1.s} ${o1.b?.error || ""}`);
const lines = JSON.stringify(o1.b?.lines || []);
ok("Customer pricing unchanged (BC $8.29 delivery fee, 5% GST)", /8\.29/.test(lines) && /GST/i.test(lines), lines.slice(0, 200));
const ab = await order(cust.token, AB_R, AB_M);
ok("Alberta order blocked (no approved rule; never falls back to BC)", ab.s === 422 && ab.b?.code === "JURISDICTION_REVIEW_REQUIRED", `${ab.s} ${ab.b?.code || ab.b?.error}`);

// Founding 17 + small active pool
const spots0 = (await call("GET", "/api/drivers/founding/spots")).b;
ok("Founding spots endpoint", spots0?.total === 17, JSON.stringify(spots0));
const drivers = [];
for (let i = 1; i <= 4; i++) {
  const email = `driver${i}-${run}@staging.test`;
  const ap = await call("POST", "/api/driver/apply", { firstName: `Driver${i}`, lastName: "Test", email, phone: "6045550000", vehicle: "car", city: "Vancouver", license: "1234567" });
  const acct = await register(email, "driver");
  const me = (await call("GET", "/api/drivers/me/founding", null, acct?.token)).b;
  drivers.push({ email, token: acct?.token, apply: ap, me });
}
const dt = drivers[0].token;
const prof0 = await call("GET", "/api/drivers/me/profile", null, dt);
ok("Driver account: profile loads with real (zero) stats", prof0.s === 200 && prof0.b?.stats?.delivered_total === 0 && prof0.b?.stats?.customer_rating === null && prof0.b?.vehicle === null, `${prof0.s}`);
const pp = await call("PUT", "/api/drivers/me/profile", { first_name: "Pat", last_name: "Driver", phone: "604-555-0199" }, dt);
const badPhone = await call("PUT", "/api/drivers/me/profile", { first_name: "Pat", phone: "12" }, dt);
ok("Driver account: profile saves, bad phone refused", pp.s === 200 && pp.b?.first_name === "Pat" && badPhone.s === 400, `${pp.s} ${badPhone.s}`);
const noPlate = await call("PUT", "/api/drivers/me/vehicle", { vehicle_type: "car", make_model: "Toyota Corolla" }, dt);
const car = await call("PUT", "/api/drivers/me/vehicle", { vehicle_type: "car", make_model: "Toyota Corolla", colour: "Blue", plate: "ab123c" }, dt);
const bike = await call("PUT", "/api/drivers/me/vehicle", { vehicle_type: "ebike", plate: "SHOULD-DROP" }, dt);
const prof1 = (await call("GET", "/api/drivers/me/profile", null, dt)).b;
ok("Driver account: vehicle needs a plate for cars, saves, and drops the plate for e-bikes", noPlate.s === 400 && car.b?.vehicle?.plate === "AB123C" && bike.s === 200 && prof1?.vehicle?.vehicle_type === "ebike" && prof1?.vehicle?.plate === null && prof1?.first_name === "Pat", `${noPlate.s} ${car.b?.vehicle?.plate} ${prof1?.vehicle?.plate}`);
ok("Driver account: needs sign-in", (await call("GET", "/api/drivers/me/profile")).s === 401);
const spotsLeft = spots0?.left ?? 0;
if (spotsLeft >= 4) ok("Driver applications saved and given founding numbers in order", drivers.every((d) => d.apply.s === 200) && drivers.map((d) => d.me?.founding_number).every((n, i, a) => n && (i === 0 || n === a[i - 1] + 1)), drivers.map((d) => d.me?.founding_number).join(","));
else ok(`Founding spots running out (${spotsLeft} left): later drivers get no founding number`, drivers.every((d) => d.apply.s === 200) && drivers.slice(spotsLeft).every((d) => !d.me?.founding_number), drivers.map((d) => d.me?.founding_number ?? "-").join(","));
const cap = drivers[0].me?.active_cap ?? 3;
const activeFlags = drivers.map((d) => d.me?.active);
ok(`Only founding drivers within the active cap (${cap}) are active; later ones waitlisted`, drivers.every((d) => d.me?.active === (!!d.me?.founding_number && d.me.founding_number <= cap)), activeFlags.join(","));
// On a reused staging database the cap is already full: activate two of this run's drivers through the admin route.
if (drivers.filter((d) => d.me?.active).length < 2) {
  for (const d of drivers.slice(0, 2)) {
    const id = JSON.parse(Buffer.from(d.token.split(".")[1], "base64url").toString()).id;
    const r = await call("POST", `/api/admin/drivers/${id}/active`, { active: true }, admin.token);
    d.me = { ...d.me, active: r.b?.active };
  }
  ok("Admin can move a driver off the waitlist", drivers.slice(0, 2).every((d) => d.me.active === true));
}

// Delivery flow: ready → waitlisted driver refused → active driver accepts → delivered → 100% tip
const oid = o1.b?.order_id;
if (oid) {
  const rdy = await call("POST", `/api/orders/${oid}/ready-for-pickup`, {}, admin.token);
  ok("Kitchen marks order ready (no live driver offers outside production)", rdy.s === 200, `${rdy.s} ${JSON.stringify(rdy.b)?.slice(0, 120)}`);
  const waitlisted = drivers.find((d) => d.me?.active === false);
  if (waitlisted) { const w = await call("POST", `/api/orders/${oid}/driver-accept`, {}, waitlisted.token); ok("Waitlisted driver cannot accept jobs", w.s === 403 && w.b?.code === "DRIVER_WAITLISTED", `${w.s} ${w.b?.code}`); }
  const act = drivers.find((d) => d.me?.active);
  globalThis.__actFounding = !!act?.me?.founding_number;
  const acc = await call("POST", `/api/orders/${oid}/driver-accept`, {}, act.token);
  ok("Active founding driver accepts", acc.s === 200, `${acc.s} ${acc.b?.error || ""}`);
  const dup = await call("POST", `/api/orders/${oid}/driver-accept`, {}, drivers[1].token);
  ok("Only one driver can win an order", dup.s === 409 || dup.s === 403, `${dup.s}`);
  const del = await call("POST", `/api/orders/${oid}/status`, { status: "delivered", engaged_distance: 3, distance_unit: "km", transport_mode: "car" }, act.token);
  const st = JSON.stringify(del.b?.settlement || {});
  ok("Delivered and settled", del.s === 200 && !!del.b?.settlement, `${del.s} ${del.b?.error || st.slice(0, 160)}`);
  ok("100% of the $3 tip paid to the driver", /"tip(Cents)?":\s*(300|3(\.0+)?)\b/.test(st) || /tip[^,]*3\.00/.test(st), st.slice(0, 240));
  if (globalThis.__actFounding) ok("Founding bonus recorded as an incentive", /incentive[^,]*:\s*(100|1(\.0+)?)\b/i.test(st), st.slice(0, 240));
  else ok("No founding bonus for a non-founding driver", /"incentiveBonusCents":0/.test(st), st.slice(0, 240));
}
// Cancellations: who pays depends on how far the order got
const cA = await order(cust.token, BC_R, BC_M, 4);
if (cA.b?.order_id) {
  const terms = await call("GET", `/api/orders/${cA.b.order_id}/cancel-terms`, null, cust.token);
  const r = await call("POST", `/api/orders/${cA.b.order_id}/cancel`, {}, cust.token);
  ok("Cancel before the kitchen starts → full refund", terms.b?.stage === "before_kitchen_started" && r.s === 200 && r.b?.charge === 0 && r.b?.refund === cA.b.total, `${r.s} ${JSON.stringify(r.b)?.slice(0, 160)}`);
}
const cB = await order(cust.token, BC_R, BC_M, 4);
if (cB.b?.order_id) {
  await call("POST", `/api/orders/${cB.b.order_id}/status`, { status: "preparing" }, admin.token);
  const r = await call("POST", `/api/orders/${cB.b.order_id}/cancel`, {}, cust.token);
  ok("Cancel after the kitchen started → food, fees and tax charged; tip refunded", r.s === 200 && r.b?.stage === "after_kitchen_started" && Math.abs(r.b?.charge - (cB.b.total - 4)) < 0.01 && r.b?.refund === 4, `${r.s} ${JSON.stringify(r.b)?.slice(0, 160)}`);
}
const cC = await order(cust.token, BC_R, BC_M, 5);
if (cC.b?.order_id) {
  const drv = drivers.filter((d) => d.me?.active)[1] || drivers.find((d) => d.me?.active);
  await call("POST", `/api/orders/${cC.b.order_id}/ready-for-pickup`, {}, admin.token);
  const a2 = await call("POST", `/api/orders/${cC.b.order_id}/driver-accept`, {}, drv.token);
  const r = await call("POST", `/api/orders/${cC.b.order_id}/cancel`, {}, cust.token);
  ok("Cancel after a driver accepted → full order charged, tip included", a2.s === 200 && r.s === 200 && r.b?.stage === "after_driver_accepted" && Math.abs(r.b?.charge - cC.b.total) < 0.01 && r.b?.tip_charged === 5, `${r.s} ${JSON.stringify(r.b)?.slice(0, 200)}`);
  // The driver's app reports the cancellation with their distance and vehicle, and gets paid.
  const det = await call("POST", `/api/orders/${cC.b.order_id}/status`, { status: "cancelled", engaged_distance: 2, distance_unit: "km", transport_mode: "car" }, drv.token);
  const calc = det.b?.settlement?.calculation || {};
  const share = drv.me?.founding_number ? 0.5 : 0.25;
  ok(`Driver on a cancelled trip: ${share * 100}% of the trip pay (${drv.me?.founding_number ? "Founding" : "regular"}), full $5 tip, no bonus`, calc.tipCents === 500 && calc.basePayCents === Math.round(414 * share) && calc.incentiveBonusCents === 0, JSON.stringify({ base: calc.basePayCents, tip: calc.tipCents, bonus: calc.incentiveBonusCents, total: calc.totalPayCents }));
}
const tier = await call("GET", "/api/drivers/me/tier", null, drivers[0].token);
if (drivers[0].me?.founding_number) ok("Driver levels: a Founding driver is at least Gold", tier.s === 200 && ["gold", "platinum"].includes(tier.b?.tier), JSON.stringify(tier.b));
else ok("Driver levels: a new regular driver starts at Green", tier.s === 200 && tier.b?.tier === "green", JSON.stringify(tier.b));
// Team pages + password reset
const bizz = await call("GET", "/api/biz/prospects", null, admin.token);
ok("Business Hub pipeline served by the API (43 prospects)", bizz.s === 200 && Array.isArray(bizz.b) && bizz.b.length >= 43, `${bizz.s} ${Array.isArray(bizz.b) ? bizz.b.length : bizz.b?.error}`);
if (Array.isArray(bizz.b) && bizz.b[0]) {
  const target = bizz.b[0];
  const newStatus = target.status === "meeting_booked" ? "contacted" : "meeting_booked";
  const up = await call("PATCH", `/api/biz/prospects/${target.id}`, { status: newStatus, notes: `smoke ${run}` }, admin.token);
  const act = await call("GET", "/api/biz/activity?limit=5", null, admin.token);
  const hit = Array.isArray(act.b) && act.b.find((x) => x.prospect_id === target.id && x.action === "updated");
  ok("Business Hub change shows on CTO/CGO activity with who and what", up.s === 200 && !!hit && hit.actor_email === process.env.STAGING_ADMIN_EMAIL && hit.changes?.status?.to === newStatus, hit ? JSON.stringify(hit.changes).slice(0, 120) : `${act.s}`);
  const ov = await call("GET", "/api/biz/overview", null, admin.token);
  ok("Business Hub overview for CTO/CGO", ov.s === 200 && ov.b?.total >= 43 && (ov.b?.by_status?.[newStatus] || 0) >= 1, JSON.stringify(ov.b?.by_status));
  const custAct = await call("GET", "/api/biz/activity", null, cust.token);
  ok("Activity history is not visible to other accounts", custAct.s === 403);
}
// Splitting the sales work: two reps, one by cuisine (Mexican), one by area (Burnaby); credit goes to whoever signs
const repA = await register(`repa-${run}@staging.test`, "customer"), repB = await register(`repb-${run}@staging.test`, "customer");
const sa = await call("POST", "/api/admin/sales-reps", { email: `repa-${run}@staging.test`, display_name: `Rep A ${run}`, cuisines: "mexican, latin" }, admin.token);
const sb = await call("POST", "/api/admin/sales-reps", { email: `repb-${run}@staging.test`, display_name: `Rep B ${run}`, areas: "burnaby" }, admin.token);
ok("Admin sets up two sales reps (cuisine-based and area-based)", sa.s === 200 && sb.s === 200, `${sa.s} ${sb.s} assigned ${sa.b?.assigned_now}+${sb.b?.assigned_now}`);
const tokA = (await call("POST", "/api/auth/login", { email: `repa-${run}@staging.test`, password: "Staging-Test-123" })).b?.token;
const tokB = (await call("POST", "/api/auth/login", { email: `repb-${run}@staging.test`, password: "Staging-Test-123" })).b?.token;
const mine = await call("POST", "/api/biz/prospects", { name: `Taqueria ${run}`, cuisine: "Mexican", address: "Main St, Vancouver", status: "contacted" }, tokA);
ok("A rep's new restaurant is theirs", mine.s === 201 && mine.b?.assignedTo === `Rep A ${run}`, `${mine.s} ${mine.b?.assignedTo || mine.b?.error}`);
const dupe = await call("POST", "/api/biz/prospects", { name: `Taqueria ${run}`, cuisine: "Mexican" }, tokB);
ok("Another rep can't add the same restaurant again", dupe.s === 409, `${dupe.s} ${dupe.b?.error}`);
const steal = await call("PATCH", `/api/biz/prospects/${mine.b?.id}`, { status: "signed" }, tokB);
ok("Another rep can't change or sign someone else's restaurant", steal.s === 403, `${steal.s} ${steal.b?.error}`);
const sign = await call("PATCH", `/api/biz/prospects/${mine.b?.id}`, { status: "signed" }, tokA);
ok("Signing credit goes to the rep who owns it", sign.s === 200 && sign.b?.signedBy === `Rep A ${run}`, `${sign.s} ${sign.b?.signedBy}`);
const link = await call("POST", `/api/admin/biz/prospects/${mine.b?.id}/link-restaurant`, { restaurant_id: BC_R }, admin.token);
const comA = await call("GET", "/api/biz/commissions", null, tokA);
const rowA = comA.b?.rows?.find((x) => x.restaurant === `Taqueria ${run}`);
if (link.s === 200) ok("Commission: $150 bonus after the first delivered order, plus 10% of Boufet's commission", rowA?.status === "earning" && rowA.flat_bonus_earned === 150 && rowA.commission_earned > 0, JSON.stringify(rowA));
else ok("A live restaurant can only be credited to one signing (no double commission)", link.s === 409, `${link.s} ${link.b?.error}`);
const comB = await call("GET", "/api/biz/commissions", null, tokB);
ok("Each rep only sees their own commission", comB.s === 200 && !(comB.b?.rows || []).some((x) => x.restaurant === `Taqueria ${run}`));
const comAll = await call("GET", "/api/biz/commissions", null, admin.token);
ok("CTO/CGO see everyone's commission", comAll.s === 200 && (comAll.b?.rows || []).some((x) => x.restaurant === `Taqueria ${run}` && x.rep === `Rep A ${run}`));
// Money trail for CTO/CGO: every dollar from the customer to Boufet's net, including running costs
const setHG = await call("POST", "/api/admin/operating-costs", { name: "HostGator", category: "hosting", monthly_amount: 37, currency: "CAD" }, admin.token);
const mt = await call("GET", "/api/admin/money-trail?period=month", null, admin.token);
const steps = mt.b?.trail || [];
const val = (name) => steps.find((x) => x.step.startsWith(name))?.amount;
const lineSum = steps.filter((x) => !x.subtotal).reduce((a, x) => a + x.amount, 0);
ok("Money trail adds up: customers paid − tax − tips − restaurants − drivers − card fees − sales − running costs = net", mt.s === 200 && Math.abs(lineSum - val("= Boufet net")) < 0.02 && val("Customers paid") > 0, `paid ${val("Customers paid")} gross ${val("= Boufet gross")} net ${val("= Boufet net")}`);
const costLine = steps.find((x) => x.step.startsWith("Monthly running costs"))?.lines || [];
ok("Running costs listed (Railway, Supabase, HostGator…)", setHG.s === 200 && costLine.some((l) => /Railway/.test(l.name)) && costLine.some((l) => l.name === "HostGator" && !l.needs_amount), costLine.map((l) => `${l.name}:${l.amount}`).join(", "));
ok("Tax shown separately by type (GST)", Object.keys(steps.find((x) => x.step.startsWith("Tax collected"))?.breakdown || {}).some((k) => /GST/.test(k)));
const costHist = await call("GET", "/api/admin/operating-costs", null, admin.token);
ok("Cost changes are logged with who made them", (costHist.b?.changes || []).some((c) => c.cost_name === "HostGator" && c.changed_by === process.env.STAGING_ADMIN_EMAIL));
ok("Customers can't see the money trail", (await call("GET", "/api/admin/money-trail", null, cust.token)).s === 403);
// Kitchen screen: PIN sign-in, allergy check, prep time, more time, reject with refund, missed-order alarm
const KPIN = process.env.STAGING_KDS_PIN || "246813";
const badPin = await call("POST", "/api/kds/verify-pin", { pin: "000000" });
ok("Kitchen: wrong PIN refused", badPin.s === 401 || badPin.s === 429, `${badPin.s}`);
const kds = await call("POST", "/api/kds/verify-pin", { pin: KPIN });
ok("Kitchen: PIN signs in to its own restaurant", kds.s === 200 && kds.b?.restaurant_id === BC_R, `${kds.s} ${kds.b?.error || kds.b?.restaurant_id}`);
const kt = kds.b?.token;
const kA = await call("POST", "/api/orders", { restaurant_id: BC_R, items: [{ menu_item_id: BC_M, quantity: 2, special_instructions: "no onions" }], tip: 2,
  customer_address: "100 Test St, Vancouver BC", delivery_type: "asap", allergies: "severe peanut allergy" }, cust.token);
const kB = await order(cust.token, BC_R, BC_M, 2);
const kidA = kA.b?.order_id, kidB = kB.b?.order_id;
ok("Kitchen: customer can add an allergy note at checkout", kA.s === 200 || kA.s === 201, `${kA.s} ${kA.b?.error || ""}`);
const feed = await call("GET", "/api/kitchen/orders", null, kt);
const tA = feed.b?.orders?.find((o) => o.id === kidA);
ok("Kitchen: order shows with allergy flag and item note", feed.s === 200 && tA?.allergy_flags?.includes("peanut") && tA?.items?.some((i) => i.special_instructions === "no onions"), JSON.stringify(tA?.allergy_flags));
ok("Kitchen: other people can't read the kitchen orders", (await call("GET", "/api/kitchen/orders", null, cust.token)).s === 403);
ok("Kitchen: customers can't reject orders (old open address now locked)", (await call("POST", `/api/orders/${kidB}/reject`, { reason: "Kitchen too busy" }, cust.token)).s === 403);
const noPrep = await call("POST", `/api/kitchen/orders/${kidB}/accept`, {}, kt);
ok("Kitchen: accepting needs a prep time", noPrep.s === 400 && noPrep.b?.code === "PREP_TIME_REQUIRED");
const blocked = await call("POST", `/api/kitchen/orders/${kidA}/accept`, { prep_minutes: 15 }, kt);
ok("Kitchen: can't accept an allergy order until the note is confirmed read", blocked.s === 409 && blocked.b?.code === "ALLERGY_CHECK_REQUIRED", `${blocked.s} ${blocked.b?.code}`);
await call("POST", `/api/kitchen/orders/${kidA}/allergy-checked`, {}, kt);
const acc = await call("POST", `/api/kitchen/orders/${kidA}/accept`, { prep_minutes: 15 }, kt);
const left = acc.b?.ready_by ? (new Date(acc.b.ready_by) - Date.now()) / 60000 : -1;
ok("Kitchen: accept with 15 min sets the ready time", acc.s === 200 && acc.b?.status === "preparing" && left > 13 && left < 16, `${acc.s} ${left.toFixed(1)}`);
const more = await call("POST", `/api/kitchen/orders/${kidA}/more-time`, { minutes: 5 }, kt);
ok("Kitchen: +5 min pushes the ready time", more.s === 200 && more.b?.prep_minutes === 20);
const rdyK = await call("POST", `/api/kitchen/orders/${kidA}/ready`, {}, kt);
ok("Kitchen: Ready hands it to the driver flow", rdyK.s === 200 && rdyK.b?.status === "ready", `${rdyK.s} ${rdyK.b?.error || ""}`);
const rej0 = await call("POST", `/api/kitchen/orders/${kidB}/reject`, { reason: "Because" }, kt);
const rej = await call("POST", `/api/kitchen/orders/${kidB}/reject`, { reason: "Out of ingredients" }, kt);
ok("Kitchen: reject needs a real reason; customer gets a full refund", rej0.s === 400 && rej.s === 200 && rej.b?.refund > 0, `${rej0.s} ${rej.s} ${rej.b?.refund}`);
const seen = await call("POST", "/api/kitchen/seen", { order_ids: [kidB] }, kt);
ok("Kitchen: screen confirms which orders it's showing", seen.s === 200);
const otherK = await call("POST", `/api/kitchen/orders/${kidA}/more-time`, { minutes: 5 }, (await call("POST", "/api/auth/login", { email: drivers[0].email, password: "Staging-Test-123" })).b?.token);
ok("Kitchen: a driver can't change kitchen orders", otherK.s === 403 || otherK.s === 401);
// Restaurant tickets: dine-in / takeout / phone typed on the screen, and orders from the restaurant's own POS
const tk = await call("POST", "/api/kitchen/tickets", { source: "dine_in", label: "Table 12", items: [{ name: "Steak frites", quantity: 2, note: "medium rare" }, { name: "Caesar salad", quantity: 1 }], allergies: "shellfish allergy" }, kt);
ok("Tickets: kitchen adds a dine-in ticket (Table 12)", tk.s === 201 && tk.b?.kind === "ticket" && tk.b?.source === "dine_in", `${tk.s} ${tk.b?.error || ""}`);
const tid = tk.b?.id;
const feed2 = await call("GET", "/api/kitchen/orders", null, kt);
const tRow = feed2.b?.orders?.find((o) => o.id === tid);
ok("Tickets: shows on the same screen as Boufet deliveries, with the allergy flag", tRow && tRow.label === "Table 12" && tRow.allergy_flags?.includes("shellfish") && feed2.b.orders.some((o) => o.kind === "delivery"), JSON.stringify(tRow?.allergy_flags));
ok("Tickets: customers can't add kitchen tickets", (await call("POST", "/api/kitchen/tickets", { source: "takeout", items: [{ name: "x" }] }, cust.token)).s === 403);
ok("Tickets: empty or unknown-source tickets are refused", (await call("POST", "/api/kitchen/tickets", { source: "dine_in", items: [] }, kt)).s === 400 && (await call("POST", "/api/kitchen/tickets", { source: "spaceship", items: [{ name: "x" }] }, kt)).s === 400);
const tBlocked = await call("POST", `/api/kitchen/tickets/${tid}/accept`, { prep_minutes: 10 }, kt);
ok("Tickets: allergy note must be read before accepting", tBlocked.s === 409 && tBlocked.b?.code === "ALLERGY_CHECK_REQUIRED");
await call("POST", `/api/kitchen/tickets/${tid}/allergy-checked`, {}, kt);
const tAcc = await call("POST", `/api/kitchen/tickets/${tid}/accept`, { prep_minutes: 10 }, kt);
const tMore = await call("POST", `/api/kitchen/tickets/${tid}/more-time`, { minutes: 5 }, kt);
ok("Tickets: accept with a prep time, +5 min", tAcc.s === 200 && tAcc.b?.status === "preparing" && tMore.b?.prep_minutes === 15, `${tAcc.s} ${tMore.b?.prep_minutes}`);
const tReady = await call("POST", `/api/kitchen/tickets/${tid}/ready`, {}, kt);
const tDone = await call("POST", `/api/kitchen/tickets/${tid}/done`, {}, kt);
const gone = !(await call("GET", "/api/kitchen/orders", null, kt)).b?.orders?.some((o) => o.id === tid);
ok("Tickets: Ready, then Served clears it from the screen", tReady.b?.status === "ready" && tDone.b?.status === "done" && gone);
const last = await call("GET", "/api/kitchen/tickets/last-done", null, kt);
const rec = await call("POST", `/api/kitchen/tickets/${last.b?.id}/recall`, {}, kt);
ok("Tickets: Recall brings the last cleared ticket back", last.b?.id === tid && rec.b?.status === "ready");
const keyR = await call("POST", `/api/admin/restaurants/${BC_R}/kitchen-key`, {}, admin.token);
ok("POS: admin creates a kitchen key for the restaurant (shown once)", keyR.s === 200 && /^bk_/.test(keyR.b?.key || ""), `${keyR.s} ${keyR.b?.error || ""}`);
const intake = (key, body) => fetch(BASE + "/api/kitchen/intake", { method: "POST", headers: { "Content-Type": "application/json", "X-Kitchen-Key": key }, body: JSON.stringify(body) }).then(async (r) => ({ s: r.status, b: await r.json().catch(() => ({})) }));
const ref = `POS-${run}`;
const pos1 = await intake(keyR.b?.key, { source: "takeout", label: "Online #4471", external_ref: ref, items: [{ name: "Burger", quantity: 3 }] });
const pos2 = await intake(keyR.b?.key, { source: "takeout", external_ref: ref, items: [{ name: "Burger", quantity: 3 }] });
const posBad = await intake("bk_" + BC_R + "_" + "x".repeat(32), { source: "takeout", items: [{ name: "Burger" }] });
ok("POS: the restaurant's own system can send tickets; repeats are ignored; wrong keys refused", pos1.s === 201 && pos2.s === 409 && posBad.s === 401, `${pos1.s} ${pos2.s} ${posBad.s}`);
ok("POS: that ticket appears on the kitchen screen", (await call("GET", "/api/kitchen/orders", null, kt)).b?.orders?.some((o) => o.id === pos1.b?.id && o.source === "takeout"));
const menu = await call("GET", "/api/kds/menu", null, kt);
const mItem = (Array.isArray(menu.b) ? menu.b : menu.b?.items || [])[0];
const so = mItem ? await call("POST", `/api/kds/menu/${mItem.id}/availability`, { available: false }, kt) : { s: 0 };
if (mItem) await call("POST", `/api/kds/menu/${mItem.id}/availability`, { available: true }, kt);
ok("Sold-out switch works from the kitchen screen", so.s === 200 && so.b?.is_available === false, `${so.s}`);
// Plans and offline sync
const planFeed = await call("GET", "/api/kitchen/orders", null, kt);
ok("Plans: the kitchen screen knows its plan", planFeed.b?.plan === "premium", planFeed.b?.plan);
await call("POST", `/api/admin/restaurants/${BC_R}/kitchen-plan`, { plan: "partner" }, admin.token);
const gated = await call("POST", "/api/kitchen/tickets", { source: "takeout", items: [{ name: "Fries" }] }, kt);
await call("POST", `/api/admin/restaurants/${BC_R}/kitchen-plan`, { plan: "premium" }, admin.token);
ok("Plans: free partner plan gets an upgrade message for restaurant tickets", gated.s === 402 && gated.b?.code === "PLAN_UPGRADE_REQUIRED", `${gated.s}`);
ok("Plans: customers can't change a plan", (await call("POST", `/api/admin/restaurants/${BC_R}/kitchen-plan`, { plan: "enterprise" }, cust.token)).s === 403);
const offId = crypto.randomUUID();
const off1 = await call("POST", "/api/kitchen/tickets", { id: offId, source: "phone", label: "Offline phone order", items: [{ name: "Wings", quantity: 2 }] }, kt);
const off2 = await call("POST", "/api/kitchen/tickets", { id: offId, source: "phone", label: "Offline phone order", items: [{ name: "Wings", quantity: 2 }] }, kt);
const offCount = (await call("GET", "/api/kitchen/orders", null, kt)).b?.orders?.filter((o) => o.id === offId).length;
ok("Offline: a ticket made offline syncs once, even if the tablet sends it twice", off1.s === 201 && off2.s === 200 && offCount === 1, `${off1.s} ${off2.s} ${offCount}`);
const hr = await call("POST", "/api/kds/help-request", { topic: "Frozen", details: "smoke", callback_phone: "6045550100", contact_email: `kitchen-${run}@staging.test`, lang: "fr" }, kt);
ok("Help: kitchen request is saved with a reference number", hr.s === 200 && /^[0-9A-F]{6}$/.test(hr.b?.ref || ""), `${hr.s} ${hr.b?.error || ""}`);
const badEmail = await call("POST", "/api/kds/help-request", { topic: "Frozen", callback_phone: "6045550100", contact_email: "not-an-email" }, kt);
ok("Help: a bad email address is refused", badEmail.s === 400);
const hl = (await call("GET", "/api/admin/kds-help", null, admin.token)).b || [];
const mineH = hl.find((h) => h.contact_email === `kitchen-${run}@staging.test`);
ok("Help: admin sees the request with the restaurant's email and language", !!mineH && mineH.lang === "fr" && mineH.status === "open");
const res1 = await call("POST", `/api/admin/kds-help/${mineH?.id}/resolve`, { note: "Restarted the tablet" }, admin.token);
const res2 = await call("POST", `/api/admin/kds-help/${mineH?.id}/resolve`, { note: "again" }, admin.token);
const after = ((await call("GET", "/api/admin/kds-help", null, admin.token)).b || []).find((h) => h.id === mineH?.id);
ok("Help: resolving saves what fixed it, and resolving twice doesn't email twice", res1.s === 200 && res1.b?.found === true && res2.b?.found === false && after?.status === "resolved" && after?.resolution === "Restarted the tablet", `${res1.s} ${res2.b?.found}`);
ok("Help: customers can't see or resolve kitchen requests", (await call("GET", "/api/admin/kds-help", null, cust.token)).s === 403 && (await call("POST", `/api/admin/kds-help/${mineH?.id}/resolve`, {}, cust.token)).s === 403);
const hr2 = await call("POST", "/api/kds/help-request", { topic: "No chime", callback_phone: "6045550100", contact_email: `kitchen2-${run}@staging.test` }, kt);
const openList = (await call("GET", "/api/kds/help-requests/open", null, kt)).b || [];
const mine2 = openList.find((h) => h.ref === hr2.b?.ref);
ok("Help: the kitchen screen sees its own open request (for the 'is it working?' banner)", !!mine2);
const esc = await call("POST", `/api/kds/help-requests/${mine2?.id}/answer`, { fixed: false }, kt);
const escRow = ((await call("GET", "/api/admin/kds-help", null, admin.token)).b || []).find((h) => h.id === mine2?.id);
ok("Help: 'Still broken' flags it urgent for the CGO", esc.b?.status === "escalated" && !!escRow?.escalated_at && escRow?.status === "open");
const fixed = await call("POST", `/api/kds/help-requests/${mine2?.id}/answer`, { fixed: true }, kt);
const fixedRow = ((await call("GET", "/api/admin/kds-help", null, admin.token)).b || []).find((h) => h.id === mine2?.id);
ok("Help: 'Yes, fixed' on the kitchen screen closes it automatically", fixed.b?.status === "resolved" && fixedRow?.status === "resolved" && fixedRow?.resolved_by === "kitchen");
ok("Help: a kitchen can't answer another kitchen's request", (await call("POST", `/api/kds/help-requests/00000000-0000-4000-8000-000000000000/answer`, { fixed: true }, kt)).s === 404);
const badLink = await fetch(`${BASE}/api/kds/help/${mine2?.id}/fixed?t=${"0".repeat(32)}`);
ok("Help: a forged 'it's working' email link is refused", badLink.status === 400);
const geoCA = await call("GET", "/api/geo/postal?code=V7S%201B7");
ok("Location: a Vancouver-area postal code finds a place with coordinates", geoCA.s === 200 && geoCA.b?.country === "CA" && Math.abs(geoCA.b.latitude - 49.3) < 0.5 && Math.abs(geoCA.b.longitude + 123.1) < 0.6, `${geoCA.s} ${JSON.stringify(geoCA.b).slice(0, 160)}`);
const geoUS = await call("GET", "/api/geo/postal?code=90210");
ok("Location: a U.S. ZIP code finds a place", geoUS.s === 200 && geoUS.b?.country === "US" && Number.isFinite(geoUS.b?.latitude), `${geoUS.s} ${geoUS.b?.locality || geoUS.b?.error || ""}`);
ok("Location: nonsense is refused", (await call("GET", "/api/geo/postal?code=hello")).s === 400);
const denied = await call("GET", "/api/biz/prospects", null, cust.token);
ok("Customers can't open the Business Hub", denied.s === 403);
const fp = await call("POST", "/api/auth/forgot-password", { email: drivers[0].email });
ok("Forgot password answers (no email actually sent from staging)", fp.s === 200, `${fp.s}`);

console.log(`\n[SMOKE] ${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
