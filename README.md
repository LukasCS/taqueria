# Taqueria

A taco order passes through six services. Any of them can say no, lose its answer, or the service that runs
the order can die in the middle. The order is then finished or undone, never left half done, and an audit of
every service's own books shows whether the money and the stock still agree.

**See it: https://lukascs.github.io/taqueria/** (a recording of a real run; the live one runs with one command, below)

![The live page: the audit tiles, the last orders with their steps, and the dials that break things](docs/taqueria.png)

## What it does

```
customers -> counter -> orders -> pantry      hold ingredients, hand them to the kitchen, put them back
                               -> payments    charge the card, give the money back
                               -> kitchen     cook
                               -> delivery    send a rider
```

- **A saga.** The orders service runs each order as five steps (hold ingredients, charge, cook, hand the
  ingredients over, send a rider). Each step that was done has a way to undo it. When a step is turned down
  (out of pineapple, card declined, kitchen overloaded, no rider free), what was done so far is undone, newest
  first.
- **Undoing is not always putting back.** Cooked food cannot return to the pantry. An order that finds no
  rider gets its money back and its ingredients written off as waste.
- **It survives its own death.** The orders service writes every step's result to its database before the next
  step. It can be killed between any two lines; on restart it picks every unfinished order up where the
  database says it was.
- **The same request twice is done once.** A call that got no answer may or may not have been carried out. The
  orders service sends it again with the same key (`order:step`); each service stores "this key is done, with
  this result" in the same database transaction as the work.
- **An audit that trusts nobody.** Each service has its own SQLite database. The audit reads all five and
  compares them: money kept against the price of delivered orders, ingredients gone against what was cooked,
  charges, meals and riders per order.
- **You can break it.** On the page: make payments decline cards, make any service lose its answers after
  doing the work, crash the orders service, run out of pineapple and restock it.

## Measured

`python tools/prove.py`, 2026-12-10, on one laptop: 1,000 orders per run while every service lost 15 % of its
answers and the orders service killed itself at 1 % of its steps. `MODE=naive` switches the keys off: every
request is carried out, also a repeated one.

| | safe | naive |
|---|---:|---:|
| Orders | 1,000 | 1,000 |
| Calls repeated | 936 | 834 |
| Crashes of the orders service | 104 | 123 |
| Orders charged twice | 0 | 125 |
| Money kept that is not owed | $0 | $1,502,200 |
| Orders cooked twice | 0 | 141 |
| Orders with two riders | 0 | 112 |
| Ingredients unaccounted for | 0 | 1,816 |

The naive run is there to show that the audit can fail. A check that never fails proves nothing.

## Its traces feed Boss Bars

![Boss Bars showing the taqueria's services as bosses](docs/bossbars.png)

[Boss Bars](https://github.com/LukasCS/boss-bars) turns traces into health bars. With Boss Bars running:

```
docker compose -f compose.yaml -f compose.bossbars.yaml up -d --build
```

The services have no tracing code. `services/lib/telemetry.cjs` is loaded in front of each one and sends a
span for every call when an address is set. Boss Bars then shows counter, orders, pantry, payments, kitchen
and delivery as bosses and knows who calls whom, from the traces alone.

## Run it

Needs Docker.

```
docker compose up -d --build        # then open http://127.0.0.1:8091
docker compose down -v
```

Settings (environment variables): `MODE` (`safe` or `naive`), `RATE` (orders a second, default 2), `LOST`
(share of answers every service loses), `CRASH` (share of steps at which the orders service dies),
`PINEAPPLE` (opening stock, default 400, so it runs out and can be restocked).

## How it is built

| Part | File |
|---|---|
| The saga as data: steps, what undoes what, the next step | `services/lib/saga.cjs` |
| The orders service: runs sagas, writes each step down, resumes after a crash | `services/orders.cjs` |
| What every service shares: own database, a key is done once, the dials | `services/lib/service.cjs` |
| Pantry, payments, kitchen, delivery | `services/*.cjs` |
| The audit over all books | `services/lib/audit.cjs` |
| The counter: the one door for customers and the page | `services/counter.cjs` |
| Restarts the orders service at once when it dies | `services/lib/keeper.cjs` |
| Tracing, loaded in front of each service | `services/lib/telemetry.cjs` |
| The page (live, or a recording) | `web/` |

One Node 24 image; each service is one file in it. The databases use `node:sqlite`, which ships with Node.
The only packages are the three OpenTelemetry ones for tracing.

## Decisions

- **One service runs the saga** (orchestration) instead of services reacting to each other's events. The
  whole order of steps and undo steps is then in one file and can be tested without a network.
- **The saga is pure data.** `next(saga)` and `apply(saga, answer)` have no network and no database. A test
  stops a saga after every step, reads it back as the database would, and checks that it ends the same way.
- **Retry for ever, with a key.** The orders service never gives up on a call and never guesses. "No answer"
  is not "no". Only a business answer ("card declined") turns an order around.
- **The key and the work are one transaction.** Storing the key after the work would leave a moment in which
  a crash makes the work happen twice.
- **Each service has its own database** and no service reads another's. The audit gets the books through each
  service's own door.
- **The network between the services has no way out.** Only the counter is also on a network with a port,
  bound to 127.0.0.1. The containers run as a normal user with a read-only file system.

## How it was checked

`python tools/see_it_run.py` (needs Docker, Playwright and Chrome) runs 34 checks, here and on every push in
GitHub Actions:

- 15 unit tests of the saga and the audit, inside the image.
- Both proofs with 300 orders: safe mode stays clean, naive mode is caught.
- The live page in Chrome: an order placed with the keyboard reaches its end; a dial makes payments lose
  answers and calls are repeated; the orders service is crashed and comes back; an order without a rider is
  undone with the money returned and the food written off; afterwards the books agree; nonsense is refused.
- Boss Bars is started next to it and shows the six services, and who calls whom.
- The recording page: plays, pauses, the slider reaches the end, fits a phone.

`python tools/see_it_run.py https://lukascs.github.io/taqueria/` checks the published page.

## Limits

- The services run on one computer in one Docker network. Nothing here was measured across machines.
- Payments is a stand-in: it writes a row. No real payment system is called.
- The databases live as long as the containers. `docker compose down -v` removes them.
- The orders service handles 40 orders at once in one process. More than one copy of it would need a way to
  share out the unfinished orders; that is not built.
- A step that can never succeed for a technical reason is retried for ever. There is no "give up and call a
  person" list.
- Every figure above is from one laptop and one run; the numbers of repeated calls and crashes differ from
  run to run because they are drawn at random.
- The published page is a recording. Ordering and breaking only work on the live page.
