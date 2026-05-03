const express = require('express');
const { pool, query } = require('../db');
const { HttpError } = require('../middleware/error');
const { parsePaging, buildFilters } = require('../util/pagination');
const { fetchRestaurant, fetchMenuItem, fetchAddress, fetchCustomer, publishOrderEvent } = require('../clients');

const TAX_RATE = Number(process.env.TAX_RATE || 0.05);
const DELIVERY_FEE = Number(process.env.DELIVERY_FEE || 30);
const MAX_ITEMS = Number(process.env.MAX_ITEMS_PER_ORDER || 20);
const MAX_QTY = Number(process.env.MAX_QTY_PER_ITEM || 5);

const router = express.Router();

router.get('/', async (req, res, next) => {
  try {
    const { page, pageSize, offset, limit } = parsePaging(req.query);
    const { where, values } = buildFilters(req.query, {
      customerId: 'customer_id', restaurantId: 'restaurant_id',
      status: 'order_status', paymentStatus: 'payment_status'
    });
    const totalRow = await query(`SELECT COUNT(*)::int AS n FROM orders ${where}`, values);
    const rows = await query(`SELECT * FROM orders ${where} ORDER BY order_id DESC LIMIT ${limit} OFFSET ${offset}`, values);
    res.json({ page, pageSize, total: totalRow.rows[0].n, items: rows.rows });
  } catch (e) { next(e); }
});

router.get('/:id', async (req, res, next) => {
  try {
    const o = await query('SELECT * FROM orders WHERE order_id=$1', [req.params.id]);
    if (!o.rows[0]) throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found');
    const items = await query('SELECT * FROM order_items WHERE order_id=$1 ORDER BY order_item_id', [req.params.id]);
    const order = { ...o.rows[0], items: items.rows };

    // API composition: optional ?expand=customer,restaurant
    const expand = String(req.query.expand || '').split(',').filter(Boolean);
    if (expand.includes('customer')) {
      try { order.customer = await fetchCustomer(order.customer_id, req.correlationId); } catch { order.customer = null; }
    }
    if (expand.includes('restaurant')) {
      try { order.restaurant = await fetchRestaurant(order.restaurant_id, req.correlationId); } catch { order.restaurant = null; }
    }
    res.json(order);
  } catch (e) { next(e); }
});

router.get('/:id/summary', async (req, res, next) => {
  try {
    const o = await query(
      `SELECT order_id, customer_id, restaurant_id, restaurant_name, address_city,
              order_status, payment_status, order_total, created_at
       FROM orders WHERE order_id=$1`, [req.params.id]);
    if (!o.rows[0]) throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found');
    const cnt = await query('SELECT COUNT(*)::int AS n, COALESCE(SUM(quantity),0)::int AS units FROM order_items WHERE order_id=$1', [req.params.id]);
    res.json({ ...o.rows[0], item_lines: cnt.rows[0].n, total_units: cnt.rows[0].units });
  } catch (e) { next(e); }
});

router.post('/', async (req, res, next) => {
  const client = await pool.connect();
  try {
    const { customer_id, restaurant_id, address_id, items } = req.body || {};
    if (!customer_id || !restaurant_id || !address_id || !Array.isArray(items) || items.length === 0)
      throw new HttpError(400, 'VALIDATION_ERROR', 'customer_id, restaurant_id, address_id, items[] required');
    if (items.length > MAX_ITEMS)
      throw new HttpError(400, 'TOO_MANY_LINES', `Max ${MAX_ITEMS} item lines per order`);
    for (const it of items) {
      if (!it.item_id || !it.quantity) throw new HttpError(400, 'VALIDATION_ERROR', 'each item needs item_id and quantity');
      if (it.quantity < 1 || it.quantity > MAX_QTY)
        throw new HttpError(400, 'INVALID_QUANTITY', `Quantity must be 1..${MAX_QTY}`);
    }

    // 1) Verify restaurant is open (API call, no cross-DB join)
    const restaurant = await fetchRestaurant(restaurant_id, req.correlationId);
    if (!restaurant.is_open) throw new HttpError(409, 'RESTAURANT_CLOSED', 'Restaurant is currently closed');

    // 2) Verify items: belong to this restaurant, available, and capture trusted price
    const priced = [];
    for (const it of items) {
      const m = await fetchMenuItem(it.item_id, req.correlationId);
      if (m.restaurant_id !== restaurant_id)
        throw new HttpError(400, 'ITEM_RESTAURANT_MISMATCH', `Item ${it.item_id} does not belong to restaurant ${restaurant_id}`);
      if (!m.is_available)
        throw new HttpError(409, 'ITEM_UNAVAILABLE', `Item ${it.item_id} is unavailable`);
      priced.push({ item_id: it.item_id, quantity: it.quantity, price: Number(m.price) });
    }

    // 3) Verify address & ownership; capture city projection
    const address = await fetchAddress(address_id, req.correlationId);
    if (Number(address.customer_id) !== Number(customer_id))
      throw new HttpError(400, 'ADDRESS_NOT_OWNED', 'Address does not belong to this customer');

    // 4) Compute total: sum(price*qty) + 5% tax + delivery fee
    const subtotal = priced.reduce((s, p) => s + p.price * p.quantity, 0);
    const tax = +(subtotal * TAX_RATE).toFixed(2);
    const total = +(subtotal + tax + DELIVERY_FEE).toFixed(2);

    // 5) Optional: client-supplied total cross-check
    if (req.body.expected_total !== undefined) {
      const expected = Number(req.body.expected_total);
      if (Math.abs(expected - total) > 0.01)
        throw new HttpError(409, 'TOTAL_MISMATCH', `Server total ${total} differs from client total ${expected}`);
    }

    await client.query('BEGIN');
    const ord = await client.query(
      `INSERT INTO orders(customer_id, restaurant_id, address_id, restaurant_name, address_city,
                          order_status, order_total, payment_status)
       VALUES($1,$2,$3,$4,$5,'PLACED',$6,'PENDING') RETURNING *`,
      [customer_id, restaurant_id, address_id, restaurant.name, address.city, total]
    );
    const orderId = ord.rows[0].order_id;
    for (const p of priced) {
      await client.query(
        'INSERT INTO order_items(order_id,item_id,quantity,price) VALUES($1,$2,$3,$4)',
        [orderId, p.item_id, p.quantity, p.price]
      );
    }
    await client.query('COMMIT');

    const out = { ...ord.rows[0], items: priced, breakdown: { subtotal, tax, delivery_fee: DELIVERY_FEE, total } };
    publishOrderEvent({ type: 'ORDER_PLACED', order_id: orderId, customer_id, restaurant_id, total, address_city: address.city }, req.correlationId);
    res.status(201).json(out);
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    if (e.status === 404) return next(new HttpError(400, 'UPSTREAM_NOT_FOUND', e.message));
    next(e);
  } finally {
    client.release();
  }
});

router.post('/:id/confirm', async (req, res, next) => {
  try {
    const r = await query(
      `UPDATE orders SET order_status='CONFIRMED'
       WHERE order_id=$1 AND order_status='PLACED' RETURNING *`,
      [req.params.id]
    );
    if (!r.rows[0]) throw new HttpError(409, 'INVALID_STATE', 'Order is not in PLACED state');
    publishOrderEvent({ type: 'ORDER_CONFIRMED', order_id: r.rows[0].order_id }, req.correlationId);
    res.json(r.rows[0]);
  } catch (e) { next(e); }
});

router.post('/:id/cancel', async (req, res, next) => {
  try {
    const r = await query(
      `UPDATE orders SET order_status='CANCELLED'
       WHERE order_id=$1 AND order_status NOT IN ('DELIVERED','CANCELLED') RETURNING *`,
      [req.params.id]
    );
    if (!r.rows[0]) throw new HttpError(409, 'INVALID_STATE', 'Order cannot be cancelled in its current state');
    publishOrderEvent({ type: 'ORDER_CANCELLED', order_id: r.rows[0].order_id }, req.correlationId);
    res.json(r.rows[0]);
  } catch (e) { next(e); }
});

// Called by payment-service to update payment_status
router.post('/:id/payment-status', async (req, res, next) => {
  try {
    const { payment_status } = req.body || {};
    const allowed = ['PENDING','SUCCESS','FAILED','REFUNDED','INITIATED'];
    if (!allowed.includes(payment_status))
      throw new HttpError(400, 'VALIDATION_ERROR', `payment_status must be one of ${allowed.join(',')}`);
    const r = await query('UPDATE orders SET payment_status=$1 WHERE order_id=$2 RETURNING *', [payment_status, req.params.id]);
    if (!r.rows[0]) throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found');
    res.json(r.rows[0]);
  } catch (e) { next(e); }
});

module.exports = router;
