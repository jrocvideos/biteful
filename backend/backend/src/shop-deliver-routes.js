import { v4 as uuidv4 } from "uuid";
import { assertExternalSideEffectAllowed } from "./environment-guard.js";
import {
  ShopDeliverError,
  assertDriverShopping,
  assertOrderParticipant,
  assertPurchaseReady,
  assertReplacementProposal,
  calculateEstimatedTotal,
  money,
  optionalText,
  positiveQuantity,
  requiredText,
  substitutionPreference,
} from "./shop-deliver-service.js";

export function registerShopDeliverRoutes({ app, pool, auth, runtime }) {
  const respond = (handler) => async (req, res) => {
    try {
      await handler(req, res);
    } catch (error) {
      if (error instanceof ShopDeliverError || Number.isInteger(error.status)) {
        return res.status(error.status || 500).json({ error: error.message, code: error.code || "SHOP_DELIVER_ERROR" });
      }
      console.error("[SHOP DELIVER]", error.message);
      return res.status(503).json({ error: "Shop + Deliver is unavailable until its reviewed database migration is applied.", code: "SHOP_DELIVER_UNAVAILABLE" });
    }
  };

  const currentUser = async (db, req) => {
    const result = await db.query("SELECT id, role, is_active, first_name, last_name, email FROM users WHERE id = $1", [req.user.id]);
    const user = result.rows[0];
    if (!user || user.is_active !== true) {
      throw new ShopDeliverError(403, "ACCOUNT_INACTIVE", "Your account is not active for Shop + Deliver.");
    }
    return user;
  };

  const requireRole = (user, role) => {
    if (user.role !== role) {
      throw new ShopDeliverError(403, "ROLE_REQUIRED", `${role === "driver" ? "Driver" : "Customer"} access is required.`);
    }
    return user;
  };

  const guardCommercialWrite = (req) => {
    if (runtime.appEnv === "production") assertExternalSideEffectAllowed(runtime, { user: req.user });
  };

  const transaction = async (work) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  };

  const addEvent = (client, orderId, actor, eventType, details = {}) => client.query(
    "INSERT INTO shop_order_events (id, order_id, actor_id, actor_role, event_type, details) VALUES ($1,$2,$3,$4,$5,$6)",
    [uuidv4(), orderId, actor.id, actor.role, eventType, JSON.stringify(details)],
  );

  const loadOrder = (client, orderId, lock = false) => client.query(
    `SELECT o.*, s.name AS store_name, s.address AS store_address,
            c.first_name AS customer_first_name, c.last_name AS customer_last_name,
            d.first_name AS driver_first_name, d.last_name AS driver_last_name
     FROM shop_orders o
     JOIN shop_stores s ON s.id = o.store_id
     JOIN users c ON c.id = o.customer_id
     LEFT JOIN users d ON d.id = o.driver_id
     WHERE o.id = $1 ${lock ? "FOR UPDATE OF o" : ""}`,
    [orderId],
  );

  const requiredOrder = async (client, orderId, lock = false) => {
    const result = await loadOrder(client, orderId, lock);
    if (!result.rows[0] || result.rows[0].managed_test !== true) throw new ShopDeliverError(404, "ORDER_NOT_FOUND", "Shopping order not found.");
    return result.rows[0];
  };

  const orderPayload = async (client, orderId) => {
    const order = await requiredOrder(client, orderId);
    const [items, events] = await Promise.all([
      client.query("SELECT * FROM shop_order_items WHERE order_id = $1 ORDER BY created_at", [orderId]),
      client.query("SELECT id, actor_role, event_type, details, created_at FROM shop_order_events WHERE order_id = $1 ORDER BY created_at DESC LIMIT 50", [orderId]),
    ]);
    return { order, items: items.rows, events: events.rows };
  };

  const requiredItem = async (client, orderId, itemId) => {
    const result = await client.query("SELECT * FROM shop_order_items WHERE id = $1 AND order_id = $2 FOR UPDATE", [itemId, orderId]);
    if (!result.rows[0]) throw new ShopDeliverError(404, "ITEM_NOT_FOUND", "Shopping item not found in this order.");
    return result.rows[0];
  };

  app.get("/api/shop/stores", respond(async (req, res) => {
    const stores = await pool.query("SELECT id, slug, name, address, country, region, currency, managed_test_only FROM shop_stores WHERE is_active = TRUE AND managed_test_only = TRUE ORDER BY name");
    const items = await pool.query(
      `SELECT id, store_id, name, brand, category, unit_size, estimated_unit_price
       FROM shop_catalog_items WHERE is_active = TRUE ORDER BY category, name`,
    );
    res.json({
      managed_test: true,
      notice: "Managed-test catalog. Prices and inventory are estimates, not live retailer data.",
      stores: stores.rows.map((store) => ({ ...store, catalog_items: items.rows.filter((item) => item.store_id === store.id) })),
    });
  }));

  app.post("/api/shop/orders", auth, respond(async (req, res) => {
    const actor = requireRole(await currentUser(pool, req), "customer");
    guardCommercialWrite(req);
    const deliveryAddress = requiredText(req.body.delivery_address, "Delivery address", 300);
    const deliveryInstructions = optionalText(req.body.delivery_instructions, "Delivery instructions", 1000);
    if (!Array.isArray(req.body.items) || req.body.items.length < 1 || req.body.items.length > 50) {
      throw new ShopDeliverError(422, "INVALID_ITEMS", "Provide between 1 and 50 shopping items.");
    }
    const catalogIds = req.body.items.map((item) => requiredText(item.catalog_item_id, "Catalog item ID", 80));
    if (new Set(catalogIds).size !== catalogIds.length) {
      throw new ShopDeliverError(422, "DUPLICATE_ITEM", "Each catalog item can appear only once; adjust its quantity instead.");
    }

    const payload = await transaction(async (client) => {
      const storeResult = await client.query("SELECT * FROM shop_stores WHERE id = $1 AND is_active = TRUE AND managed_test_only = TRUE", [req.body.store_id]);
      const store = storeResult.rows[0];
      if (!store) throw new ShopDeliverError(404, "STORE_UNAVAILABLE", "This shopping store is unavailable.");
      const catalog = await client.query("SELECT * FROM shop_catalog_items WHERE store_id = $1 AND id = ANY($2) AND is_active = TRUE", [store.id, catalogIds]);
      const catalogById = new Map(catalog.rows.map((item) => [item.id, item]));
      const prepared = req.body.items.map((input) => {
        const item = catalogById.get(requiredText(input.catalog_item_id, "Catalog item ID", 80));
        if (!item) throw new ShopDeliverError(422, "ITEM_UNAVAILABLE", "One or more items are unavailable in this store catalog.");
        const substitution = substitutionPreference(input.substitution_preference, input.preferred_replacement);
        return {
          item,
          quantity: positiveQuantity(input.quantity),
          ...substitution,
          note: optionalText(input.customer_note, "Item note", 500),
        };
      });
      const estimatedTotal = calculateEstimatedTotal(prepared.map((entry) => ({
        estimated_unit_price: entry.item.estimated_unit_price,
        quantity: entry.quantity,
      })));
      const orderId = uuidv4();
      await client.query(
        `INSERT INTO shop_orders
          (id, customer_id, store_id, managed_test, currency, delivery_address, delivery_instructions, estimated_item_total)
         VALUES ($1,$2,$3,TRUE,$4,$5,$6,$7)`,
        [orderId, actor.id, store.id, store.currency, deliveryAddress, deliveryInstructions, estimatedTotal],
      );
      for (const entry of prepared) {
        await client.query(
          `INSERT INTO shop_order_items
            (id, order_id, catalog_item_id, name, brand, unit_size, quantity, estimated_unit_price,
             substitution_preference, preferred_replacement, customer_note)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [uuidv4(), orderId, entry.item.id, entry.item.name, entry.item.brand, entry.item.unit_size,
            entry.quantity, entry.item.estimated_unit_price, entry.preference, entry.preferredReplacement, entry.note],
        );
      }
      await addEvent(client, orderId, actor, "order_created", { estimated_item_total: estimatedTotal, managed_test: true });
      return orderPayload(client, orderId);
    });
    res.status(201).json(payload);
  }));

  app.get("/api/shop/driver/orders", auth, respond(async (req, res) => {
    const actor = requireRole(await currentUser(pool, req), "driver");
    const [available, active] = await Promise.all([
      pool.query(
        `SELECT o.id, o.store_id, o.status, o.managed_test, o.currency, o.estimated_item_total,
                o.purchase_status, o.created_at, o.updated_at,
                s.name AS store_name, s.address AS store_address,
                (SELECT COUNT(*) FROM shop_order_items i WHERE i.order_id = o.id) AS item_count
         FROM shop_orders o JOIN shop_stores s ON s.id = o.store_id
         WHERE o.status = 'awaiting_driver' AND o.driver_id IS NULL AND o.managed_test = TRUE ORDER BY o.created_at`,
      ),
      pool.query(
        `SELECT o.*, s.name AS store_name, s.address AS store_address,
                (SELECT COUNT(*) FROM shop_order_items i WHERE i.order_id = o.id) AS item_count
         FROM shop_orders o JOIN shop_stores s ON s.id = o.store_id
         WHERE o.driver_id = $1 AND o.managed_test = TRUE AND o.status IN ('shopping','purchased','out_for_delivery') ORDER BY o.updated_at DESC`,
        [actor.id],
      ),
    ]);
    res.json({ available_orders: available.rows, active_orders: active.rows, managed_test: true });
  }));

  app.post("/api/shop/orders/:id/accept", auth, respond(async (req, res) => {
    const actor = requireRole(await currentUser(pool, req), "driver");
    guardCommercialWrite(req);
    const payload = await transaction(async (client) => {
      const order = await requiredOrder(client, req.params.id, true);
      if (order.status !== "awaiting_driver" || order.driver_id) {
        throw new ShopDeliverError(409, "ORDER_ALREADY_ASSIGNED", "Another driver may have already accepted this shopping order.");
      }
      await client.query("UPDATE shop_orders SET driver_id = $2, status = 'shopping', updated_at = NOW() WHERE id = $1", [order.id, actor.id]);
      await addEvent(client, order.id, actor, "driver_accepted");
      return orderPayload(client, order.id);
    });
    res.json(payload);
  }));

  app.get("/api/shop/orders/:id", auth, respond(async (req, res) => {
    const actor = await currentUser(pool, req);
    const payload = await transaction(async (client) => {
      const order = await requiredOrder(client, req.params.id);
      assertOrderParticipant(order, actor);
      return orderPayload(client, order.id);
    });
    res.json(payload);
  }));

  const mutateDriverItem = async (req, action) => {
    const actor = requireRole(await currentUser(pool, req), "driver");
    guardCommercialWrite(req);
    return transaction(async (client) => {
      const order = await requiredOrder(client, req.params.id, true);
      assertDriverShopping(order, actor.id);
      const item = await requiredItem(client, order.id, req.params.itemId);
      const event = await action(client, order, item, actor);
      await addEvent(client, order.id, actor, event.type, event.details);
      await client.query("UPDATE shop_orders SET updated_at = NOW() WHERE id = $1", [order.id]);
      return orderPayload(client, order.id);
    });
  };

  app.post("/api/shop/orders/:id/items/:itemId/pick", auth, respond(async (req, res) => {
    const payload = await mutateDriverItem(req, async (client, order, item) => {
      if (item.status !== "pending") throw new ShopDeliverError(409, "ITEM_ALREADY_RESOLVED", "This item already has a shopping decision.");
      const actualUnitPrice = money(req.body.actual_unit_price, "Actual unit price");
      await client.query(
        "UPDATE shop_order_items SET status = 'picked', actual_unit_price = $3, updated_at = NOW() WHERE id = $1 AND order_id = $2",
        [item.id, order.id, actualUnitPrice],
      );
      return { type: "item_picked", details: { item_id: item.id, actual_unit_price: actualUnitPrice } };
    });
    res.json(payload);
  }));

  app.post("/api/shop/orders/:id/items/:itemId/substitute", auth, respond(async (req, res) => {
    const payload = await mutateDriverItem(req, async (client, order, item) => {
      assertReplacementProposal(item);
      const replacementName = requiredText(req.body.replacement_name, "Replacement name", 200);
      const replacementPrice = money(req.body.replacement_unit_price, "Replacement unit price");
      const replacementReason = requiredText(req.body.replacement_reason, "Replacement reason", 500);
      await client.query(
        `UPDATE shop_order_items
         SET status = 'replacement_pending', replacement_name = $3, replacement_unit_price = $4,
             replacement_reason = $5, actual_unit_price = NULL, updated_at = NOW()
         WHERE id = $1 AND order_id = $2`,
        [item.id, order.id, replacementName, replacementPrice, replacementReason],
      );
      return { type: "replacement_proposed", details: { item_id: item.id, replacement_name: replacementName, replacement_unit_price: replacementPrice } };
    });
    res.json(payload);
  }));

  app.post("/api/shop/orders/:id/items/:itemId/unavailable", auth, respond(async (req, res) => {
    const payload = await mutateDriverItem(req, async (client, order, item) => {
      if (!["pending", "replacement_rejected"].includes(item.status)) {
        throw new ShopDeliverError(409, "INVALID_ITEM_STATE", "This item cannot be marked unavailable while a replacement decision is pending or complete.");
      }
      const reason = requiredText(req.body.reason, "Unavailable reason", 500);
      await client.query(
        `UPDATE shop_order_items
         SET status = 'refunded', actual_unit_price = NULL, replacement_reason = $3, updated_at = NOW()
         WHERE id = $1 AND order_id = $2`,
        [item.id, order.id, reason],
      );
      return { type: "item_refunded", details: { item_id: item.id, reason } };
    });
    res.json(payload);
  }));

  app.post("/api/shop/orders/:id/items/:itemId/substitution", auth, respond(async (req, res) => {
    const actor = requireRole(await currentUser(pool, req), "customer");
    guardCommercialWrite(req);
    if (typeof req.body.approved !== "boolean") {
      throw new ShopDeliverError(422, "DECISION_REQUIRED", "Choose whether to approve or reject this replacement.");
    }
    const payload = await transaction(async (client) => {
      const order = await requiredOrder(client, req.params.id, true);
      assertOrderParticipant(order, actor);
      if (order.status !== "shopping") throw new ShopDeliverError(409, "INVALID_ORDER_STATE", "This order is not accepting replacement decisions.");
      const item = await requiredItem(client, order.id, req.params.itemId);
      if (item.status !== "replacement_pending") {
        throw new ShopDeliverError(409, "REPLACEMENT_NOT_PENDING", "This replacement has already been decided or is no longer available.");
      }
      const status = req.body.approved ? "replacement_approved" : "replacement_rejected";
      await client.query("UPDATE shop_order_items SET status = $3, updated_at = NOW() WHERE id = $1 AND order_id = $2", [item.id, order.id, status]);
      await addEvent(client, order.id, actor, req.body.approved ? "replacement_approved" : "replacement_rejected", {
        item_id: item.id,
        replacement_name: item.replacement_name,
      });
      await client.query("UPDATE shop_orders SET updated_at = NOW() WHERE id = $1", [order.id]);
      return orderPayload(client, order.id);
    });
    res.json(payload);
  }));

  app.post("/api/shop/orders/:id/purchase", auth, respond(async (req, res) => {
    const actor = requireRole(await currentUser(pool, req), "driver");
    guardCommercialWrite(req);
    const payload = await transaction(async (client) => {
      const order = await requiredOrder(client, req.params.id, true);
      assertOrderParticipant(order, actor);
      const items = await client.query("SELECT * FROM shop_order_items WHERE order_id = $1 FOR UPDATE", [order.id]);
      if (!items.rows.length) throw new ShopDeliverError(409, "EMPTY_ORDER", "This shopping order has no items.");
      const purchase = assertPurchaseReady(order, items.rows, req.body);
      await client.query(
        `UPDATE shop_orders
         SET status = 'purchased', actual_item_total = $2, store_tax = $3, deposit = $4,
             receipt_total = $5, purchase_status = 'recorded_only', purchased_at = NOW(), updated_at = NOW()
         WHERE id = $1`,
        [order.id, purchase.actualItemTotal, purchase.storeTax, purchase.deposit, purchase.receiptTotal],
      );
      await addEvent(client, order.id, actor, "store_purchase_recorded", {
        ...purchase,
        payment_execution: "none",
        note: "Receipt record only; no customer charge or driver reimbursement was executed.",
      });
      return orderPayload(client, order.id);
    });
    res.json(payload);
  }));

  app.post("/api/shop/orders/:id/start-delivery", auth, respond(async (req, res) => {
    const actor = requireRole(await currentUser(pool, req), "driver");
    guardCommercialWrite(req);
    const payload = await transaction(async (client) => {
      const order = await requiredOrder(client, req.params.id, true);
      assertOrderParticipant(order, actor);
      if (order.status !== "purchased" || order.purchase_status !== "recorded_only") {
        throw new ShopDeliverError(409, "PURCHASE_REVIEW_REQUIRED", "Record and verify the store purchase before starting delivery.");
      }
      await client.query("UPDATE shop_orders SET status = 'out_for_delivery', updated_at = NOW() WHERE id = $1", [order.id]);
      await addEvent(client, order.id, actor, "delivery_started");
      return orderPayload(client, order.id);
    });
    res.json(payload);
  }));

  app.post("/api/shop/orders/:id/deliver", auth, respond(async (req, res) => {
    const actor = requireRole(await currentUser(pool, req), "driver");
    guardCommercialWrite(req);
    const payload = await transaction(async (client) => {
      const order = await requiredOrder(client, req.params.id, true);
      assertOrderParticipant(order, actor);
      if (order.status !== "out_for_delivery") {
        throw new ShopDeliverError(409, "INVALID_ORDER_STATE", "Only an order out for delivery can be marked delivered.");
      }
      await client.query("UPDATE shop_orders SET status = 'delivered', delivered_at = NOW(), updated_at = NOW() WHERE id = $1", [order.id]);
      await addEvent(client, order.id, actor, "delivered");
      return orderPayload(client, order.id);
    });
    res.json(payload);
  }));
}
