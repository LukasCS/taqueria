// Payments: charges an order, or gives the money back.
const { createService } = require('./lib/service.cjs');

createService({
  name: 'payments',
  schema: `
    CREATE TABLE IF NOT EXISTS charge (id INTEGER PRIMARY KEY, order_id TEXT NOT NULL, amount INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS refund (id INTEGER PRIMARY KEY, order_id TEXT NOT NULL, amount INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS charge_order ON charge (order_id);`,
  ops: {
    charge(db, { order, amount }, dials) {
      if (Math.random() < dials.business) return { ok: false, reason: 'card declined' };
      db.prepare('INSERT INTO charge (order_id, amount) VALUES (?, ?)').run(order, amount);
      return { ok: true };
    },
    // Undo of charge: gives back every charge of the order that was not given back yet. Nothing charged, nothing done.
    refund(db, { order }) {
      const charged = db.prepare('SELECT COALESCE(SUM(amount), 0) AS total FROM charge WHERE order_id = ?').get(order).total;
      const returned = db.prepare('SELECT COALESCE(SUM(amount), 0) AS total FROM refund WHERE order_id = ?').get(order).total;
      if (charged > returned) db.prepare('INSERT INTO refund (order_id, amount) VALUES (?, ?)').run(order, charged - returned);
      return { ok: true };
    },
  },
  ledger: (db) => ({ charges: db.prepare('SELECT order_id, amount FROM charge').all(), refunds: db.prepare('SELECT order_id, amount FROM refund').all() }),
});
