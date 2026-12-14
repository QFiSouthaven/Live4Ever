/**
 * lib/net.mjs — http helper + the loopback-pinned tool REST call.
 * Split out of lib.mjs (security-first refactor, Phase 1). Zero dependencies.
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { HUB } from "./paths.mjs";
import { findTool, portOpen, ensureUp } from "./tools.mjs";

/** Minimal JSON-over-http helper. Never throws: transport failures come back as { status: 0, error }. */
export function httpRequest(method, url, body, timeoutMs = 30000) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(url); } catch (e) { return resolve({ status: 0, error: `bad url: ${e.message}`, json: null, text: "" }); }
    const payload = body == null ? null : (typeof body === "string" ? body : JSON.stringify(body));
    // http.request throws synchronously on a non-token method (e.g. a path
    // typed where METHOD was expected) — keep the never-throws contract.
    if (!/^[A-Za-z]+$/.test(String(method))) return resolve({ status: 0, error: `bad method: ${method}`, json: null, text: "" });
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port || 80,
        path: u.pathname + u.search,
        method: method.toUpperCase(),
        timeout: timeoutMs,
        headers: payload != null
          ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }
          : {},
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        // cap buffered response (serve.mjs caps inbound bodies at 64 KB; the
        // outbound client had no equivalent — one huge tool response OOMs belt)
        res.on("data", (c) => {
          if (data.length > 64 * 1024 * 1024) {
            res.destroy();
            resolve({ status: 0, error: "response exceeded 64 MB cap", json: null, text: "" });
            return;
          }
          data += c;
        });
        // server died mid-body: keep the never-throws contract instead of an
        // uncaught ECONNRESET on the response stream (would kill the MCP server)
        res.on("error", (e) => resolve({ status: 0, error: e.code || e.message, json: null, text: "" }));
        res.on("end", () => {
          let json = null;
          try { json = JSON.parse(data); } catch { /* not JSON — raw text kept */ }
          resolve({ status: res.statusCode, statusText: res.statusMessage, json, text: data });
        });
      }
    );
    req.on("error", (e) => resolve({ status: 0, error: e.code || e.message, json: null, text: "" }));
    req.on("timeout", () => { req.destroy(); resolve({ status: 0, error: "timeout", json: null, text: "" }); });
    if (payload != null) req.write(payload);
    req.end();
  });
}

/**
 * REST call against a belt tool's local server: http://127.0.0.1:<run.port><path>.
 * body: JSON string, "@file.json", or null. Guard: only ever talks to 127.0.0.1.
 * Returns { ok, method, url, status, statusText, body } on response, or { ok: false, message }.
 */
export async function restCall(id, method = "GET", urlPath = "/", body = null, { autoStart = false, timeoutMs = 30000, allowAnyFile = false } = {}) {
  const t = findTool(id);
  if (!t) return { ok: false, message: `no tool with id "${id}"` };
  const port = t.run?.port;
  if (!port) return { ok: false, message: `tool "${id}" has no run.port — it exposes no local REST API` };
  let p = String(urlPath || "/");
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p) || p.startsWith("//"))
    return { ok: false, message: `path must be a path like /api/health, not a full URL — belt only calls http://127.0.0.1:${port}` };
  if (!p.startsWith("/")) p = "/" + p;
  if (!(await portOpen(port))) {
    if (!autoStart)
      return { ok: false, message: `port :${port} closed — is "${id}" running? try: belt start ${id} (or pass autoStart/--start)` };
    const up = await ensureUp(id, { timeoutMs: 90000 });
    if (!up.ok || !(await portOpen(port)))
      return { ok: false, message: up.message || `auto-started ${id} but port :${port} never opened` };
  }
  let payload = null;
  if (body != null && body !== "") {
    if (typeof body === "string" && body.startsWith("@")) {
      const file = body.slice(1);
      // Phase 3: @file is confined to the hub unless explicitly waived — a
      // harness-driven call must not slurp arbitrary local files into tool POSTs
      const abs = path.resolve(file);
      if (!allowAnyFile && abs !== HUB && !abs.startsWith(HUB + path.sep))
        return { ok: false, message: `body file "${file}" is outside the hub (${HUB}) — override with --allow-any-file (CLI; MCP rejects @file bodies outright)` };
      try { payload = fs.readFileSync(abs, "utf8"); }
      catch (e) { return { ok: false, message: `cannot read body file "${file}": ${e.message}` }; }
    } else payload = typeof body === "string" ? body : JSON.stringify(body); // objects must be serialized, not String()'d
    payload = payload.replace(/^﻿/, ""); // strip UTF-8 BOM (common on Windows-written JSON files)
    try { JSON.parse(payload); }
    catch { return { ok: false, message: "request body is not valid JSON" }; }
  }
  const methodUp = String(method || "GET").toUpperCase();
  const url = `http://127.0.0.1:${port}${p}`;
  const r = await httpRequest(methodUp, url, payload, timeoutMs);
  if (r.status === 0) return { ok: false, message: `request to ${url} failed: ${r.error}` };
  return {
    ok: r.status < 300, // 3xx from a local tool is a redirect we don't follow — not a success
    method: methodUp,
    url,
    status: r.status,
    statusText: r.statusText || "",
    body: r.json !== null ? r.json : r.text,
  };
}
