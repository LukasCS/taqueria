// The audit: reads every service's own books and checks that they agree. Pure: ledgers in, findings out.
// It trusts no service's opinion of itself. An order is "delivered" only when the books of four services say so.
const { cost } = require('./menu.cjs');

const count = (list, key = (x) => x) => {
  const out = new Map();
  for (const item of list) out.set(key(item), (out.get(key(item)) || 0) + 1);
  return out;
};

function audit({ orders, payments, pantry, kitchen, delivery }) {
  const charges = count(payments.charges, (row) => row.order_id);
  const refunds = count(payments.refunds, (row) => row.order_id);
  const cooked = count(kitchen.cooked);
  const dispatched = count(delivery.dispatched);
  const states = count(orders.orders, (order) => order.state);
  const found = { chargedTwice: 0, chargedNotDelivered: 0, deliveredNotCharged: 0, cookedTwice: 0, dispatchedTwice: 0, dispatchedButRejected: 0, stuck: 0 };
  const used = {};
  let owed = 0;
  const reasons = {};

  for (const order of orders.orders) {
    const c = charges.get(order.id) || 0;
    const r = refunds.get(order.id) || 0;
    if (c - r > 1 || r > c) found.chargedTwice += 1;
    if ((cooked.get(order.id) || 0) > 1) found.cookedTwice += 1;
    if ((dispatched.get(order.id) || 0) > 1) found.dispatchedTwice += 1;
    if (order.state === 'DELIVERED') {
      owed += order.total;
      if (c - r < 1) found.deliveredNotCharged += 1;
    } else if (order.state === 'REJECTED') {
      reasons[order.reason] = (reasons[order.reason] || 0) + 1;
      if (c - r === 1) found.chargedNotDelivered += 1;
      if (dispatched.get(order.id)) found.dispatchedButRejected += 1;
    } else {
      found.stuck += 1;
    }
    // Ingredients are gone for good once the pantry handed them to the kitchen: delivered orders, and cooked ones that could not be delivered.
    if (order.done.includes('consume')) {
      for (const [ingredient, n] of Object.entries(cost(order.items).needs)) used[ingredient] = (used[ingredient] || 0) + n;
    }
  }

  const sum = (rows) => rows.reduce((total, row) => total + row.amount, 0);
  const kept = sum(payments.charges) - sum(payments.refunds);
  let stockOff = 0;
  let held = 0;
  for (const row of pantry.stock) {
    stockOff += Math.abs(row.opening - row.have - (used[row.ingredient] || 0));
    held += row.held;
  }
  const active = found.stuck;
  const numbers = {
    orders: orders.orders.length, delivered: states.get('DELIVERED') || 0, rejected: states.get('REJECTED') || 0, active, reasons,
    moneyKept: kept, moneyOwed: owed, moneyOff: kept - owed, stockOff, heldForNobody: active ? null : held,
    retries: orders.orders.reduce((total, order) => total + order.retries, 0),
  };
  // "stuck" only counts as a finding when the caller says the run is over; while orders are coming in, some are always in the works.
  const wrong = found.chargedTwice + found.chargedNotDelivered + found.deliveredNotCharged + found.cookedTwice + found.dispatchedTwice + found.dispatchedButRejected
    + (numbers.moneyOff !== 0 && !active ? 1 : 0) + (stockOff !== 0 && !active ? 1 : 0) + (!active && held !== 0 ? 1 : 0);
  return { ...numbers, found, clean: wrong === 0 };
}

module.exports = { audit };
