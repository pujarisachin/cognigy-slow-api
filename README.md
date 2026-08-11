# Cognigy Slow / Flaky API Test Harness

A deliberately slow, unreliable HTTP API for testing how Cognigy.AI handles latency, timeouts, retries, HTTP errors and oversized payloads.

## Run it

```bash
npm install
npm start          # http://localhost:3000
PORT=8080 npm start
API_KEY=secret123 npm start    # optional: requires X-API-Key header
npm test           # 25-check smoke test of every scenario
```

`GET /` returns a self-documenting list of all routes.

## Setting the delay

Every endpoint accepts a delay from any of three places (query wins):

| Source | Example |
|---|---|
| Query string | `?delay=5000`, `?delay=8s`, `?delay=2m` |
| Header | `X-Delay: 5000` |
| JSON body | `{"delay": 5000}` |

Hard cap is 10 minutes. Node's own server timeouts are disabled, so the process will happily hold a request open.

## Endpoints

| Endpoint | What it does | Key params |
|---|---|---|
| `GET /health` | Instant 200, never delayed | — |
| `ANY /slow` | The main one — responds after the delay | `delay` (default 5000) |
| `ANY /echo` | Echoes headers, query and body back | `delay` (default 0) |
| `ANY /timeout` | **Never responds.** Socket stays open forever | — |
| `ANY /hang-then-close` | Waits, then destroys the socket (`ECONNRESET`) | `delay` (default 5000) |
| `ANY /status/:code` | Returns any status code after a delay | `/status/503?delay=3000` |
| `ANY /error` | Error body with `retryable` flag | `code` (default 500), `delay` |
| `ANY /flaky` | Fails a percentage of the time | `failRate` 0–1 (default 0.5), `code` (503), `delay` (1000) |
| `ANY /random-delay` (alias `/jitter`) | Random latency in a range | `min` (500), `max` (8000) |
| `ANY /ramp` | Call *n* waits *n × step* ms — progressive degradation | `step` (1000); reset via `GET /ramp/reset` |
| `ANY /retry-after` | 429 with a `Retry-After` header | `seconds` (default 5) |
| `ANY /large` | Big JSON payload | `sizeKb` (default 1024, max 51200), `delay` |
| `ANY /stream` | Chunked transfer, bytes trickle in | `chunks` (10), `interval` (1000) |
| `ANY /sse` | Server-Sent Events stream | `events` (10), `interval` (1000) |
| `ANY /slow-headers` | Headers immediately, body much later | `delay` (default 10000) |
| `ANY /redirect` | Redirect chain ending at `/slow` | `times` (1), `target` ms |
| `ANY /malformed` | `Content-Type: application/json` with truncated, invalid JSON | `delay` |
| `ANY /empty` | 204 No Content after a delay | `delay` |
| `ANY /huge-headers` | Oversized response headers | `count` (20), `size` (200) — use `count=40&size=1000` to trigger `HPE_HEADER_OVERFLOW` |
| `ANY /order/:id` | Realistic slow business API for AI Agent tool testing. `id=404` returns not-found | `delay` (default 8000) |
| `GET /stats` | Request counters, slowest request, status breakdown | — |
| `POST /reset` | Reset counters and the `/ramp` sequence | — |

Every response carries an `X-Request-Id` header and CORS is wide open, so you can call it from a browser or the Cognigy interaction panel.

## Making it reachable from Cognigy

Cognigy (cloud) can't reach `localhost`. Expose it with a tunnel:

**ngrok**

```bash
npm install -g ngrok      # or: brew install ngrok
ngrok config add-authtoken <YOUR_TOKEN>     # free account at ngrok.com
ngrok http 3000
```

Copy the `https://xxxx-xx-xx.ngrok-free.app` forwarding URL. Free ngrok injects an interstitial warning page on browser requests — add the header `ngrok-skip-browser-warning: true` in your Cognigy HTTP Request node to bypass it.

**cloudflared** (no account needed)

```bash
brew install cloudflared          # or download from Cloudflare
cloudflared tunnel --url http://localhost:3000
```

Copy the `https://<random>.trycloudflare.com` URL it prints.

Verify from outside before wiring it up:

```bash
curl -s "https://<your-tunnel>/slow?delay=2000" -w "\ntotal=%{time_total}s\n"
```

## Cognigy test scenarios

Set up an **HTTP Request** node (Flow) or an **HTTP tool** (AI Agent) pointing at `https://<tunnel>/…`.

| What you're testing | Call | Expect |
|---|---|---|
| Baseline sanity | `GET /slow?delay=1000` | 200 in ~1s |
| Node timeout threshold | `GET /slow?delay=20000` then `30000`, `60000` | Find where Cognigy's HTTP node gives up |
| Hard hang | `GET /timeout` | Node must fail on its own timeout, not hang the flow |
| Connection reset mid-request | `GET /hang-then-close?delay=5000` | Confirm the error branch handles socket errors, not just HTTP 5xx |
| Retry / error branch | `GET /status/503?delay=2000` | Error branch taken; check `input.httpError` |
| Rate limiting | `GET /retry-after?seconds=10` | 429 handling; does anything honour `Retry-After`? |
| Intermittent failure | `GET /flaky?failRate=0.5&delay=3000` | Run 10× — verify retry logic and that partial failures don't corrupt context |
| Progressive degradation | `GET /ramp?step=2000` repeatedly | Simulates a backend degrading under load |
| Payload size limits | `GET /large?sizeKb=5120` | Find where Cognigy truncates or rejects the response into `input` |
| Streaming backend | `GET /stream?chunks=20&interval=1000` | 20s response that never idles — tests idle vs total timeout |
| Idle-timeout vs total-timeout | `GET /slow-headers?delay=30000` | Headers arrive instantly, body 30s later |
| Bad JSON handling | `GET /malformed` | Does the node throw or store raw text? |
| Empty response | `GET /empty?delay=2000` | 204 with no body — check the flow doesn't crash on empty `input` |
| Redirect chain | `GET /redirect?times=3&delay=1000` | Redirect following + accumulated latency |
| AI Agent tool latency | `POST /order/12345?delay=15000` | Does the agent produce a filler/holding message? Does the LLM turn time out? |
| Voice: dead air | `POST /order/12345?delay=12000` on a voice agent | Verify a "please hold" prompt or Wait node covers the silence |

**Tips**

- Store the base URL once as a Cognigy **project setting / context variable** so you can re-point the tunnel without editing every node.
- Watch `GET /stats` and the server console while testing — you'll see exactly which requests Cognigy actually sent, including retries you didn't know about.
- For voice agents, anything over ~3s of silence needs a filler prompt. `/random-delay?min=500&max=12000` is a good way to test that the filler logic triggers only when it should.
- To test auth failure handling, start with `API_KEY=secret123 npm start` and then deliberately send a wrong key.

## Files

- `server.js` — the API (single file, Express)
- `test.js` — 25-check smoke test, `npm test`
- `package.json`
