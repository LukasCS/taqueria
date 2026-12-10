// The page. It draws one state: from the counter (live, asked every second) or from a recording of a real run.
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  for (const child of children) node.append(child);
  return node;
};
const n = (value) => value.toLocaleString('en-US');
const money = (value) => `$${n(value)}`;
const STEPS = [['reserve', 'Ingredients held'], ['charge', 'Card charged'], ['cook', 'Cooked'], ['consume', 'Ingredients used'], ['dispatch', 'Rider sent']];
const UNDONE = { refund: 'money returned', release: 'ingredients put back', waste: 'food written off' };
const DIAL_TEXT = { payments: ['declines', 'of cards'], kitchen: ['turns down', 'of orders'], delivery: ['has no rider for', 'of orders'] };
const FOUND_TEXT = {
  chargedTwice: 'orders charged more than once', chargedNotDelivered: 'orders charged but not delivered', deliveredNotCharged: 'orders delivered but not paid',
  cookedTwice: 'orders cooked more than once', dispatchedTwice: 'orders with more than one rider', dispatchedButRejected: 'riders sent for orders that were turned down',
};
let live = false;

const post = (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  .then((answer) => answer.json().then((data) => ({ ok: answer.ok, data }))).catch(() => ({ ok: false, data: { error: 'the counter did not answer' } }));

function drawBooks(state) {
  const a = state.audit;
  $('problem').hidden = state.ok !== false;
  if (state.ok === false) $('problem').textContent = `Showing the last picture: ${state.problem}`;
  if (!a) return;
  const tile = (label, value, cls = '', note = '') => el('div', { className: cls }, el('dt', { textContent: label }), el('dd', { textContent: value }), el('p', { className: 'soft', textContent: note }));
  const settled = a.active === 0;
  $('tiles').replaceChildren(
    tile('Orders', n(a.orders), '', `${n(a.delivered)} delivered, ${n(a.rejected)} turned down and undone, ${n(a.active)} in the works`),
    tile('Money', a.moneyOff === 0 ? 'agrees' : `off by ${money(a.moneyOff)}`, a.moneyOff === 0 ? 'good' : settled ? 'bad' : '', `${money(a.moneyKept)} kept, ${money(a.moneyOwed)} for delivered orders${a.moneyOff !== 0 && !settled ? ' (orders in the works are paid but not delivered yet)' : ''}`),
    tile('Stock', a.stockOff === 0 ? 'agrees' : `off by ${n(a.stockOff)}`, a.stockOff === 0 ? 'good' : 'bad', 'what left the pantry against what the kitchen got'),
    tile('Calls repeated', n(a.retries), '', 'no answer came, so the same call was sent again'),
    tile('Restarts of the orders service', n(Math.max(0, (state.boots ?? 1) - 1)), '', 'each time it picked the unfinished orders up'));
  const findings = Object.entries(a.found).filter(([key, count]) => count > 0 && key !== 'stuck');
  $('found').replaceChildren(...findings.map(([key, count]) => el('li', { textContent: `✗ ${n(count)} ${FOUND_TEXT[key]}` })));
  document.body.dataset.clean = String(a.clean);
  document.body.dataset.orders = String(a.orders);
  document.body.dataset.retries = String(a.retries);
  document.body.dataset.boots = String(state.boots ?? 0);
  document.body.dataset.moneyOff = String(a.moneyOff);
}

function drawOrders(state) {
  $('orders').replaceChildren(...state.recent.map((order) => {
    const failedAt = order.state === 'REJECTED' || order.todo ? order.done.length : -1;
    const marks = STEPS.map(([step, label], i) => {
      const mark = order.done.includes(step) ? '✓' : i === failedAt ? '✗' : '·';
      return el('li', { className: mark === '✓' ? 'done' : mark === '✗' ? 'failed' : 'todo', textContent: `${mark} ${label}` });
    });
    const what = order.items.map((line) => `${line.qty} ${line.taco}`).join(', ');
    const verdict = order.state === 'DELIVERED' ? 'Delivered'
      : order.state === 'REJECTED' ? `Turned down: ${order.reason}${order.undone.length ? `. Undone: ${order.undone.map((step) => UNDONE[step]).join(', ')}` : ''}`
      : order.todo ? `Being undone: ${order.reason}` : 'In the works';
    const item = el('li', { className: `order-row ${order.state.toLowerCase()}` },
      el('p', { className: 'what' }, el('strong', { textContent: what }), ` ${money(order.total)}`),
      el('ol', { className: 'steps' }, ...marks),
      el('p', { className: 'verdict', textContent: verdict }));
    item.dataset.id = order.id;
    item.dataset.state = order.state;
    return item;
  }));
}

function drawSide(state) {
  $('stock').replaceChildren(...state.stock.map((row) => el('tr', {}, el('th', { scope: 'row', textContent: row.ingredient }), el('td', { className: 'n', textContent: n(row.have) }), el('td', { className: 'n', textContent: n(row.held) }))));
  if (!$('menu').children.length) {
    for (const [taco, { price, needs }] of Object.entries(state.menu)) {
      const input = el('input', { type: 'number', min: '0', max: '20', value: taco === 'pastor' ? '2' : '0', id: `qty-${taco}`, name: taco, inputMode: 'numeric' });
      $('menu').append(el('label', { htmlFor: `qty-${taco}` }, el('span', { textContent: `${taco} ${money(price)}` }), el('small', { className: 'soft', textContent: Object.entries(needs).map(([i, q]) => `${q} ${i}`).join(', ') }), input));
    }
  }
  if (!$('dials').children.length && Object.keys(state.dials).length) {
    const dial = (service, kind, before, after) => {
      const id = `dial-${service}-${kind}`;
      const input = el('input', { type: 'number', min: '0', max: '90', step: '5', id, inputMode: 'numeric' });
      input.dataset.service = service;
      input.dataset.kind = kind;
      input.addEventListener('change', async () => {
        if (!live) return;
        const { ok, data } = await post('api/dial', { service, kind, percent: Number(input.value) });
        $('did').textContent = ok ? `Set: ${service} ${before} ${Math.round(data.dials[kind] * 100)} % ${after}.` : `That did not work: ${data.error}`;
      });
      return el('label', { htmlFor: id }, `${service} ${before} `, input, ` % ${after}`);
    };
    for (const service of Object.keys(state.dials)) {
      if (DIAL_TEXT[service]) $('dials').append(dial(service, 'business', ...DIAL_TEXT[service]));
      $('dials').append(dial(service, 'lost', 'loses', 'of its answers'));
    }
  }
  for (const input of $('dials').querySelectorAll('input')) {
    input.readOnly = !live;
    if (document.activeElement !== input) input.value = String(Math.round((state.dials[input.dataset.service]?.[input.dataset.kind] ?? 0) * 100));
  }
  for (const button of document.querySelectorAll('#crash, #restock, #order button')) button.setAttribute('aria-disabled', String(!live));
  for (const input of $('menu').querySelectorAll('input')) input.readOnly = !live;
}

function draw(state) {
  drawBooks(state);
  if (state.recent) drawOrders(state);
  if (state.stock && state.menu) drawSide(state);
  document.body.dataset.ready = 'yes';
}

$('order').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!live) return;
  const items = [...$('menu').querySelectorAll('input')].map((input) => ({ taco: input.name, qty: Number(input.value) })).filter((line) => line.qty > 0);
  if (!items.length) { $('ordered').textContent = 'Choose at least one taco.'; return; }
  const { ok, data } = await post('api/orders', { items });
  $('ordered').textContent = ok ? `Order ${data.id} is in: ${money(data.total)}. Watch it in the list.` : `That did not work: ${data.error}`;
  document.body.dataset.mine = ok ? data.id : '';
});
$('crash').addEventListener('click', async () => {
  if (!live) return;
  const { ok, data } = await post('api/crash', {});
  $('did').textContent = ok ? 'The orders service dies at its next step and starts again by itself.' : `That did not work: ${data.error}`;
});
$('restock').addEventListener('click', async () => {
  if (!live) return;
  const { ok, data } = await post('api/restock', { ingredient: 'pineapple', amount: 200 });
  $('did').textContent = ok ? '200 pineapple added to the pantry.' : `That did not work: ${data.error}`;
});

async function proofTable() {
  const proof = await fetch('proof.json').then((answer) => answer.json()).catch(() => null);
  if (!proof) { $('proof-section').hidden = true; return; }
  $('proof-about').textContent = `Measured on ${proof.date}: ${n(proof.orders)} orders each, while every service lost ${proof.lostPercent} % of its answers and the orders service killed itself at ${proof.crashPercent} % of its steps.`;
  const text = { safe: 'safe: a key is done once', naive: 'naive: every request is carried out' };
  $('proof').replaceChildren(...proof.runs.map((run) => el('tr', { className: run.clean ? 'exact' : 'wrong' },
    el('th', { scope: 'row', textContent: text[run.mode] }),
    ...[n(run.orders), n(run.retries), n(run.crashes), n(run.chargedTwice), money(run.moneyOff), n(run.cookedTwice), n(run.dispatchedTwice), n(run.stockOff)].map((value) => el('td', { className: 'n', textContent: value })))));
}

function replay(recording) {
  const frames = recording.frames;
  const step = recording.stepSeconds;
  const last = frames.length - 1;
  let index = 0;
  let playing = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  $('replay').hidden = false;
  $('replay-about').textContent = `A real run, recorded on ${recording.recordedAt.slice(0, 10)}: ${recording.story} The live taqueria, where you can order and break things, runs on your own computer (see the link at the bottom).`;
  $('scrub').max = String(last);
  $('length').textContent = String(last * step);
  const show = () => {
    draw(frames[index]);
    $('scrub').value = String(index);
    $('clock').textContent = String(index * step);
    $('scrub').setAttribute('aria-valuetext', `second ${index * step} of ${last * step}`);
    $('note').textContent = recording.notes.filter((note) => note.frame <= index).map((note) => note.text).slice(-1)[0] ?? '';
  };
  const button = $('play');
  const label = () => { button.textContent = playing ? 'Pause' : 'Play'; button.setAttribute('aria-pressed', String(playing)); };
  button.addEventListener('click', () => { playing = !playing; label(); });
  $('scrub').addEventListener('input', () => { index = Number($('scrub').value); playing = false; label(); show(); });
  setInterval(() => { if (playing) { index = index >= last ? 0 : index + 1; show(); } }, recording.playEveryMs ?? 800);
  label();
  show();
}

async function begin() {
  proofTable();
  const first = await fetch('api/state').then((answer) => (answer.ok ? answer.json() : null)).catch(() => null);
  if (first && 'audit' in first) {
    live = true;
    $('mode').textContent = `Live: these services run on this computer right now, in ${first.mode ?? 'safe'} mode${first.mode === 'naive' ? ' (repeated requests are carried out again)' : ' (a repeated request is done once)'}.`;
    draw(first);
    setInterval(async () => {
      const state = await fetch('api/state').then((answer) => answer.json()).catch(() => null);
      if (state) draw(state);
    }, 1000);
  } else {
    $('mode').textContent = 'Recording: this page has no services behind it, so it plays back a real run.';
    replay(await fetch('recording.json').then((answer) => answer.json()));
  }
  document.body.dataset.mode = live ? 'live' : 'recording';
}

begin();
