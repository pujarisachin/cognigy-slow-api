/**
 * Smoke test for the Cognigy slow-API harness.
 * Starts the server in-process and exercises every scenario endpoint.
 *   node test.js
 */
process.env.PORT = process.env.PORT || 3999;
const http = require('http');
const BASE = `http://localhost:${process.env.PORT}`;

require('./server.js');

function req(path, { timeout = 30000, method = 'GET' } = {}) {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const r = http.request(BASE + path, { method, timeout }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () =>
        resolve({ status: res.statusCode, ms: Date.now() - t0, headers: res.headers, body: d })
      );
    });
    r.on('timeout', () => { r.destroy(); resolve({ status: 'TIMEOUT', ms: Date.now() - t0, body: '' }); });
    r.on('error', (e) => resolve({ status: `ERR:${e.code || e.message}`, ms: Date.now() - t0, body: '' }));
    r.end();
  });
}

const results = [];
function check(name, cond, detail) {
  results.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
}

(async () => {
  await new Promise((r) => setTimeout(r, 800));
  console.log('\n=== running scenario tests ===\n');

  let r = await req('/health');
  check('health instant', r.status === 200 && r.ms < 500, `${r.status} ${r.ms}ms`);

  r = await req('/slow?delay=2000');
  check('slow honours 2000ms', r.status === 200 && r.ms >= 1950 && r.ms < 3000, `${r.status} ${r.ms}ms`);

  r = await req('/slow?delay=1s');
  check('slow accepts "1s" suffix', r.status === 200 && r.ms >= 950 && r.ms < 2000, `${r.status} ${r.ms}ms`);

  r = await req('/echo?delay=100&foo=bar');
  check('echo returns query', r.status === 200 && r.body.includes('"foo":"bar"'), `${r.status} ${r.ms}ms`);

  r = await req('/timeout', { timeout: 2000 });
  check('timeout never responds', r.status === 'TIMEOUT', `${r.status} ${r.ms}ms`);

  r = await req('/hang-then-close?delay=800');
  check('hang-then-close resets socket', String(r.status).startsWith('ERR'), `${r.status} ${r.ms}ms`);

  r = await req('/status/503?delay=300');
  check('status/503', r.status === 503 && r.ms >= 250, `${r.status} ${r.ms}ms`);

  r = await req('/error?code=502&delay=200');
  check('error code 502', r.status === 502 && r.body.includes('retryable'), `${r.status} ${r.ms}ms`);

  r = await req('/flaky?failRate=1&code=503&delay=100');
  check('flaky failRate=1 always fails', r.status === 503, `${r.status} ${r.ms}ms`);

  r = await req('/flaky?failRate=0&delay=100');
  check('flaky failRate=0 always succeeds', r.status === 200, `${r.status} ${r.ms}ms`);

  r = await req('/random-delay?min=500&max=1500');
  check('random-delay in range', r.status === 200 && r.ms >= 450 && r.ms < 2500, `${r.status} ${r.ms}ms`);

  await req('/ramp/reset');
  const r1 = await req('/ramp?step=400');
  const r2 = await req('/ramp?step=400');
  check('ramp increases latency', r2.ms > r1.ms + 200, `call1=${r1.ms}ms call2=${r2.ms}ms`);

  r = await req('/retry-after?seconds=7');
  check('retry-after header', r.status === 429 && r.headers['retry-after'] === '7', `${r.status} Retry-After=${r.headers && r.headers['retry-after']}`);

  r = await req('/large?sizeKb=256');
  check('large payload ~256KB', r.status === 200 && r.body.length > 200000, `${r.status} ${Math.round(r.body.length / 1024)}KB`);

  r = await req('/stream?chunks=3&interval=300');
  check('stream chunked', r.status === 200 && r.ms >= 850 && r.body.includes('"i":2'), `${r.status} ${r.ms}ms`);

  r = await req('/sse?events=3&interval=200');
  check('sse events', r.status === 200 && (r.body.match(/event: tick/g) || []).length === 3, `${r.status} ${r.ms}ms`);

  r = await req('/slow-headers?delay=1000');
  check('slow-headers delays body', r.status === 200 && r.ms >= 950, `${r.status} ${r.ms}ms`);

  r = await req('/malformed');
  let bad = false;
  try { JSON.parse(r.body); } catch (e) { bad = true; }
  check('malformed JSON body', r.status === 200 && bad, `${r.status} parse-failed=${bad}`);

  r = await req('/empty?delay=100');
  check('empty 204', r.status === 204, `${r.status} ${r.ms}ms`);

  r = await req('/huge-headers');
  check('huge headers (default, legal)', r.status === 200 && Object.keys(r.headers || {}).length > 20, `${r.status} ${Object.keys(r.headers || {}).length} headers`);

  r = await req('/huge-headers?count=40&size=1000');
  check('huge headers (overflow breaks client)', String(r.status).startsWith('ERR'), `${r.status}`);

  r = await req('/order/12345?delay=500', { method: 'POST' });
  check('order lookup', r.status === 200 && r.body.includes('trackingNumber'), `${r.status} ${r.ms}ms`);

  r = await req('/order/404?delay=100', { method: 'POST' });
  check('order 404', r.status === 404, `${r.status} ${r.ms}ms`);

  r = await req('/stats');
  check('stats', r.status === 200 && r.body.includes('"total"'), `${r.status}`);

  r = await req('/nope');
  check('unknown route 404', r.status === 404, `${r.status}`);

  const failed = results.filter((x) => !x.pass);
  console.log(`\n=== ${results.length - failed.length}/${results.length} passed ===`);
  process.exit(failed.length ? 1 : 0);
})();
