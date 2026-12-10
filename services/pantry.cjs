// The pantry: holds ingredients for an order, then hands them to the kitchen or puts them back.
const { createService } = require('./lib/service.cjs');
const { OPENING_STOCK } = require('./lib/menu.cjs');

const changeHeld = 'UPDATE stock SET held = held + ? WHERE ingredient = ?';

function open(db, state) {
  return db.prepare('SELECT id, needs FROM reservation WHERE order_id = ? AND state = ?').all(state.order, state.state);
}

const service = createService({
  name: 'pantry',
  schema: `
    CREATE TABLE IF NOT EXISTS stock (ingredient TEXT PRIMARY KEY, opening INTEGER NOT NULL, have INTEGER NOT NULL, held INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS reservation (id INTEGER PRIMARY KEY, order_id TEXT NOT NULL, needs TEXT NOT NULL, state TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS reservation_order ON reservation (order_id);`,
  ops: {
    // Sets ingredients aside. Turned down when what is free (have minus held) is not enough.
    reserve(db, { order, needs }) {
      for (const [ingredient, n] of Object.entries(needs)) {
        const row = db.prepare('SELECT have - held AS free FROM stock WHERE ingredient = ?').get(ingredient);
        if (!row || row.free < n) return { ok: false, reason: `out of ${ingredient}` };
      }
      for (const [ingredient, n] of Object.entries(needs)) db.prepare(changeHeld).run(n, ingredient);
      db.prepare('INSERT INTO reservation (order_id, needs, state) VALUES (?, ?, ?)').run(order, JSON.stringify(needs), 'reserved');
      return { ok: true };
    },
    // Undo of reserve: puts back what is still set aside for the order. Doing it for an order with nothing set aside changes nothing.
    release(db, { order }) {
      for (const row of open(db, { order, state: 'reserved' })) {
        for (const [ingredient, n] of Object.entries(JSON.parse(row.needs))) db.prepare(changeHeld).run(-n, ingredient);
        db.prepare('UPDATE reservation SET state = ? WHERE id = ?').run('released', row.id);
      }
      return { ok: true };
    },
    // The point of no return for ingredients: they leave the pantry for the kitchen.
    consume(db, { order }) {
      for (const row of open(db, { order, state: 'reserved' })) {
        for (const [ingredient, n] of Object.entries(JSON.parse(row.needs))) {
          db.prepare('UPDATE stock SET held = held - ?, have = have - ? WHERE ingredient = ?').run(n, n, ingredient);
        }
        db.prepare('UPDATE reservation SET state = ? WHERE id = ?').run('consumed', row.id);
      }
      return { ok: true };
    },
    // Cooked food that could not be delivered cannot be put back. This only writes down that it was wasted.
    waste(db, { order }) {
      db.prepare('UPDATE reservation SET state = ? WHERE order_id = ? AND state = ?').run('wasted', order, 'consumed');
      return { ok: true };
    },
    restock(db, { ingredient, amount }) {
      const done = db.prepare('UPDATE stock SET have = have + ?, opening = opening + ? WHERE ingredient = ?').run(amount, amount, ingredient);
      return { ok: done.changes === 1 };
    },
  },
  ledger: (db) => ({ stock: db.prepare('SELECT ingredient, opening, have, held FROM stock ORDER BY ingredient').all() }),
});

for (const [ingredient, amount] of Object.entries(OPENING_STOCK)) {
  service.db.prepare('INSERT OR IGNORE INTO stock (ingredient, opening, have) VALUES (?, ?, ?)').run(ingredient, amount, amount);
}
