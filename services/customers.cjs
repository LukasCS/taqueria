// The customers: a steady stream of orders to the counter. ORDERS=0 means for ever.
const { callOnce, pause } = require('./lib/service.cjs');
const { MENU } = require('./lib/menu.cjs');

const RATE = Number(process.env.RATE || 2);
const ORDERS = Number(process.env.ORDERS || 0);
const TACOS = Object.keys(MENU);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

function order() {
  const lines = 1 + Math.floor(Math.random() * 2);
  return Array.from({ length: lines }, () => ({ taco: pick(TACOS), qty: 1 + Math.floor(Math.random() * 3) }));
}

async function main() {
  let taken = 0;
  console.log(`customers: ${RATE} orders a second` + (ORDERS ? `, ${ORDERS} in all` : ''));
  while (!ORDERS || taken < ORDERS) {
    const started = Date.now();
    const answer = await callOnce('counter', '/api/orders', { items: order() }, 5000).catch(() => null);
    if (answer && answer.status === 202) taken += 1;
    await pause(Math.max(0, 1000 / RATE - (Date.now() - started)));
  }
  console.log(`customers: done, ${taken} orders taken`);
}

for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0));
main();
