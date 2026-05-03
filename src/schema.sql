CREATE TABLE IF NOT EXISTS orders (
  order_id        SERIAL PRIMARY KEY,
  customer_id     INTEGER NOT NULL,
  restaurant_id   INTEGER NOT NULL,
  address_id      INTEGER NOT NULL,

  -- replicated read-model projections (denormalized, refreshed at create time)
  restaurant_name VARCHAR(160),
  address_city    VARCHAR(80),

  order_status    VARCHAR(30) NOT NULL DEFAULT 'PLACED',
  order_total     NUMERIC(10,2) NOT NULL,
  payment_status  VARCHAR(30) NOT NULL DEFAULT 'PENDING',
  created_at      TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS order_items (
  order_item_id SERIAL PRIMARY KEY,
  order_id      INTEGER NOT NULL REFERENCES orders(order_id) ON DELETE CASCADE,
  item_id       INTEGER NOT NULL,
  quantity      INTEGER NOT NULL CHECK (quantity > 0 AND quantity <= 5),
  price         NUMERIC(10,2) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orders_customer    ON orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_orders_restaurant  ON orders(restaurant_id);
CREATE INDEX IF NOT EXISTS idx_orders_status      ON orders(order_status);
CREATE INDEX IF NOT EXISTS idx_order_items_order  ON order_items(order_id);
