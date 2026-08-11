/**
 * Cognigy Slow/Flaky API Test Harness
 * ------------------------------------
 * A deliberately unreliable HTTP API for testing timeout, retry, latency and
 * error-handling behaviour in Cognigy.AI HTTP Request nodes / AI Agent tools.
 *
 *   npm install && npm start        -> http://localhost:3000
 *
 * Every endpoint accepts an optional `delay` (ms) and returns JSON.
 */

const express = require('express');

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.API_KEY || ''; // set to enable auth testing
const MAX_DELAY_MS = 600000; // 10 min hard cap

// ---------------------------------------------------------------- helpers ---

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Read a delay (ms) from query, body or header. Supports "2s"/"1m" suffixes. */
function getDelay(req, fallback = 0) {
  const raw =
    req.query.delay ??
    req.body?.delay ??
    req.get('x-delay') ??
    fallback;
  if (raw === undefined || raw === null || raw === '') return fallback;
  const s = String(raw).trim().toLowerCase();
  let ms;
  if (s.endsWith('ms')) ms = parseFloat(s);
  else if (s.endsWith('s')) ms = parseFloat(s) * 1000;
  else if (s.endsWith('m')) ms = parseFloat(s) * 60000;
  else ms = parseFloat(s);
  if (Number.isNaN(ms) || ms < 0) return fallback;
  return Math.min(ms, MAX_DELAY_MS);
}

const num = (v, fallback) => {
  const n = parseFloat(v);
  return Number.isNaN(n) ? fallback : n;
};

function envelope(req, extra = {}) {
  return {
    ok: true,
    requestId: req.requestId,
    path: req.path,
    method: req.method,
    receivedAt: new Date(req.startTime).toISOString(),
    respondedAt: new Date().toISOString(),
    elapsedMs: Date.now() - req.startTime,
    query: req.query,
    body: req.body && Object.keys(req.body).length ? req.body : undefined,
    ...extra,
  };
}

// ------------------------------------------------------------ middleware ---

let counter = 0;
const stats = { total: 0, byPath: {}, byStatus: {}, slowest: 0 };

app.use((req, res, next) => {
  req.startTime = Date.now();
  req.requestId = `req-${++counter}-${Math.random().toString(36).slice(2, 8)}`;
  res.set('X-Request-Id', req.requestId);
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', '*');
  res.set('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');

  res.on('finish', () => {
    const ms = Date.now() - req.startTime;
    stats.total++;
    stats.byPath[req.path] = (stats.byPath[req.path] || 0) + 1;
    stats.byStatus[res.statusCode] = (stats.byStatus[res.statusCode] || 0) + 1;
    stats.slowest = Math.max(stats.slowest, ms);
    console.log(
      `${new Date().toISOString()} ${req.method} ${req.originalUrl} -> ${res.statusCode} (${ms}ms) ${req.requestId}`
    );
  });

  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Optional API key gate (only active when API_KEY env var is set)
app.use((req, res, next) => {
  if (!API_KEY || req.path === '/' || req.path === '/health') return next();
  const supplied = req.get('x-api-key') || req.query.apiKey;
  if (supplied !== API_KEY) {
    return res.status(401).json({ ok: false, error: 'Invalid or missing API key' });
  }
  next();
});

// ------------------------------------------------------------- endpoints ---

/** Index — self-documenting route list. */
app.get('/', (req, res) => {
  res.json({
    name: 'Cognigy Slow/Flaky API Test Harness',
    version: '1.0.0',
    now: new Date().toISOString(),
    hint: 'Every endpoint accepts ?delay=<ms|2s|1m> (or X-Delay header, or "delay" in the JSON body).',
    endpoints: {
      'GET  /health': 'Instant health check, never delayed.',
      'ANY  /slow': 'Responds after ?delay= ms (default 5000). The main latency test.',
      'ANY  /echo': 'Echoes headers/query/body after ?delay= ms (default 0).',
      'ANY  /timeout': 'Never responds — hangs until the client gives up. Use for hard timeout tests.',
      'ANY  /hang-then-close': 'Waits ?delay= ms then destroys the socket without a response.',
      'ANY  /status/:code': 'Returns the given HTTP status after ?delay= ms. e.g. /status/503?delay=3000',
      'ANY  /error': 'Returns ?code= (default 500) with an error body after ?delay= ms.',
      'ANY  /flaky': 'Fails randomly. ?failRate=0.5&code=503&delay=1000',
      'ANY  /random-delay': 'Random latency between ?min= and ?max= ms (default 500-8000).',
      'ANY  /jitter': 'Alias of /random-delay.',
      'ANY  /ramp': 'Nth call waits N * ?step= ms (default 1000). Progressive slowdown. GET /ramp/reset to reset.',
      'ANY  /retry-after': 'Returns 429 with Retry-After header ?seconds= (default 5).',
      'ANY  /large': 'Large JSON payload. ?sizeKb=1024&delay=0',
      'ANY  /stream': 'Chunked/streaming response. ?chunks=10&interval=1000',
      'ANY  /sse': 'Server-Sent Events stream. ?events=10&interval=1000',
      'ANY  /slow-headers': 'Sends headers immediately, body after ?delay= ms (defeats naive timeouts).',
      'ANY  /redirect': 'Redirects to /slow after ?delay= ms. ?times=3 for a redirect chain.',
      'ANY  /malformed': 'Returns Content-Type: application/json with invalid JSON.',
      'ANY  /empty': 'Returns 204 No Content after ?delay= ms.',
      'ANY  /huge-headers': 'Returns an oversized response header set.',
      'POST /order/:id': 'Realistic fake business API — slow order lookup with ?delay=.',
      'GET  /stats': 'Request counters for this process.',
      'POST /reset': 'Reset counters and the /ramp sequence.',
    },
  });
});

app.get('/health', (req, res) => res.json({ ok: true, uptimeSec: process.uptime() }));

/** The workhorse: a plain slow response. */
app.all('/slow', async (req, res) => {
  const delay = getDelay(req, 5000);
  await sleep(delay);
  res.json(envelope(req, { scenario: 'slow', requestedDelayMs: delay }));
});

app.all('/echo', async (req, res) => {
  await sleep(getDelay(req, 0));
  res.json(envelope(req, { scenario: 'echo', headers: req.headers }));
});

/** Never responds. Keeps the socket open forever. */
app.all('/timeout', (req, res) => {
  req.socket.setTimeout(0);
  res.set('X-Scenario', 'timeout');
  // Deliberately no response. Client must time out.
});

/** Waits, then kills the connection with no response (ECONNRESET on the client). */
app.all('/hang-then-close', async (req, res) => {
  const delay = getDelay(req, 5000);
  await sleep(delay);
  req.socket.destroy();
});

app.all('/status/:code', async (req, res) => {
  const code = Math.min(Math.max(parseInt(req.params.code, 10) || 500, 100), 599);
  await sleep(getDelay(req, 0));
  if (code === 204 || code === 304) return res.sendStatus(code);
  res.status(code).json(envelope(req, { ok: code < 400, scenario: 'status', status: code }));
});

app.all('/error', async (req, res) => {
  const code = Math.min(Math.max(num(req.query.code ?? req.body?.code, 500), 400), 599);
  await sleep(getDelay(req, 0));
  res.status(code).json({
    ok: false,
    scenario: 'error',
    requestId: req.requestId,
    error: { code, message: `Simulated failure with status ${code}`, retryable: code >= 500 },
    elapsedMs: Date.now() - req.startTime,
  });
});

app.all('/flaky', async (req, res) => {
  const failRate = Math.min(Math.max(num(req.query.failRate ?? req.body?.failRate, 0.5), 0), 1);
  const code = Math.min(Math.max(num(req.query.code ?? req.body?.code, 503), 400), 599);
  await sleep(getDelay(req, 1000));
  const roll = Math.random();
  if (roll < failRate) {
    return res.status(code).json({
      ok: false,
      scenario: 'flaky',
      requestId: req.requestId,
      failRate,
      roll: Number(roll.toFixed(3)),
      error: `Simulated flaky failure (${code})`,
      elapsedMs: Date.now() - req.startTime,
    });
  }
  res.json(envelope(req, { scenario: 'flaky', failRate, roll: Number(roll.toFixed(3)) }));
});

async function randomDelayHandler(req, res) {
  const min = Math.max(num(req.query.min ?? req.body?.min, 500), 0);
  const max = Math.min(Math.max(num(req.query.max ?? req.body?.max, 8000), min), MAX_DELAY_MS);
  const delay = Math.round(min + Math.random() * (max - min));
  await sleep(delay);
  res.json(envelope(req, { scenario: 'random-delay', min, max, actualDelayMs: delay }));
}
app.all('/random-delay', randomDelayHandler);
app.all('/jitter', randomDelayHandler);

/** Progressive slowdown: call 1 waits step, call 2 waits 2*step, etc. */
let rampCount = 0;
app.all('/ramp', async (req, res) => {
  const step = Math.max(num(req.query.step ?? req.body?.step, 1000), 0);
  const n = ++rampCount;
  const delay = Math.min(n * step, MAX_DELAY_MS);
  await sleep(delay);
  res.json(envelope(req, { scenario: 'ramp', callNumber: n, stepMs: step, actualDelayMs: delay }));
});
app.get('/ramp/reset', (req, res) => {
  rampCount = 0;
  res.json({ ok: true, message: 'ramp counter reset' });
});

app.all('/retry-after', async (req, res) => {
  const seconds = Math.max(num(req.query.seconds ?? req.body?.seconds, 5), 0);
  await sleep(getDelay(req, 0));
  res.set('Retry-After', String(seconds));
  res.status(429).json({
    ok: false,
    scenario: 'retry-after',
    requestId: req.requestId,
    error: 'Rate limit exceeded',
    retryAfterSeconds: seconds,
  });
});

app.all('/large', async (req, res) => {
  const sizeKb = Math.min(Math.max(num(req.query.sizeKb ?? req.body?.sizeKb, 1024), 1), 51200);
  await sleep(getDelay(req, 0));
  const targetBytes = sizeKb * 1024;
  const items = [];
  let bytes = 0;
  let i = 0;
  while (bytes < targetBytes) {
    const item = {
      id: i,
      sku: `SKU-${String(i).padStart(8, '0')}`,
      name: `Test product ${i}`,
      description: 'x'.repeat(200),
      price: Number((Math.random() * 1000).toFixed(2)),
      createdAt: new Date().toISOString(),
    };
    items.push(item);
    bytes += JSON.stringify(item).length;
    i++;
  }
  res.json({
    ok: true,
    scenario: 'large',
    requestId: req.requestId,
    approxSizeKb: Math.round(bytes / 1024),
    itemCount: items.length,
    elapsedMs: Date.now() - req.startTime,
    items,
  });
});

/** Chunked transfer: bytes trickle in over time. */
app.all('/stream', async (req, res) => {
  const chunks = Math.min(Math.max(num(req.query.chunks ?? req.body?.chunks, 10), 1), 1000);
  const interval = Math.min(Math.max(num(req.query.interval ?? req.body?.interval, 1000), 0), 60000);
  res.set('Content-Type', 'application/json');
  res.set('Transfer-Encoding', 'chunked');
  res.write('{"ok":true,"scenario":"stream","chunks":[');
  for (let i = 0; i < chunks; i++) {
    if (res.writableEnded) return;
    await sleep(interval);
    res.write(`${i > 0 ? ',' : ''}{"i":${i},"at":"${new Date().toISOString()}"}`);
  }
  res.end(`],"elapsedMs":${Date.now() - req.startTime}}`);
});

/** Server-Sent Events. */
app.all('/sse', async (req, res) => {
  const events = Math.min(Math.max(num(req.query.events ?? req.body?.events, 10), 1), 1000);
  const interval = Math.min(Math.max(num(req.query.interval ?? req.body?.interval, 1000), 0), 60000);
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.flushHeaders();
  for (let i = 0; i < events; i++) {
    if (res.writableEnded) return;
    await sleep(interval);
    res.write(`event: tick\ndata: ${JSON.stringify({ i, at: new Date().toISOString() })}\n\n`);
  }
  res.write(`event: done\ndata: ${JSON.stringify({ total: events })}\n\n`);
  res.end();
});

/** Headers now, body much later — defeats header-only timeout logic. */
app.all('/slow-headers', async (req, res) => {
  const delay = getDelay(req, 10000);
  res.status(200);
  res.set('Content-Type', 'application/json');
  res.flushHeaders();
  await sleep(delay);
  res.end(JSON.stringify(envelope(req, { scenario: 'slow-headers', bodyDelayMs: delay })));
});

app.all('/redirect', async (req, res) => {
  const times = Math.max(num(req.query.times, 1), 0);
  await sleep(getDelay(req, 0));
  if (times > 1) {
    return res.redirect(302, `/redirect?times=${times - 1}&delay=${getDelay(req, 0)}`);
  }
  res.redirect(302, `/slow?delay=${req.query.target || 3000}`);
});

app.all('/malformed', async (req, res) => {
  await sleep(getDelay(req, 0));
  res.set('Content-Type', 'application/json');
  res.send('{"ok": true, "scenario": "malformed", "oops": '); // truncated on purpose
});

app.all('/empty', async (req, res) => {
  await sleep(getDelay(req, 0));
  res.status(204).end();
});

/**
 * Oversized response headers. Defaults (~4KB) are large but legal.
 * Push ?count=40&size=1000 (~40KB) to actually break clients with a 16KB
 * header limit (Node/undici throw HPE_HEADER_OVERFLOW) — useful for testing
 * how Cognigy surfaces low-level HTTP parse errors.
 */
app.all('/huge-headers', async (req, res) => {
  const count = Math.min(Math.max(num(req.query.count ?? req.body?.count, 20), 1), 200);
  const size = Math.min(Math.max(num(req.query.size ?? req.body?.size, 200), 1), 4000);
  await sleep(getDelay(req, 0));
  for (let i = 0; i < count; i++) res.set(`X-Test-Header-${i}`, 'y'.repeat(size));
  res.json(envelope(req, { scenario: 'huge-headers', headerCount: count, headerValueSize: size }));
});

/** Realistic-looking business endpoint for AI Agent tool testing. */
app.all('/order/:id', async (req, res) => {
  const delay = getDelay(req, 8000);
  await sleep(delay);
  const id = req.params.id;
  if (id === '404') {
    return res.status(404).json({ ok: false, error: `Order ${id} not found`, requestId: req.requestId });
  }
  res.json({
    ok: true,
    scenario: 'order-lookup',
    requestId: req.requestId,
    lookupDurationMs: delay,
    order: {
      orderId: id,
      status: ['processing', 'shipped', 'delivered', 'delayed'][id.length % 4],
      customer: { name: 'Test Customer', email: 'test.customer@example.com' },
      items: [
        { sku: 'SKU-00000001', name: 'Widget', qty: 2, price: 24.99 },
        { sku: 'SKU-00000002', name: 'Gadget', qty: 1, price: 149.0 },
      ],
      total: 198.98,
      currency: 'EUR',
      estimatedDelivery: new Date(Date.now() + 86400000 * 3).toISOString(),
      trackingNumber: `TRK${id}00X`,
    },
  });
});

app.get('/stats', (req, res) => res.json({ ok: true, ...stats, uptimeSec: process.uptime() }));

app.post('/reset', (req, res) => {
  rampCount = 0;
  stats.total = 0;
  stats.byPath = {};
  stats.byStatus = {};
  stats.slowest = 0;
  res.json({ ok: true, message: 'counters and ramp reset' });
});

app.use((req, res) => res.status(404).json({ ok: false, error: `No such route: ${req.method} ${req.path}` }));

// ---------------------------------------------------------------- server ---

const server = app.listen(PORT, () => {
  console.log(`Cognigy slow-API test harness listening on http://localhost:${PORT}`);
  console.log(`Try: curl "http://localhost:${PORT}/slow?delay=3000"`);
  if (API_KEY) console.log('API key auth ENABLED (send X-API-Key header)');
});

// Never let Node kill long-running requests on its own.
server.setTimeout(0);
server.headersTimeout = 0;
server.requestTimeout = 0;
server.keepAliveTimeout = 620000;

process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
