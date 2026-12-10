const test = require('node:test');
const assert = require('node:assert/strict');
const { FORWARD, undo, next, apply } = require('../lib/saga.cjs');
const { audit } = require('../lib/audit.cjs');
const { cost, MENU } = require('../lib/menu.cjs');

const fresh = () => ({ id: 'o1', state: 'ACTIVE', done: [], todo: null, reason: null });
/** Runs a saga to its end with the given answers by step name. Returns the final saga and the calls made, in order. */
function play(answers = {}, from = fresh()) {
  let saga = from;
  const calls = [];
  for (let doing = next(saga); doing; doing = next(saga)) {
    calls.push(doing.step);
    saga = apply(saga, answers[doing.step] ?? { ok: true });
  }
  return { saga, calls };
}

test('an order that nobody turns down takes five steps and is delivered', () => {
  const { saga, calls } = play();
  assert.deepEqual(calls, ['reserve', 'charge', 'cook', 'consume', 'dispatch']);
  assert.equal(saga.state, 'DELIVERED');
  assert.equal(saga.todo, null);
});

test('out of stock: nothing was done, so nothing is undone', () => {
  const { saga, calls } = play({ reserve: { ok: false, reason: 'out of pineapple' } });
  assert.deepEqual(calls, ['reserve']);
  assert.deepEqual([saga.state, saga.reason], ['REJECTED', 'out of pineapple']);
});

test('card declined: the ingredients go back', () => {
  const { saga, calls } = play({ charge: { ok: false, reason: 'card declined' } });
  assert.deepEqual(calls, ['reserve', 'charge', 'release']);
  assert.equal(saga.state, 'REJECTED');
});

test('kitchen overloaded: the money goes back first, then the ingredients', () => {
  const { calls } = play({ cook: { ok: false, reason: 'kitchen overloaded' } });
  assert.deepEqual(calls, ['reserve', 'charge', 'cook', 'refund', 'release']);
});

test('no rider: the food is cooked, so it is written off instead of put back', () => {
  const { saga, calls } = play({ dispatch: { ok: false, reason: 'no rider free' } });
  assert.deepEqual(calls, ['reserve', 'charge', 'cook', 'consume', 'dispatch', 'refund', 'waste']);
  assert.deepEqual([saga.state, saga.reason, saga.done.includes('consume')], ['REJECTED', 'no rider free', true]);
});

test('undo covers every prefix of the forward steps', () => {
  assert.deepEqual(FORWARD.map((_, i) => undo(FORWARD.slice(0, i))), [[], ['release'], ['refund', 'release'], ['refund', 'release'], ['refund', 'waste']]);
});

test('a saga read back from the database at any point ends the same way as one that never stopped', () => {
  for (const answers of [{}, { cook: { ok: false, reason: 'kitchen overloaded' } }, { dispatch: { ok: false, reason: 'no rider free' } }]) {
    const whole = play(answers);
    for (let stopAfter = 0; stopAfter < whole.calls.length; stopAfter += 1) {
      let saga = fresh();
      for (let i = 0; i < stopAfter; i += 1) saga = apply(saga, answers[next(saga).step] ?? { ok: true });
      const stored = JSON.parse(JSON.stringify(saga)); // what the database holds at the moment of the crash
      const resumed = play(answers, stored);
      assert.deepEqual(resumed.saga, whole.saga);
      assert.deepEqual(resumed.calls, whole.calls.slice(stopAfter));
    }
  }
});

test('apply does not change the saga it was given, and a finished saga has no next step', () => {
  const before = fresh();
  apply(before, { ok: true });
  assert.deepEqual(before, fresh());
  assert.equal(next(play().saga), null);
});

test('the price and the ingredients of an order; nonsense is refused', () => {
  assert.deepEqual(cost([{ taco: 'pastor', qty: 2 }, { taco: 'veggie', qty: 1 }]), { total: 2 * MENU.pastor.price + MENU.veggie.price, needs: { tortilla: 6, pork: 2, pineapple: 2, beans: 1, cheese: 1 } });
  for (const bad of [[], [{ taco: 'pizza', qty: 1 }], [{ taco: 'pastor', qty: 0 }], [{ taco: 'pastor', qty: 1.5 }], [{ taco: 'pastor', qty: 21 }], [{ taco: '__proto__', qty: 1 }], 'pastor']) {
    assert.throws(() => cost(bad));
  }
});

// Books of a small day: o1 delivered, o2 turned down by the card, o3 cooked but no rider.
const order = (id, state, done, reason = null) => ({ id, items: [{ taco: 'pastor', qty: 1 }], total: 3200, state, done, todo: null, reason, retries: 1 });
function books(change = () => {}) {
  const ledgers = {
    orders: { orders: [order('o1', 'DELIVERED', FORWARD), order('o2', 'REJECTED', ['reserve'], 'card declined'), order('o3', 'REJECTED', ['reserve', 'charge', 'cook', 'consume'], 'no rider free')] },
    payments: { charges: [{ order_id: 'o1', amount: 3200 }, { order_id: 'o3', amount: 3200 }], refunds: [{ order_id: 'o3', amount: 3200 }] },
    pantry: { stock: [{ ingredient: 'tortilla', opening: 100, have: 96, held: 0 }, { ingredient: 'pork', opening: 50, have: 48, held: 0 }, { ingredient: 'pineapple', opening: 10, have: 8, held: 0 }] },
    kitchen: { cooked: ['o1', 'o3'] },
    delivery: { dispatched: ['o1'] },
  };
  change(ledgers);
  return audit(ledgers);
}

test('books that agree are clean: money for one order, ingredients for two (one delivered, one wasted)', () => {
  const result = books();
  assert.equal(result.clean, true);
  assert.deepEqual([result.delivered, result.rejected, result.active, result.moneyKept, result.moneyOwed, result.stockOff, result.retries], [1, 2, 0, 3200, 3200, 0, 3]);
  assert.deepEqual(result.reasons, { 'card declined': 1, 'no rider free': 1 });
});

test('a second charge for a delivered order is found, with the amount', () => {
  const result = books((l) => l.payments.charges.push({ order_id: 'o1', amount: 3200 }));
  assert.deepEqual([result.clean, result.found.chargedTwice, result.moneyOff], [false, 1, 3200]);
});

test('a turned-down order that kept the money is found', () => {
  const result = books((l) => l.payments.refunds.pop());
  assert.deepEqual([result.clean, result.found.chargedNotDelivered, result.moneyOff], [false, 1, 3200]);
});

test('a delivered order nobody paid for is found', () => {
  const result = books((l) => l.payments.charges.shift());
  assert.deepEqual([result.clean, result.found.deliveredNotCharged, result.moneyOff], [false, 1, -3200]);
});

test('food cooked twice, two riders, a rider for a turned-down order, and missing stock are each found', () => {
  assert.equal(books((l) => l.kitchen.cooked.push('o1')).found.cookedTwice, 1);
  assert.equal(books((l) => l.delivery.dispatched.push('o1')).found.dispatchedTwice, 1);
  assert.equal(books((l) => l.delivery.dispatched.push('o3')).found.dispatchedButRejected, 1);
  const short = books((l) => { l.pantry.stock[0].have -= 2; });
  assert.deepEqual([short.clean, short.stockOff], [false, 2]);
  assert.equal(books((l) => { l.pantry.stock[1].held = 1; }).clean, false); // held for an order that no longer exists
});

test('an order in the works is not a finding: its money is taken and its food is not delivered yet', () => {
  const result = books((l) => {
    l.orders.orders.push(order('o4', 'ACTIVE', ['reserve', 'charge']));
    l.payments.charges.push({ order_id: 'o4', amount: 3200 });
    l.pantry.stock[0].held = 2;
  });
  assert.deepEqual([result.clean, result.active, result.moneyOff, result.heldForNobody], [true, 1, 3200, null]);
});
