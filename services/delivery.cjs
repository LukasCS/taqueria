// Delivery: sends a rider, unless there is none.
const { createService } = require('./lib/service.cjs');

createService({
  name: 'delivery',
  schema: 'CREATE TABLE IF NOT EXISTS dispatched (id INTEGER PRIMARY KEY, order_id TEXT NOT NULL);',
  ops: {
    dispatch(db, { order }, dials) {
      if (Math.random() < dials.business) return { ok: false, reason: 'no rider free' };
      db.prepare('INSERT INTO dispatched (order_id) VALUES (?)').run(order);
      return { ok: true };
    },
  },
  ledger: (db) => ({ dispatched: db.prepare('SELECT order_id FROM dispatched').all().map((row) => row.order_id) }),
});
