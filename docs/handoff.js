// Desk side of cue-desk-handoff-v1.md: talks to Cue on this PC over 127.0.0.1. No lead data goes anywhere else.
export const bridge = "http://127.0.0.1:47615";
export const wakeUrl = "cue://wake";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function testCard(now = new Date()) {
  return {
    cue: "call-card", v: 2, business: "Cue Connection Test", contact: "", phone: "5550100199", trade: "", city: "",
    status: "new", opener: "first", priorText: { sent: false, on: "" }, priorCalls: { count: 0, last: "", answered: false },
    lastContact: "", nextFollowUp: "", stops: [], limits: [], preview: false, notes: [], history: [],
    copiedAt: now.toISOString(),
  };
}

/** Plain-word problems, each with the fix button the screen should offer. */
export const problems = {
  unreachable: { text: "Cue isn’t answering. If Cue was closed, it may still be starting: wait a few seconds and try again, or press Open Cue. If Cue is open, press “Turn on desk link” in Cue if you see that button. Still stuck? Import the new Ladder Leads desk profile in Cue (step 1 of the quick start).", fix: ["open", "copy"] },
  verify: { text: "The desk could not double-check this business against the sheet. Try again, or skip it.", fix: ["retry", "skip"] },
  signedout: { text: "Your sign-in ended. Sign in again, then press Call.", fix: ["signin"] },
  blocked: { text: "Cue refused this page. In Cue, press “Turn on desk link” if you see it, or use the copy button.", fix: ["copy"] },
  stale: { text: "This PC’s clock looks wrong, so Cue thinks the card is old. Fix the clock, or use the copy button.", fix: ["copy"] },
  busy: { text: "Cue is still on the last call. End it in Cue, then press Call again.", fix: ["retry"] },
  invalid: { text: "Cue could not read this business’s details. Use the copy button, or skip it.", fix: ["copy", "skip"] },
  stop: { text: "This business is off limits, so it was not sent.", fix: ["skip"] },
  timeout: { text: "Cue didn’t answer in time. Is it frozen? Restart Cue, then try again.", fix: ["open", "copy"] },
};

export function createCueLink({ fetcher = (...args) => fetch(...args), wake = () => window.location.assign(wakeUrl), timeout = 1500, base = bridge, waitMs = 10_000, testWaitMs = 3_000 } = {}) {
  async function request(path, { method = "GET", body } = {}) {
    const control = new AbortController();
    const timer = setTimeout(() => control.abort(), timeout);
    let response;
    try {
      response = await fetcher(base + path, {
        method, mode: "cors", cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
        headers: { "X-Cue-Desk": "1", ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined, signal: control.signal,
      });
    } catch (error) {
      return { ok: false, reason: control.signal.aborted ? "timeout" : "unreachable" };
    } finally {
      clearTimeout(timer);
    }
    if (response.status === 403 || response.status === 400) return { ok: false, reason: "blocked", status: response.status };
    let reply = null;
    try { reply = await response.json(); } catch { /* not JSON */ }
    return { ok: response.ok && reply?.ok !== false, status: response.status, reply };
  }

  async function hello() {
    const answer = await request("/v1/hello");
    if (!answer.ok) return answer;
    return answer.reply?.app === "cue" && answer.reply?.api === 1 ? { ok: true, info: answer.reply } : { ok: false, reason: "blocked" };
  }

  /** Start Cue with cue://wake (no data in it), then wait for it to answer. */
  async function start(limit = waitMs) {
    wake();
    const end = Date.now() + limit;
    while (Date.now() < end) {
      await sleep(500);
      const answer = await hello();
      if (answer.ok) return answer;
    }
    return { ok: false, reason: "unreachable" };
  }

  async function send(card, isTest = false) {
    const answer = await request("/v1/card", { method: "POST", body: card });
    if (answer.ok && answer.reply?.ok === true) {
      const { cardId, test } = answer.reply;
      if (isTest && cardId === "test" && test === true) return { ok: true };
      if (!isTest && test !== true && /^[0-9a-f]{32}$/.test(cardId ?? "")) return { ok: true, cardId };
    }
    if (answer.reason) return { ok: false, reason: answer.reason };
    const code = answer.reply?.code;
    return { ok: false, reason: Object.hasOwn(problems, code) && code !== "unreachable" ? code : "invalid" };
  }

  /** Current call state for the card, or null if Cue is not answering. */
  async function call(cardId) {
    const answer = await request("/v1/call?cardId=" + encodeURIComponent(cardId));
    if (!answer.ok) return null;
    const { state, suggestion } = answer.reply ?? {};
    return { state: ["ready", "call", "ended", "unknown"].includes(state) ? state : "unknown", suggestion: suggestion ?? null };
  }

  async function clear(cardId) {
    return request("/v1/clear", { method: "POST", body: { cardId } });
  }

  /** Is Cue there? If not, try to start it. */
  async function ensure(limit = waitMs) {
    const first = await hello();
    return first.ok || first.reason === "blocked" ? first : start(limit);
  }

  /** Health check: a fictional card and a green tick when Cue takes it. */
  async function test(now = new Date(), limit = testWaitMs) {
    const found = await ensure(limit);
    if (!found.ok) return found;
    return send(testCard(now), true);
  }

  return { hello, start, send, call, clear, ensure, test };
}
