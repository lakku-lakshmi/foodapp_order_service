// HTTP clients for upstream services. Uses native fetch (Node 18+).
const CUST = process.env.CUSTOMER_SERVICE_URL || 'http://localhost:4001';
const REST = process.env.RESTAURANT_SERVICE_URL || 'http://localhost:4002';

async function getJson(url, correlationId) {
  const r = await fetch(url, { headers: { 'X-Correlation-Id': correlationId || '' } });
  if (!r.ok) {
    const body = await r.text();
    const e = new Error(`Upstream ${url} -> ${r.status}: ${body}`);
    e.status = r.status;
    throw e;
  }
  return r.json();
}

async function postJson(url, body, correlationId) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Correlation-Id': correlationId || '' },
    body: JSON.stringify(body)
  });
  return { ok: r.ok, status: r.status };
}

const fetchRestaurant = (id, cid) => getJson(`${REST}/v1/restaurants/${id}`, cid);
const fetchMenuItem   = (id, cid) => getJson(`${REST}/v1/menu-items/${id}`, cid);
const fetchCustomer   = (id, cid) => getJson(`${CUST}/v1/customers/${id}`, cid);
const fetchAddress    = (id, cid) => getJson(`${CUST}/v1/addresses/${id}`, cid);

async function publishOrderEvent(event, correlationId) {
  const subs = (process.env.ORDER_EVENT_SUBSCRIBERS || '').split(',').map(s => s.trim()).filter(Boolean);
  await Promise.allSettled(subs.map(u => postJson(u, event, correlationId)));
}

module.exports = { fetchRestaurant, fetchMenuItem, fetchCustomer, fetchAddress, publishOrderEvent };
