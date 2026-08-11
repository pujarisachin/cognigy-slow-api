# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A deliberately slow, unreliable HTTP API used to test how Cognigy.AI (and its HTTP Request nodes / AI Agent tools) handle latency, timeouts, retries, HTTP errors and oversized payloads. It is a single-file Express server (`server.js`) plus a smoke test (`test.js`). There is no build step, database, or framework beyond Express.

## Commands

```bash
npm install
npm start                       # http://localhost:3000
PORT=8080 npm start              # custom port
API_KEY=secret123 npm start      # enables X-API-Key auth gate
npm test                         # runs test.js: starts server in-process, 25-check smoke test
```

There is no linter configured. `npm test` runs `test.js` directly with `node` (no test framework) — it starts the server in-process on port 3999 (or `$PORT`) and exits non-zero if any check fails. To debug a single scenario, prefer starting the server (`npm start`) and hitting it with `curl` directly rather than editing `test.js`, e.g.:

```bash
curl -s "http://localhost:3000/slow?delay=2000" -w "\ntotal=%{time_total}s\n"
```

## Architecture

Everything lives in `server.js`: middleware setup, ~20 route handlers, and server startup, in that order. Key structural points:

- **Delay resolution (`getDelay`)**: every endpoint accepts a delay via query string, header, or JSON body (query wins), with unit suffixes (`ms`/`s`/`m`) and a hard cap of `MAX_DELAY_MS` (10 minutes). New endpoints that should be delay-configurable should call `getDelay(req, defaultMs)` rather than reading `req.query.delay` directly.
- **Response envelope (`envelope(req, extra)`)**: most JSON success responses are built via this helper (adds `requestId`, timing, echoed query/body). Error/streaming endpoints build their own response shape instead.
- **Request id + stats middleware**: the first `app.use` assigns `req.requestId`, sets CORS/`X-Request-Id` headers, and on `finish` updates the module-level `stats` object (used by `GET /stats`) and logs one line per request. `POST /reset` clears `stats` and the `/ramp` counter.
- **Optional API key gate**: the second `app.use` only enforces `X-API-Key`/`?apiKey=` when the `API_KEY` env var is set, and always allows `/` and `/health` through.
- **Server-level timeouts are deliberately disabled** (`server.setTimeout(0)`, `headersTimeout = 0`, `requestTimeout = 0`) so the process never kills a slow request on its own — this is the whole point of the harness. Don't "fix" long-hanging requests by re-enabling these; that's `/timeout` and `/hang-then-close` working as intended.
- **Stateful endpoints**: `/ramp` uses a module-level `rampCount` that increases delay on each call (progressive degradation simulation); reset via `GET /ramp/reset` or `POST /reset`.
- **Route index**: `GET /` returns a hand-maintained JSON list of all endpoints (`endpoints: {...}`) — keep it in sync with the README table and with `server.js` when adding/removing routes.

When adding a new scenario endpoint, follow the existing pattern: read params via `req.query.x ?? req.body?.x` with `num()`/`getDelay()` clamping, respond via `envelope()` when it's a simple success case, log nothing extra (the middleware already logs), and add a row to both the `GET /` index and the README endpoint table.

## Deployment (Docker + nginx)

The repo includes `Dockerfile`, `docker-compose.yml`, and `deploy/nginx.conf` for running this on a Linux server, publicly reachable over HTTPS for Cognigy Cloud.

```bash
docker compose up -d --build     # builds the image, runs on host port 8085 -> container 3000
docker compose logs -f           # tail request logs
docker compose down
```

- `docker-compose.yml` maps host `8085` to the container's `3000`. Change the left side of the `ports` mapping if you need a different host port — don't change the container-side `3000`/`PORT` without also updating `deploy/nginx.conf`'s `proxy_pass`.
- `deploy/nginx.conf` is a template (edit `YOUR_DOMAIN`, then symlink into `/etc/nginx/sites-enabled/`). Its proxy timeouts are intentionally raised to ~630s and buffering is disabled — the default 60s nginx timeout and default buffering would truncate `/timeout`, `/slow?delay=<large>`, `/stream`, and `/sse`, defeating the point of the harness. If you add new long-hanging or streaming endpoints, keep this in mind.
- TLS: `sudo certbot --nginx -d YOUR_DOMAIN` after the HTTP vhost is working, then Cognigy nodes can point at `https://YOUR_DOMAIN/...`.
- To require API key auth in production, uncomment `API_KEY` in `docker-compose.yml`.
