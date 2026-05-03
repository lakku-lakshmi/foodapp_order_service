// Seeds orders + order_items + restaurant_name/address_city projections.
// To stay true to database-per-service the projections are looked up via
// HTTP from the restaurant- and customer-services. If those are not running,
// fall back to reading the CSVs directly (dev convenience only — clearly
// flagged in logs so it is not mistaken for cross-DB access in production).
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { parse } = require('csv-parse/sync');
const { pool } = require('./db');

const seedDir = path.resolve(__dirname, '..', process.env.SEED_DIR || '../seed-data');
const load = (f) => parse(fs.readFileSync(path.join(seedDir, f), 'utf8'), { columns: true, skip_empty_lines: true });
const REST = process.env.RESTAURANT_SERVICE_URL || 'http://localhost:4002';
const CUST = process.env.CUSTOMER_SERVICE_URL || 'http://localhost:4001';

async function tryFetch(url) {
  try { const r = await fetch(url); if (!r.ok) return null; return r.json(); } catch { return null; }
}

(async () => {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('TRUNCATE order_items, orders RESTART IDENTITY CASCADE');

    const orders = load('orders.csv');
    const items  = load('order_items.csv');

    // Build projection cache via HTTP (preferred) or CSV fallback (dev only)
    const restCache = new Map();
    const addrCache = new Map();
    let httpUsed = false, csvUsed = false;

    const restCsv = (() => { try { return load('restaurants.csv'); } catch { return []; } })();
    const addrCsv = (() => { try { return load('addresses.csv'); } catch { return []; } })();

    for (const o of orders) {
      if (!restCache.has(o.restaurant_id)) {
        const r = await tryFetch(`${REST}/v1/restaurants/${o.restaurant_id}`);
        if (r) { restCache.set(o.restaurant_id, r.name); httpUsed = true; }
        else {
          const fallback = restCsv.find(x => x.restaurant_id === o.restaurant_id);
          restCache.set(o.restaurant_id, fallback ? fallback.name : null);
          csvUsed = true;
        }
      }
      if (!addrCache.has(o.address_id)) {
        const a = await tryFetch(`${CUST}/v1/addresses/${o.address_id}`);
        if (a) { addrCache.set(o.address_id, a.city); httpUsed = true; }
        else {
          const fallback = addrCsv.find(x => x.address_id === o.address_id);
          addrCache.set(o.address_id, fallback ? fallback.city : null);
          csvUsed = true;
        }
      }
    }

    for (const o of orders) {
      await c.query(
        `INSERT INTO orders(order_id, customer_id, restaurant_id, address_id,
                            restaurant_name, address_city,
                            order_status, order_total, payment_status, created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [o.order_id, o.customer_id, o.restaurant_id, o.address_id,
         restCache.get(o.restaurant_id), addrCache.get(o.address_id),
         o.order_status, o.order_total, o.payment_status, o.created_at]
      );
    }
    for (const it of items) {
      await c.query(
        'INSERT INTO order_items(order_item_id,order_id,item_id,quantity,price) VALUES($1,$2,$3,$4,$5)',
        [it.order_item_id, it.order_id, it.item_id, it.quantity, it.price]
      );
    }

    await c.query("SELECT setval('orders_order_id_seq', (SELECT MAX(order_id) FROM orders))");
    await c.query("SELECT setval('order_items_order_item_id_seq', (SELECT MAX(order_item_id) FROM order_items))");

    await c.query('COMMIT');
    console.log(`order-service seeded: ${orders.length} orders, ${items.length} order_items` +
      ` (projections via ${httpUsed ? 'HTTP' : ''}${httpUsed && csvUsed ? '+' : ''}${csvUsed ? 'CSV-fallback' : ''})`);
  } catch (e) { await c.query('ROLLBACK'); throw e; }
  finally { c.release(); await pool.end(); }
})().catch(e => { console.error(e); process.exit(1); });
