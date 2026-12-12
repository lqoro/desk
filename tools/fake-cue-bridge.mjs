// A stand-in for Cue's desk bridge (cue-desk-handoff-v1.md). Test double only: it follows the same security rules,
// so a desk that passes against it respects them. It keeps no card on disk and logs no card contents.
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";

const keys = ["cue", "v", "business", "contact", "phone", "trade", "city", "status", "opener", "priorText", "priorCalls", "lastContact",
  "nextFollowUp", "stops", "limits", "preview", "notes", "history", "copiedAt"];

export function startFakeCue({ port = 47615, origins = ["https://desk.lqoro.com", "https://ladder-desk.pages.dev"], host = "127.0.0.1" } = {}) {
  const hostOk = (value) => [`127.0.0.1:${server.address().port}`, `localhost:${server.address().port}`].includes(value);
  const cue = { state: "idle", cardId: null, card: null, suggestion: null, mode: "ok", received: [], rejected: [], cleared: [] };

  function judge(body) {
    if (body.length > 12000) return "invalid";
    let card;
    try { card = JSON.parse(body); } catch { return "invalid"; }
    if (JSON.stringify(Object.keys(card ?? {}).sort()) !== JSON.stringify([...keys].sort()) || card.cue !== "call-card" || card.v !== 2) return "invalid";
    if (card.stops.length) return "stop";
    const digits = String(card.phone).replace(/\D/g, "").length;
    if (typeof card.phone !== "string" || digits < 10 || digits > 15) return "invalid";
    const age = Date.now() - Date.parse(card.copiedAt);
    if (!Number.isFinite(age) || age > 12 * 3600e3 || age < -600e3) return "stale";
    return "";
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith("/_test/")) return control(req, res, url);
    const origin = req.headers.origin;
    const send = (status, body, extra = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra });
      res.end(JSON.stringify(body));
    };
    if (!hostOk(req.headers.host ?? "") || !origins.includes(origin ?? "")) {
      cue.rejected.push({ why: !hostOk(req.headers.host ?? "") ? "host" : "origin", origin });
      return send(403, { ok: false, code: "origin" });
    }
    const cors = {
      "Access-Control-Allow-Origin": origin, "Vary": "Origin", "Access-Control-Allow-Private-Network": "true",
      "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Allow-Headers": "content-type, x-cue-desk", "Access-Control-Max-Age": "60",
    };
    if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
    if (req.headers["x-cue-desk"] !== "1") { cue.rejected.push({ why: "header" }); return send(403, { ok: false, code: "origin" }, cors); }
    if (cue.mode === "hang") return;
    if (url.pathname === "/v1/hello" && req.method === "GET") {
      return send(200, { app: "cue", api: 1, version: "0.0.0-fake", state: cue.state }, cors);
    }
    if (url.pathname === "/v1/call" && req.method === "GET") {
      const known = url.searchParams.get("cardId") === cue.cardId && cue.cardId;
      return send(200, known ? { state: cue.state === "idle" ? "ready" : cue.state === "card" ? "ready" : cue.state, suggestion: cue.state === "ended" ? cue.suggestion : null } : { state: "unknown", suggestion: null }, cors);
    }
    let body = "";
    req.on("data", (chunk) => { body += chunk; if (body.length > 13000) req.destroy(); });
    req.on("end", () => {
      if (url.pathname === "/v1/card" && req.method === "POST") {
        if (!/^application\/json/.test(req.headers["content-type"] ?? "")) return send(400, { ok: false, code: "invalid" }, cors);
        if (cue.state === "call") return send(409, { ok: false, code: "busy" }, cors);
        const code = cue.mode !== "ok" ? cue.mode : judge(body);
        if (code) { cue.card = null; cue.cardId = null; cue.state = "idle"; cue.rejected.push({ why: code }); return send(422, { ok: false, code }, cors); }
        const card = JSON.parse(body);
        cue.received.push({ business: card.business, copiedAt: card.copiedAt });
        if (card.business === "Cue Connection Test") return send(200, { ok: true, cardId: "test", test: true }, cors);
        cue.card = card; cue.cardId = randomBytes(16).toString("hex"); cue.state = "card"; cue.suggestion = null;
        return send(200, { ok: true, cardId: cue.cardId }, cors);
      }
      if (url.pathname === "/v1/clear" && req.method === "POST") {
        let data = {};
        try { data = JSON.parse(body); } catch { /* ignore */ }
        if (data.cardId === cue.cardId && cue.state !== "call") { cue.cleared.push(data.cardId); cue.card = null; cue.cardId = null; cue.state = "idle"; }
        return send(200, { ok: true }, cors);
      }
      return send(404, { ok: false, code: "invalid" }, cors);
    });
  });

  function control(req, res, url) {
    // Test controls, reachable without an Origin header only on this fake.
    const done = (body = {}) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: true, ...body })); };
    if (url.pathname === "/_test/state") return done({ ...cue, card: undefined });
    if (url.pathname === "/_test/mode") { cue.mode = url.searchParams.get("v") ?? "ok"; return done(); }
    if (url.pathname === "/_test/call") { cue.state = "call"; return done(); }
    if (url.pathname === "/_test/end") {
      cue.state = "ended";
      const outcome = url.searchParams.get("outcome");
      cue.suggestion = outcome ? { outcome, followUpDays: url.searchParams.has("days") ? Number(url.searchParams.get("days")) : null } : null;
      return done();
    }
    if (url.pathname === "/_test/reset") { Object.assign(cue, { state: "idle", cardId: null, card: null, suggestion: null, mode: "ok", received: [], rejected: [], cleared: [] }); return done(); }
    res.writeHead(404); res.end();
  }

  return new Promise((resolve) => server.listen(port, host, () => resolve({ cue, port: server.address().port, close: () => new Promise((done) => server.close(done)) })));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const origins = (process.env.CUE_ORIGINS ?? "https://desk.lqoro.com,https://ladder-desk.pages.dev,http://localhost:8741").split(",");
  const { port } = await startFakeCue({ origins, port: Number(process.env.CUE_PORT ?? 47615) });
  console.log(`fake Cue bridge on http://127.0.0.1:${port} (origins: ${origins.join(", ")})`);
}
