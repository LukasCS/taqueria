// Orders: runs the saga of every order and remembers how far each one is.
//
// Every step's result is written to this service's database before the next step starts. When the process
// dies (CRASH makes it die on purpose, between any two lines that matter), the restart picks every unfinished
// order up at its last written step and repeats the call it may or may not have made. Repeating is safe because
// each call carries a key ("order:step") and the other services do a key once.
const { createService, callOnce, pause } = require('./lib/service.cjs');
const { cost } = require('./lib/menu.cjs');
const { CALLS, next, apply } = require('./lib/saga.cjs');

const CRASH = Number(process.env.CRASH || 0);
const AT_ONCE = 40;
let dieNext = false;

function crash() {
  if (dieNext || (CRASH && Math.random() < CRASH)) process.exit(137);
}

const { db } = createService({
  name: 'orders',
  schema: `
    CREATE TABLE IF NOT EXISTS saga (id TEXT PRIMARY KEY, items TEXT NOT NULL, total INTEGER NOT NULL, state TEXT NOT NULL, done TEXT NOT NULL,
      todo TEXT, reason TEXT, retries INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS saga_state ON saga (state);
    CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
    INSERT OR IGNORE INTO meta (name, value) VALUES ('boots', 0);`,
  ops: {},
  ledger: (database) => ({
    boots: database.prepare("SELECT value FROM meta WHERE name = 'boots'").get().value,
    orders: database.prepare('SELECT * FROM saga ORDER BY created, id').all().map(read),
  }),
  extra: async ({ request, url, answer, readBody }) => {
    if (request.method === 'POST' && url.pathname === '/sagas') {
      const { id, items } = await readBody(request);
      if (typeof id !== 'string' || !/^[a-z0-9-]{6,40}$/.test(id)) return answer(400, { error: 'an order needs an id' });
      const { total } = cost(items); // throws with the reason when the order is not valid
      // The same id twice is the same order: the second request changes nothing.
      const made = db.prepare('INSERT OR IGNORE INTO saga (id, items, total, state, done, created) VALUES (?, ?, ?, ?, ?, ?)').run(id, JSON.stringify(items), total, 'ACTIVE', '[]', Date.now());
      if (made.changes) start(id);
      return answer(202, { id, total });
    }
    if (request.method === 'POST' && url.pathname === '/crash') {
      dieNext = true;
      return answer(200, { dies: 'at the next step of any order' });
    }
    return false;
  },
});

function read(row) {
  return { ...row, items: JSON.parse(row.items), done: JSON.parse(row.done), todo: row.todo ? JSON.parse(row.todo) : null };
}

const write = db.prepare('UPDATE saga SET state = ?, done = ?, todo = ?, reason = ? WHERE id = ?');
const retried = db.prepare('UPDATE saga SET retries = retries + 1 WHERE id = ?');

/** Asks until there is an answer. No answer (refused, cut off, too slow) says nothing about whether the work was done, so the same key is sent again. */
async function ask(saga, step) {
  const [service, operation] = CALLS[step];
  const { total, needs } = cost(saga.items);
  for (let attempt = 0; ; attempt += 1) {
    try {
      const { body } = await callOnce(service, `/op/${operation}`, { key: `${saga.id}:${step}`, order: saga.id, amount: total, needs });
      if (typeof body.ok === 'boolean') return body;
    } catch { /* try again below */ }
    retried.run(saga.id);
    await pause(Math.min(400, 25 * 2 ** attempt));
  }
}

async function advance(id) {
  let saga = read(db.prepare('SELECT * FROM saga WHERE id = ?').get(id));
  for (let doing = next(saga); doing; doing = next(saga)) {
    crash();
    const answer = await ask(saga, doing.step);
    crash(); // the call was made and its result is not written down yet: the worst moment to die
    saga = apply(saga, answer);
    write.run(saga.state, JSON.stringify(saga.done), saga.todo ? JSON.stringify(saga.todo) : null, saga.reason ?? null, saga.id);
  }
}

const running = new Set();
const waiting = [];

function pump() {
  while (running.size < AT_ONCE && waiting.length) {
    const id = waiting.shift();
    running.add(id);
    advance(id).catch((error) => console.log(`orders: ${id}: ${error.message}`)).finally(() => {
      running.delete(id);
      pump();
    });
  }
}

function start(id) {
  waiting.push(id);
  pump();
}

// A start after a crash: every order that was in the works continues.
db.prepare("UPDATE meta SET value = value + 1 WHERE name = 'boots'").run();
const unfinished = db.prepare("SELECT id FROM saga WHERE state = 'ACTIVE' ORDER BY created").all();
if (unfinished.length) console.log(`orders: picking up ${unfinished.length} unfinished orders`);
for (const { id } of unfinished) start(id);
