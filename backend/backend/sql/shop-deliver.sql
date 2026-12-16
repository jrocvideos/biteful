-- Shop + Deliver managed-test data model. Production migration remains explicitly gated.
CREATE TABLE IF NOT EXISTS shop_stores (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    slug VARCHAR(100) UNIQUE NOT NULL,
    name VARCHAR(200) NOT NULL,
    address TEXT NOT NULL,
    country VARCHAR(2) NOT NULL,
    region VARCHAR(20) NOT NULL,
    currency CHAR(3) NOT NULL,
    managed_test_only BOOLEAN NOT NULL DEFAULT TRUE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS shop_catalog_items (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    store_id UUID NOT NULL REFERENCES shop_stores(id) ON DELETE CASCADE,
    name VARCHAR(200) NOT NULL,
    brand VARCHAR(200),
    category VARCHAR(100) NOT NULL,
    unit_size VARCHAR(100) NOT NULL,
    estimated_unit_price NUMERIC(10,2) NOT NULL CHECK (estimated_unit_price > 0),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS shop_orders (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    customer_id UUID NOT NULL REFERENCES users(id),
    driver_id UUID REFERENCES users(id),
    store_id UUID NOT NULL REFERENCES shop_stores(id),
    status VARCHAR(40) NOT NULL DEFAULT 'awaiting_driver' CHECK (status IN ('awaiting_driver','shopping','purchased','out_for_delivery','delivered','cancelled')),
    managed_test BOOLEAN NOT NULL DEFAULT TRUE,
    currency CHAR(3) NOT NULL,
    delivery_address TEXT NOT NULL,
    delivery_instructions TEXT,
    estimated_item_total NUMERIC(10,2) NOT NULL,
    actual_item_total NUMERIC(10,2),
    store_tax NUMERIC(10,2),
    deposit NUMERIC(10,2),
    receipt_total NUMERIC(10,2),
    purchase_status VARCHAR(40) NOT NULL DEFAULT 'not_recorded' CHECK (purchase_status IN ('not_recorded','recorded_only')),
    purchased_at TIMESTAMPTZ,
    delivered_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS shop_order_items (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    order_id UUID NOT NULL REFERENCES shop_orders(id) ON DELETE CASCADE,
    catalog_item_id UUID REFERENCES shop_catalog_items(id),
    name VARCHAR(200) NOT NULL,
    brand VARCHAR(200),
    unit_size VARCHAR(100) NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99),
    estimated_unit_price NUMERIC(10,2) NOT NULL CHECK (estimated_unit_price > 0),
    actual_unit_price NUMERIC(10,2),
    substitution_preference VARCHAR(20) NOT NULL CHECK (substitution_preference IN ('best_match','specific','refund')),
    preferred_replacement VARCHAR(200),
    customer_note TEXT,
    status VARCHAR(40) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','picked','replacement_pending','replacement_approved','replacement_rejected','refunded')),
    replacement_name VARCHAR(200),
    replacement_unit_price NUMERIC(10,2),
    replacement_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (substitution_preference = 'specific' OR preferred_replacement IS NULL),
    CHECK (substitution_preference != 'specific' OR preferred_replacement IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS shop_order_events (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    order_id UUID NOT NULL REFERENCES shop_orders(id) ON DELETE CASCADE,
    actor_id UUID REFERENCES users(id),
    actor_role VARCHAR(20) NOT NULL,
    event_type VARCHAR(80) NOT NULL,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_shop_catalog_store ON shop_catalog_items(store_id) WHERE is_active = TRUE;
CREATE INDEX IF NOT EXISTS idx_shop_orders_customer ON shop_orders(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shop_orders_driver ON shop_orders(driver_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_shop_orders_available ON shop_orders(status, created_at) WHERE driver_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_shop_items_order ON shop_order_items(order_id, created_at);
CREATE INDEX IF NOT EXISTS idx_shop_items_substitution ON shop_order_items(order_id, status);
CREATE INDEX IF NOT EXISTS idx_shop_events_order ON shop_order_events(order_id, created_at);

-- A fictional managed-test catalog. These are estimates, not live retailer prices or inventory.
INSERT INTO shop_stores (id, slug, name, address, country, region, currency, managed_test_only)
VALUES ('10000000-0000-4000-8000-000000000001', 'boufet-test-market', 'Boufet Test Market', 'Managed test catalog — Vancouver, BC', 'CA', 'BC', 'CAD', TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO shop_catalog_items (id, store_id, name, brand, category, unit_size, estimated_unit_price) VALUES
('11000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'Bananas', NULL, 'Produce', '1 bunch', 2.49),
('11000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', 'Gala apples', NULL, 'Produce', '1 kg', 5.99),
('11000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000001', 'Roma tomatoes', NULL, 'Produce', '500 g', 3.79),
('11000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000001', 'Whole milk', 'Test Dairy', 'Dairy & eggs', '2 L', 5.49),
('11000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000001', 'Large eggs', 'Test Farm', 'Dairy & eggs', '12 pack', 4.99),
('11000000-0000-4000-8000-000000000006', '10000000-0000-4000-8000-000000000001', 'Greek yogurt', 'Test Dairy', 'Dairy & eggs', '750 g', 6.29),
('11000000-0000-4000-8000-000000000007', '10000000-0000-4000-8000-000000000001', 'Sourdough loaf', 'Test Bakery', 'Bakery', '675 g', 4.79),
('11000000-0000-4000-8000-000000000008', '10000000-0000-4000-8000-000000000001', 'Whole wheat bread', 'Test Bakery', 'Bakery', '600 g', 3.99),
('11000000-0000-4000-8000-000000000009', '10000000-0000-4000-8000-000000000001', 'Basmati rice', 'Test Pantry', 'Pantry', '2 kg', 9.49),
('11000000-0000-4000-8000-000000000010', '10000000-0000-4000-8000-000000000001', 'Spaghetti', 'Test Pantry', 'Pantry', '500 g', 2.29),
('11000000-0000-4000-8000-000000000011', '10000000-0000-4000-8000-000000000001', 'Sparkling water', 'Test Drinks', 'Drinks', '8 × 355 mL', 6.99),
('11000000-0000-4000-8000-000000000012', '10000000-0000-4000-8000-000000000001', 'Orange juice', 'Test Drinks', 'Drinks', '1.75 L', 5.79)
ON CONFLICT (id) DO NOTHING;
