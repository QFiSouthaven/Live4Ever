/**
 * sse.mjs — the dashboard's push channel (Server-Sent Events), zero dependencies.
 *
 * A hub over live HTTP responses: serve.mjs hands a gated `GET /api/events`
 * response to addClient(), every mutating endpoint calls broadcast(what), and
 * each live client gets `event: changed` + a what-tag so the page can refresh
 * the moment something happened instead of waiting for its next poll. The poll
 * stays the fallback — a client that never connects, or dies mid-stream, costs
 * nothing but latency, so nothing here is allowed to be load-bearing.
 *
 * Wire format (the SSE subset the shell client parses):
 *   event: hello\ndata: {"at":"…"}\n\n          — sent once on connect
 *   event: changed\ndata: {"what":"start",…}\n\n — one per broadcast
 *   : ping\n\n                                   — comment frame every 25 s
 *
 * No Last-Event-ID resume: a reconnecting client just refreshes state, so there
 * is nothing to replay. Backpressure is ignored (frames are a few dozen bytes;
 * a client that can't keep up gets dropped by its own write error).
 */

const DEFAULT_PING_MS = 25000;
// One browser tab is one stream; the cap is only there so a script that opens
// sockets in a loop can't pin the dashboard's socket table (the token gate
// already keeps strangers out — this bounds the authenticated case).
const MAX_CLIENTS = 32;

/** @type {Set<import("node:http").ServerResponse>} live responses, in connect order */
const clients = new Set();
let pingTimer = null;

// Test seam (same style as the other L4E_* knobs): a short ping lets
// test/sse.test.mjs prove the keepalive fires without a 25 s wait.
function pingMs() {
  const n = Number(process.env.L4E_SSE_PING_MS);
  return Number.isInteger(n) && n >= 50 && n <= 600000 ? n : DEFAULT_PING_MS;
}

function frame(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function stopPing() {
  if (!pingTimer) return;
  clearInterval(pingTimer);
  pingTimer = null;
}

function startPing() {
  if (pingTimer) return;
  pingTimer = setInterval(() => {
    // The comment frame is the stream's heartbeat: it keeps proxies and browser
    // idle timers off a quiet connection, and it gives a silently-dead socket a
    // write to fail on (send() prunes whatever throws or reports itself ended).
    for (const res of Array.from(clients)) send(res, ": ping\n\n");
  }, pingMs());
  if (pingTimer.unref) pingTimer.unref(); // a live stream must never hold the process open
}

/** Write one frame; a failed write means the client is gone — drop it. */
function send(res, text) {
  if (res.writableEnded || res.destroyed) { removeClient(res); return false; }
  try {
    res.write(text);
    return true;
  } catch {
    removeClient(res);
    return false;
  }
}

export function removeClient(res) {
  clients.delete(res);
  if (clients.size === 0) stopPing();
}

/** How many dashboards are listening (diagnostics/tests). */
export function sseCount() { return clients.size; }

/**
 * Claim a response as an SSE stream: headers, registration, disconnect hooks,
 * hello frame. Returns false (without touching the response) when the client
 * table is full — the caller answers 503 and the browser retries with backoff.
 */
export function addClient(res) {
  if (clients.size >= MAX_CLIENTS) return false;
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store",
    "Connection": "keep-alive",
    // nginx-style proxies buffer a response until it fills a buffer, which
    // would hold every frame hostage — tell them not to (harmless elsewhere)
    "X-Accel-Buffering": "no",
  });
  // A stream is long-lived on purpose: clear the socket's idle timer (serve.mjs
  // sets a 30 s requestTimeout against slow-loris bodies; the per-socket reset
  // here is what keeps it from ever cutting a live stream).
  try { if (res.socket) res.socket.setTimeout(0); } catch { /* socket already gone */ }
  clients.add(res);
  startPing();
  const drop = () => removeClient(res);
  res.on("close", drop);
  res.on("error", drop);
  send(res, frame("hello", { at: new Date().toISOString(), clients: clients.size }));
  return true;
}

/**
 * Tell every live client "something changed". `what` is the tag the page could
 * act on (the shell refreshes on all of them); `payload` is advisory context
 * (an idea/tool id) — the client never has to parse it. Returns how many
 * clients got the frame.
 */
export function broadcast(what, payload) {
  if (clients.size === 0) return 0;
  const data = { what: String(what), at: new Date().toISOString() };
  if (payload !== undefined) data.payload = payload;
  const text = frame("changed", data);
  let n = 0;
  for (const res of Array.from(clients)) if (send(res, text)) n++;
  return n;
}

/** Drop every client (used by tests; serve.mjs just exits). */
export function closeAll() {
  for (const res of Array.from(clients)) {
    try { res.end(); } catch { /* already dead */ }
    removeClient(res);
  }
}
