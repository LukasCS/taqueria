// What every service of the taqueria shares: its own SQLite file, the rule "the same request twice is done once",
// and the dials that make it misbehave on purpose.
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');

const PORT = 8080;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

function readBody(request) {
  return new Promise((done, fail) => {
    let text = '';
    request.on('data', (piece) => {
      text += piece;
      if (text.length > 100_000) fail(new Error('too large'));
    });
    request.on('end', () => {
      try { done(JSON.parse(text || '{}')); } catch { fail(new Error('not JSON')); }
    });
    request.on('error', fail);
  });
}

/**
 * Calls another service. Resolves to its JSON answer, or rejects when there was none (refused, cut off, too slow, 5xx).
 * The header x-boss names who is called; the tracing counts calls by it.
 */
function callOnce(service, path, body, timeoutMs = 1500) {
  return new Promise((done, fail) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const request = http.request({ host: service, port: PORT, path, method: body === undefined ? 'GET' : 'POST', timeout: timeoutMs,
      // A request without a body must not announce one: the connection is reused, and the next answer on it would be garbage.
      headers: data === null ? { 'x-boss': service } : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), 'x-boss': service } }, (response) => {
      let text = '';
      response.on('data', (piece) => { text += piece; });
      response.on('end', () => {
        if (response.statusCode >= 500) return fail(new Error(`${service} answered ${response.statusCode}`));
        try { done({ status: response.statusCode, body: JSON.parse(text) }); } catch { fail(new Error(`${service} answered something that is not JSON`)); }
      });
      response.on('error', fail);
    });
    request.on('timeout', () => request.destroy(new Error(`${service} took longer than ${timeoutMs} ms`)));
    request.on('error', fail);
    request.end(data ?? undefined);
  });
}

/**
 * A service with operations. Each operation is a function (db, body, dials) -> result that changes the database.
 * In safe mode the operation and the note "this key is done, with this result" are one database transaction,
 * so a repeated request gets the first answer and changes nothing. In naive mode the key is ignored.
 */
function createService({ name, schema, ops, ledger, extra }) {
  const db = new DatabaseSync(process.env.DATA ? `${process.env.DATA}/${name}.db` : ':memory:');
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; CREATE TABLE IF NOT EXISTS done (key TEXT PRIMARY KEY, result TEXT NOT NULL);');
  db.exec(schema);
  const safe = (process.env.MODE || 'safe') === 'safe';
  // business: share of requests the service turns down for a business reason. lost: share of answers that never arrive although the work was done.
  const dials = { business: Number(process.env.BUSINESS || 0), lost: Number(process.env.LOST || 0) };
  const remember = db.prepare('INSERT INTO done (key, result) VALUES (?, ?)');
  const recall = db.prepare('SELECT result FROM done WHERE key = ?');

  function run(op, key, body) {
    db.exec('BEGIN IMMEDIATE');
    try {
      if (safe) {
        const before = recall.get(key);
        if (before) {
          db.exec('COMMIT');
          return JSON.parse(before.result);
        }
      }
      const result = ops[op](db, body, dials);
      if (safe) remember.run(key, JSON.stringify(result));
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://x');
    const answer = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    try {
      if (request.method === 'POST' && url.pathname.startsWith('/op/')) {
        const op = url.pathname.slice(4);
        if (!Object.hasOwn(ops, op)) return answer(404, { error: `${name} has no operation ${op}` });
        const body = await readBody(request);
        if (typeof body.key !== 'string' || !body.key) return answer(400, { error: 'a request needs a key' });
        const result = run(op, body.key, body);
        // The nasty failure: the work is done and stored, and the answer never arrives. The caller cannot tell it from "not done".
        if (Math.random() < dials.lost) return request.socket.destroy();
        return answer(200, result);
      }
      if (request.method === 'GET' && url.pathname === '/ledger') return answer(200, ledger(db));
      if (request.method === 'GET' && url.pathname === '/healthz') return answer(200, { service: name, mode: safe ? 'safe' : 'naive', dials });
      if (request.method === 'POST' && url.pathname === '/dial') {
        const body = await readBody(request);
        for (const kind of ['business', 'lost']) {
          if (body[kind] !== undefined) dials[kind] = Math.min(0.9, Math.max(0, Number(body[kind]) || 0));
        }
        return answer(200, { service: name, dials });
      }
      if (extra) {
        const handled = await extra({ request, response, url, answer, readBody, db });
        if (handled !== false) return undefined;
      }
      return answer(404, { error: 'not found' });
    } catch (error) {
      return answer(error.status || 400, { error: error.message });
    }
  });
  server.listen(PORT, () => console.log(`${name}: listening (${safe ? 'safe' : 'naive'} mode)`));
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0));
  return { db, dials, server, safe };
}

module.exports = { createService, callOnce, readBody, pause, PORT };
