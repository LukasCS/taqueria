// The kitchen: cooks an order, unless it has too much on.
const { createService } = require('./lib/service.cjs');

createService({
  name: 'kitchen',
  schema: 'CREATE TABLE IF NOT EXISTS cooked (id INTEGER PRIMARY KEY, order_id TEXT NOT NULL);',
  ops: {
    cook(db, { order }, dials) {
      if (Math.random() < dials.business) return { ok: false, reason: 'kitchen overloaded' };
      db.prepare('INSERT INTO cooked (order_id) VALUES (?)').run(order);
      return { ok: true };
    },
  },
  ledger: (db) => ({ cooked: db.prepare('SELECT order_id FROM cooked').all().map((row) => row.order_id) }),
});
