// The saga of one order, as data. Pure: no network, no database.
//
// Forward:   reserve ingredients -> charge the card -> cook -> hand the ingredients to the kitchen -> send a rider
// Each step is a call to another service, and each can be turned down for a business reason
// (out of stock, card declined, kitchen overloaded, no rider free). Then what was done so far is undone, newest first.

const FORWARD = ['reserve', 'charge', 'cook', 'consume', 'dispatch'];

// step -> [service, operation]
const CALLS = {
  reserve: ['pantry', 'reserve'], charge: ['payments', 'charge'], cook: ['kitchen', 'cook'], consume: ['pantry', 'consume'], dispatch: ['delivery', 'dispatch'],
  refund: ['payments', 'refund'], release: ['pantry', 'release'], waste: ['pantry', 'waste'],
};

/**
 * What has to be undone, in order, given the forward steps that succeeded.
 * Undoing is not always "put it back": cooked food cannot return to the pantry, so after `consume`
 * the ingredients are written off as waste instead of released.
 */
function undo(done) {
  const steps = [];
  if (done.includes('charge')) steps.push('refund');
  if (done.includes('consume')) steps.push('waste');
  else if (done.includes('reserve')) steps.push('release');
  return steps;
}

/** The next thing to do for a saga, or null when it is finished. */
function next(saga) {
  if (saga.state !== 'ACTIVE') return null;
  if (saga.todo) return saga.todo.length ? { step: saga.todo[0], undoing: true } : null;
  return saga.done.length < FORWARD.length ? { step: FORWARD[saga.done.length], undoing: false } : null;
}

/** The saga after the answer to its next step. Returns a new object. */
function apply(saga, answer) {
  const now = { ...saga, done: [...saga.done], todo: saga.todo ? [...saga.todo] : null };
  const doing = next(now);
  if (!doing) return now;
  if (doing.undoing) {
    now.todo.shift();
    if (!now.todo.length) now.state = 'REJECTED';
  } else if (answer.ok) {
    now.done.push(doing.step);
    if (now.done.length === FORWARD.length) now.state = 'DELIVERED';
  } else {
    now.reason = answer.reason;
    now.todo = undo(now.done);
    if (!now.todo.length) now.state = 'REJECTED';
  }
  return now;
}

module.exports = { FORWARD, CALLS, undo, next, apply };
