import test from "node:test";
import assert from "node:assert/strict";

const databaseUrl = process.env.SHOP_TEST_DATABASE_URL;
const ids = {
  customer: "20000000-0000-4000-8000-000000000001",
  driver: "20000000-0000-4000-8000-000000000002",
  otherCustomer: "20000000-0000-4000-8000-000000000003",
  otherDriver: "20000000-0000-4000-8000-000000000004",
  inactiveDriver: "20000000-0000-4000-8000-000000000005",
};
const catalog = {
  milk: "11000000-0000-4000-8000-000000000004",
  bread: "11000000-0000-4000-8000-000000000007",
  bananas: "11000000-0000-4000-8000-000000000001",
};
const storeId = "10000000-0000-4000-8000-000000000001";

// This test is opt-in and rejects non-local or non-test databases. It never uses
// the application's DATABASE_URL, so a deployed database cannot be targeted accidentally.
test("Shop + Deliver migration and authenticated routes on isolated PostgreSQL", { skip: !databaseUrl }, async (t) => {
  const target = new URL(databaseUrl);
  assert.ok(["127.0.0.1", "localhost", "::1"].includes(target.hostname), "Route integration requires a local database");
  assert.match(target.pathname, /test/i, "Route integration requires a database name containing test");

  const [{ default: express }, { default: pg }, { registerShopDeliverRoutes }, { ensureShopDeliverTables }] = await Promise.all([
    import("express"),
    import("pg"),
    import("../src/shop-deliver-routes.js"),
    import("../src/shop-deliver-schema.js"),
  ]);
  const { Pool } = pg;
  const pool = new Pool({ connectionString: databaseUrl, max: 8 });
  const app = express();
  app.use(express.json());
  const auth = (req, res, next) => {
    if (!req.headers["x-test-user"]) return res.status(401).json({ error: "Invalid token" });
    req.user = { id: req.headers["x-test-user"] };
    next();
  };
  registerShopDeliverRoutes({ app, pool, auth, runtime: { appEnv: "test" } });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const address = server.address();
  const base = `http://127.0.0.1:${address.port}`;

  const request = async (path, { user, method = "GET", body } = {}) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(user ? { "x-test-user": user } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, data: await response.json() };
  };

  let orderId;
  let itemIds;
  try {
    await t.test("schema applies repeatedly and seeds the managed-test catalog", async () => {
      await pool.query("DROP TABLE IF EXISTS shop_order_events, shop_order_items, shop_orders, shop_catalog_items, shop_stores, users CASCADE");
      await pool.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
      await pool.query(`CREATE TABLE users (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), role VARCHAR(20) NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE, first_name VARCHAR(100), last_name VARCHAR(100), email VARCHAR(320)
      )`);
      await ensureShopDeliverTables(pool);
      await ensureShopDeliverTables(pool);
      const users = Object.values(ids).map((id, index) => ({
        id,
        role: index === 0 || index === 2 ? "customer" : "driver",
        active: index !== 4,
        first: `Test${index + 1}`,
        last: "User",
        email: `shop-test-${index + 1}@example.test`,
      }));
      for (const user of users) {
        await pool.query("INSERT INTO users (id, role, is_active, first_name, last_name, email) VALUES ($1,$2,$3,$4,$5,$6)", [user.id, user.role, user.active, user.first, user.last, user.email]);
      }
      const stores = await request("/api/shop/stores");
      assert.equal(stores.status, 200);
      assert.equal(stores.data.stores.length, 1);
      assert.equal(stores.data.stores[0].catalog_items.length, 12);
      assert.equal(stores.data.stores[0].managed_test_only, true);
      await pool.query("INSERT INTO shop_stores (id, slug, name, address, country, region, currency, managed_test_only) VALUES ($1,$2,$3,$4,$5,$6,$7,FALSE)", ["10000000-0000-4000-8000-000000000002", "not-enabled-for-shop-tests", "Non-test store", "Must fail closed", "CA", "BC", "CAD"]);
      const stillOnlyTestStores = await request("/api/shop/stores");
      assert.equal(stillOnlyTestStores.data.stores.length, 1);
      const nonTestStoreOrder = await request("/api/shop/orders", { user: ids.customer, method: "POST", body: { store_id: "10000000-0000-4000-8000-000000000002", delivery_address: "Must not be created", items: [{ catalog_item_id: catalog.milk, quantity: 1, substitution_preference: "best_match" }] } });
      assert.equal(nonTestStoreOrder.status, 404);
    });

    await t.test("customer order creation uses server catalog prices and requires authentication", async () => {
      const anonymous = await request("/api/shop/orders", { method: "POST", body: {} });
      assert.equal(anonymous.status, 401);
      const created = await request("/api/shop/orders", {
        user: ids.customer,
        method: "POST",
        body: {
          store_id: storeId,
          delivery_address: "123 Test Avenue, Vancouver, BC",
          delivery_instructions: "Isolated route integration only.",
          estimated_item_total: 0.01,
          items: [
            { catalog_item_id: catalog.milk, quantity: 2, substitution_preference: "best_match", customer_note: "Cold carton" },
            { catalog_item_id: catalog.bread, quantity: 1, substitution_preference: "specific", preferred_replacement: "Whole wheat bread" },
            { catalog_item_id: catalog.bananas, quantity: 1, substitution_preference: "refund" },
          ],
        },
      });
      assert.equal(created.status, 201, JSON.stringify(created.data));
      orderId = created.data.order.id;
      itemIds = Object.fromEntries(created.data.items.map((item) => [item.catalog_item_id, item.id]));
      assert.equal(created.data.order.estimated_item_total, "18.26");
      assert.equal(created.data.order.managed_test, true);
      assert.equal(created.data.order.purchase_status, "not_recorded");
      assert.equal(created.data.items.length, 3);
    });

    await t.test("role, active-account, and object-level checks fail closed", async () => {
      const otherCustomer = await request(`/api/shop/orders/${orderId}`, { user: ids.otherCustomer });
      assert.equal(otherCustomer.status, 403);
      const unassignedDriver = await request(`/api/shop/orders/${orderId}`, { user: ids.driver });
      assert.equal(unassignedDriver.status, 403);
      const inactive = await request(`/api/shop/orders/${orderId}/accept`, { user: ids.inactiveDriver, method: "POST", body: {} });
      assert.equal(inactive.status, 403);
      const wrongRole = await request(`/api/shop/orders/${orderId}/accept`, { user: ids.customer, method: "POST", body: {} });
      assert.equal(wrongRole.status, 403);
    });

    await t.test("only one driver can atomically accept the available order", async () => {
      const list = await request("/api/shop/driver/orders", { user: ids.driver });
      assert.equal(list.status, 200);
      assert.equal(list.data.available_orders.length, 1);
      assert.equal(list.data.available_orders[0].item_count, "3");
      assert.equal("delivery_address" in list.data.available_orders[0], false);
      assert.equal("delivery_instructions" in list.data.available_orders[0], false);
      assert.equal("customer_id" in list.data.available_orders[0], false);
      const accepted = await request(`/api/shop/orders/${orderId}/accept`, { user: ids.driver, method: "POST", body: {} });
      assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
      assert.equal(accepted.data.order.status, "shopping");
      assert.equal(accepted.data.order.driver_id, ids.driver);
      const otherDriver = await request(`/api/shop/orders/${orderId}`, { user: ids.otherDriver });
      assert.equal(otherDriver.status, 403);
      const secondAccept = await request(`/api/shop/orders/${orderId}/accept`, { user: ids.otherDriver, method: "POST", body: {} });
      assert.equal(secondAccept.status, 409);
    });

    await t.test("driver records prices and refunds while replacements require customer decisions", async () => {
      const picked = await request(`/api/shop/orders/${orderId}/items/${itemIds[catalog.milk]}/pick`, {
        user: ids.driver, method: "POST", body: { actual_unit_price: 5.39 },
      });
      assert.equal(picked.status, 200, JSON.stringify(picked.data));
      assert.equal(picked.data.items.find((item) => item.id === itemIds[catalog.milk]).actual_unit_price, "5.39");

      const proposed = await request(`/api/shop/orders/${orderId}/items/${itemIds[catalog.bread]}/substitute`, {
        user: ids.driver,
        method: "POST",
        body: { replacement_name: "Whole wheat bread", replacement_unit_price: 4.59, replacement_reason: "Requested replacement is available." },
      });
      assert.equal(proposed.status, 200, JSON.stringify(proposed.data));
      assert.equal(proposed.data.items.find((item) => item.id === itemIds[catalog.bread]).status, "replacement_pending");

      const refunded = await request(`/api/shop/orders/${orderId}/items/${itemIds[catalog.bananas]}/unavailable`, {
        user: ids.driver, method: "POST", body: { reason: "Out of stock; customer requested refund." },
      });
      assert.equal(refunded.status, 200, JSON.stringify(refunded.data));
      assert.equal(refunded.data.items.find((item) => item.id === itemIds[catalog.bananas]).status, "refunded");

      const earlyPurchase = await request(`/api/shop/orders/${orderId}/purchase`, {
        user: ids.driver, method: "POST", body: { store_tax: 1, deposit: 0.5, receipt_total: 16.87 },
      });
      assert.equal(earlyPurchase.status, 409);

      const rejected = await request(`/api/shop/orders/${orderId}/items/${itemIds[catalog.bread]}/substitution`, {
        user: ids.customer, method: "POST", body: { approved: false },
      });
      assert.equal(rejected.status, 200);
      assert.equal(rejected.data.items.find((item) => item.id === itemIds[catalog.bread]).status, "replacement_rejected");

      const revised = await request(`/api/shop/orders/${orderId}/items/${itemIds[catalog.bread]}/substitute`, {
        user: ids.driver,
        method: "POST",
        body: { replacement_name: "Whole wheat bread", replacement_unit_price: 4.59, replacement_reason: "Confirmed same-size replacement." },
      });
      assert.equal(revised.status, 200);
      const approved = await request(`/api/shop/orders/${orderId}/items/${itemIds[catalog.bread]}/substitution`, {
        user: ids.customer, method: "POST", body: { approved: true },
      });
      assert.equal(approved.status, 200);
      assert.equal(approved.data.items.find((item) => item.id === itemIds[catalog.bread]).status, "replacement_approved");
    });

    await t.test("receipt reconciliation, delivery transitions, and audit events persist", async () => {
      const mismatch = await request(`/api/shop/orders/${orderId}/purchase`, {
        user: ids.driver, method: "POST", body: { store_tax: 1, deposit: 0.5, receipt_total: 0.01 },
      });
      assert.equal(mismatch.status, 422);
      assert.match(mismatch.data.error, /\$16\.87/);

      const purchased = await request(`/api/shop/orders/${orderId}/purchase`, {
        user: ids.driver, method: "POST", body: { store_tax: 1, deposit: 0.5, receipt_total: 16.87 },
      });
      assert.equal(purchased.status, 200, JSON.stringify(purchased.data));
      assert.equal(purchased.data.order.status, "purchased");
      assert.equal(purchased.data.order.actual_item_total, "15.37");
      assert.equal(purchased.data.order.receipt_total, "16.87");
      assert.equal(purchased.data.order.purchase_status, "recorded_only");

      const started = await request(`/api/shop/orders/${orderId}/start-delivery`, { user: ids.driver, method: "POST", body: {} });
      assert.equal(started.status, 200);
      assert.equal(started.data.order.status, "out_for_delivery");
      const delivered = await request(`/api/shop/orders/${orderId}/deliver`, { user: ids.driver, method: "POST", body: {} });
      assert.equal(delivered.status, 200);
      assert.equal(delivered.data.order.status, "delivered");
      assert.ok(delivered.data.events.length >= 10);
      assert.ok(delivered.data.events.some((event) => event.event_type === "store_purchase_recorded" && event.details.payment_execution === "none"));

      const persisted = await pool.query("SELECT status, actual_item_total, receipt_total, purchase_status FROM shop_orders WHERE id = $1", [orderId]);
      assert.deepEqual(persisted.rows[0], { status: "delivered", actual_item_total: "15.37", receipt_total: "16.87", purchase_status: "recorded_only" });
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
});
