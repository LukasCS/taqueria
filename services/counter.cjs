// The counter: the one door for customers and for the page.
//   POST /api/orders   {items: [{taco, qty}]}    takes an order
//   GET  /api/state    the last orders, the books of every service, and the audit over them
//   GET  /api/audit    only the audit
//   POST /api/dial     {service, kind: "business" | "lost", percent}
//   POST /api/crash    the orders service dies at its next step
//   POST /api/restock  {ingredient, amount}
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createService, callOnce, pause } = require('./lib/service.cjs');
const { audit } = require('./lib/audit.cjs');
const { MENU } = require('./lib/menu.cjs');
const { undo } = require('./lib/saga.cjs');

const WEB = process.env.WEB || '/web';
const BOOKS = ['orders', 'payments', 'pantry', 'kitchen', 'delivery'];
const DIALS = { payments: ['business', 'lost'], kitchen: ['business', 'lost'], delivery: ['business', 'lost'], pantry: ['lost'] };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };

async function books() {
  const ledgers = await Promise.all(BOOKS.map((service) => callOnce(service, '/ledger', undefined, 4000).then((answer) => answer.body)));
  return Object.fromEntries(BOOKS.map((service, i) => [service, ledgers[i]]));
}

let cached = { at: 0, body: null };

async function state() {
  if (Date.now() - cached.at < 700 && cached.body) return cached.body;
  let body;
  try {
    const [ledgers, health] = await Promise.all([books(), Promise.all(Object.keys(DIALS).map((service) => callOnce(service, '/healthz').then((answer) => answer.body)))]);
    body = {
      ok: true, at: new Date().toISOString(), mode: health[0].mode, menu: MENU,
      audit: audit(ledgers),
      boots: ledgers.orders.boots,
      recent: ledgers.orders.orders.slice(-14).reverse().map(({ id, items, total, state: now, reason, done, todo }) => ({ id, items, total, state: now, reason, done, todo, undone: now === 'REJECTED' ? undo(done) : [] })),
      stock: ledgers.pantry.stock,
      dials: Object.fromEntries(health.map((one) => [one.service, one.dials])),
    };
  } catch (error) {
    // Usually the orders service between a crash and its restart. The page keeps the last picture and says so.
    body = { ...(cached.body || { recent: [], stock: [], dials: {}, audit: null, menu: MENU }), ok: false, at: new Date().toISOString(), problem: `a service did not answer: ${error.message}` };
  }
  cached = { at: Date.now(), body };
  return body;
}

createService({
  name: 'counter',
  schema: '',
  ops: {},
  ledger: () => ({}),
  extra: async ({ request, response, url, answer, readBody }) => {
    if (request.method === 'GET' && url.pathname === '/api/state') return answer(200, await state());
    if (request.method === 'GET' && url.pathname === '/api/audit') {
      const ledgers = await books();
      return answer(200, { ...audit(ledgers), boots: ledgers.orders.boots });
    }

    if (request.method === 'POST' && url.pathname === '/api/orders') {
      const { items } = await readBody(request);
      const id = crypto.randomUUID().slice(0, 13);
      // The id is made here, once. If the orders service is slow or just restarting, the same id is sent again: still one order.
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const taken = await callOnce('orders', '/sagas', { id, items }).catch(() => null);
        if (taken) return answer(taken.status, taken.body);
        await pause(100 * (attempt + 1));
      }
      return answer(503, { error: 'the taqueria cannot take orders right now' });
    }

    if (request.method === 'POST' && url.pathname === '/api/dial') {
      const { service, kind, percent } = await readBody(request);
      // The service name becomes a host name: only names from the list above.
      if (!Object.hasOwn(DIALS, service) || !DIALS[service].includes(kind)) return answer(400, { error: 'that dial does not exist' });
      const value = Math.min(90, Math.max(0, Number(percent) || 0)) / 100;
      const set = await callOnce(service, '/dial', { [kind]: value });
      cached.at = 0;
      return answer(200, set.body);
    }

    if (request.method === 'POST' && url.pathname === '/api/crash') {
      const said = await callOnce('orders', '/crash', {}).catch(() => null);
      return said ? answer(200, said.body) : answer(502, { error: 'the orders service did not answer; it may be restarting already' });
    }

    if (request.method === 'POST' && url.pathname === '/api/restock') {
      const { ingredient, amount } = await readBody(request);
      if (!Number.isInteger(amount) || amount < 1 || amount > 100000) return answer(400, { error: 'an amount is a whole number from 1 to 100,000' });
      const done = await callOnce('pantry', '/op/restock', { key: `restock:${crypto.randomUUID()}`, ingredient: String(ingredient), amount });
      cached.at = 0;
      return answer(done.body.ok ? 200 : 400, done.body.ok ? { ingredient, amount } : { error: 'the pantry does not keep that' });
    }

    if (request.method === 'GET') {
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const file = path.join(WEB, name);
      if (path.dirname(file) === WEB && fs.existsSync(file)) {
        response.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
        response.end(fs.readFileSync(file));
        return undefined;
      }
    }
    return false;
  },
});
