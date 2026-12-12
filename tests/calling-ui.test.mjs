import assert from "node:assert/strict";
import test, { afterEach } from "node:test";

// A tiny stand-in for the page, enough for Calling mode. Fictional data only.
function el() {
  return {
    hidden: false, textContent: "", value: "", disabled: false, className: "", dataset: {}, children: [], listeners: {}, type: "", title: "",
    classList: { toggle() {} }, addEventListener(type, fn) { this.listeners[type] = fn; }, removeEventListener() {},
    replaceChildren(...items) { this.children = items; }, append(...items) { this.children.push(...items); }, setAttribute() {},
    querySelector() { return el(); }, focus() {}, get firstChild() { return this.children[0] ?? null; },
  };
}
globalThis.document = { addEventListener() {}, removeEventListener() {}, querySelector: () => el() };
globalThis.window = { addEventListener() {}, removeEventListener() {}, confirm: () => true };
globalThis.localStorage = { getItem: () => "seen", setItem() {} };
const { createCalling } = await import("../docs/calling-ui.js");

const business = { id: "a", name: "Alder Roofing", phone: "202-555-0101", trade: "Roofing", city: "Example City", owner: "Sam", bucket: "overdue",
  follow_up: "2026-12-10", assignee: "tito", result: "", last_call: "", outreach: "open", do_not_call: false };

const live = [];
afterEach(() => { for (const ctx of live.splice(0)) ctx.calling.reset(); });

function setup({ link, tel = [], hand = {}, clock = { t: 1_000_000 }, check } = {}) {
  const els = {};
  const $ = (id) => (els[id] ??= el());
  const element = (tag, text = "", cls = "") => Object.assign(el(), { textContent: text, className: cls });
  const state = { data: { today: "2026-12-11", businesses: [{ ...business }] }, caller: "all", stale: false, user: { identity: "u1" }, checkNote: "" };
  const checks = [];
  let stopNow = false;
  const checkContact = async (id, action) => {
    checks.push(clock.t);
    state.checkNote = "";
    if (check) return check(id, action);
    return action({ business: { ...business, do_not_call: stopNow } });
  };
  const buildCueCard = (detail) => ({ cue: "call-card", v: 2, business: detail.business.name, phone: "2025550101",
    stops: detail.business.do_not_call ? ["do_not_contact"] : [], copiedAt: new Date().toISOString() });
  let copied = null;
  const copyCueCard = async (promise) => { const card = await promise; copied = card; return Boolean(card); };
  const defaultLink = {
    hello: async () => ({ ok: true }), send: async () => ({ ok: true, cardId: "c".repeat(32) }), call: async () => ({ state: "ready", suggestion: null }),
    clear: async (id) => { defaultLink.cleared.push(id); return { ok: true }; }, start: async () => ({ ok: false }), cleared: [],
  };
  const useLink = Object.assign(defaultLink, link ?? {});
  const signIns = [];
  const toasts = [];
  const calling = createCalling({ $, element, state, link: useLink, checkContact, buildCueCard, copyCueCard, dial: (n) => tel.push(n),
    telLink: (p) => "tel:+1" + p.replace(/\D/g, "").slice(-10), toast: (m) => toasts.push(m), mayLeave: () => true, phoneOnly: () => false, signIn: () => signIns.push(1),
    now: () => clock.t, ...hand });
  const press = async (id) => { els[id].listeners.click(); await new Promise((r) => setTimeout(r, 20)); };
  const buttons = () => els["calling-problem-fix"].children.map((b) => b);
  const click = async (label) => { buttons().find((b) => b.textContent === label).listeners.click(); await new Promise((r) => setTimeout(r, 20)); };
  const ctx = { calling, els, state, press, click, buttons, tel, clock, checks, link: useLink, signIns, toasts, stop: () => { stopNow = true; }, copied: () => copied };
  live.push(ctx);
  return ctx;
}

const start = async (ctx) => { ctx.calling.update(); await ctx.press("start-calling"); };

test("a stop that appears after a failed hand-off blocks Call without Cue once the old check is stale", async () => {
  const ctx = setup({ link: { hello: async () => ({ ok: false, reason: "unreachable" }) } });
  await start(ctx);
  await ctx.press("calling-call");
  assert.deepEqual(ctx.buttons().map((b) => b.textContent).includes("Call without Cue"), true);
  ctx.clock.t += 45_000;
  ctx.stop();
  await ctx.click("Call without Cue");
  assert.deepEqual(ctx.tel, [], "nothing was dialled");
  assert.match(ctx.els["calling-problem-text"].textContent, /off limits/);
});

test("Copy card and call anyway re-checks too, and copies nothing for a blocked business", async () => {
  const ctx = setup({ link: { hello: async () => ({ ok: false, reason: "unreachable" }) } });
  await start(ctx);
  await ctx.press("calling-call");
  const before = ctx.checks.length;
  ctx.clock.t += 45_000;
  ctx.stop();
  await ctx.click("Copy card and call anyway");
  assert.equal(ctx.checks.length, before + 1);
  assert.equal(ctx.copied(), null);
  assert.deepEqual(ctx.tel, []);
});

test("a fresh check is reused inside 30 seconds, an old one is repeated before dialling", async () => {
  const ctx = setup({ link: { hello: async () => ({ ok: false, reason: "unreachable" }) } });
  await start(ctx);
  await ctx.press("calling-call");
  const before = ctx.checks.length;
  await ctx.click("Call without Cue");
  assert.equal(ctx.checks.length, before, "recent check reused");
  assert.equal(ctx.tel.length, 1);
  const again = setup({ link: { hello: async () => ({ ok: false, reason: "unreachable" }) } });
  await start(again);
  await again.press("calling-call");
  const count = again.checks.length;
  again.clock.t += 31_000;
  await again.click("Call without Cue");
  assert.equal(again.checks.length, count + 1);
  assert.equal(again.tel.length, 1);
});

test("a hand-off that took long re-checks before the phone dials and clears the card if a stop appeared", async () => {
  const clock = { t: 1_000_000 };
  const ctx = setup({ clock, link: { send: async () => { clock.t += 40_000; ctx.stop(); return { ok: true, cardId: "d".repeat(32) }; } } });
  await start(ctx);
  await ctx.press("calling-call");
  assert.deepEqual(ctx.tel, []);
  assert.deepEqual(ctx.link.cleared, ["d".repeat(32)]);
});

test("signed out: its own message and a Sign in button", async () => {
  const ctx = setup({ check: async () => null });
  await start(ctx);
  ctx.state.user = null;
  await ctx.press("calling-call");
  assert.match(ctx.els["calling-problem-text"].textContent, /sign-in ended/i);
  await ctx.click("Sign in");
  assert.equal(ctx.signIns.length, 1);
});

test("a failed check says why, in the message on screen", async () => {
  const ctx = setup({ check: async () => { ctx.state.checkNote = "Do not contact: this phone number opted out."; return null; } });
  await start(ctx);
  await ctx.press("calling-call");
  assert.match(ctx.els["calling-problem-text"].textContent, /opted out/);
  assert.doesNotMatch(ctx.els["calling-problem-text"].textContent, /message at the bottom/);
});

test("after Cue refuses a card, Skip still clears the card Cue already held", async () => {
  let n = 0;
  const ctx = setup({ link: { send: async () => (++n === 1 ? { ok: true, cardId: "e".repeat(32) } : { ok: false, reason: "invalid" }) } });
  await start(ctx);
  await ctx.press("calling-call");        // accepted
  await ctx.press("calling-call");        // Call again: refused, the old card is still in Cue
  await ctx.press("calling-skip");
  assert.deepEqual(ctx.link.cleared, ["e".repeat(32)]);
});

test("session expiry keeps held outcomes for the same account and drops them for another", async () => {
  const ctx = setup();
  await start(ctx);
  await ctx.press("calling-call");
  ctx.els["outcome-buttons"].children[0].listeners.click();
  await ctx.press("calling-next");
  assert.equal(ctx.calling.uncopied(), 1);
  ctx.calling.suspend();
  assert.equal(ctx.calling.uncopied(), 1, "kept while signed out");
  ctx.calling.signedIn("u1");
  assert.equal(ctx.calling.uncopied(), 1, "same account keeps them");
  ctx.calling.suspend();
  ctx.calling.signedIn("someone-else");
  assert.equal(ctx.calling.uncopied(), 0);
  assert.ok(ctx.toasts.some((m) => /1 held outcome was cleared/.test(m)), "the other account is told");
});

test("Dial now repeats an old check before it dials", async () => {
  const ctx = setup();
  await start(ctx);
  await ctx.press("calling-call");
  assert.equal(ctx.tel.length, 1);
  const count = ctx.checks.length;
  ctx.clock.t += 60_000;
  await ctx.press("calling-dial-now");
  assert.equal(ctx.checks.length, count + 1);
  assert.equal(ctx.tel.length, 2);
  ctx.clock.t += 60_000;
  ctx.stop();
  await ctx.press("calling-dial-now");
  assert.equal(ctx.tel.length, 2, "a stop blocks the second dial");
});

test("a double tap on Dial now dials once", async () => {
  const ctx = setup();
  await start(ctx);
  await ctx.press("calling-call");
  ctx.clock.t += 60_000; // the old check repeats, so the first tap takes a moment
  ctx.els["calling-dial-now"].listeners.click();
  ctx.els["calling-dial-now"].listeners.click();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(ctx.tel.length, 2, "one from Call, one from Dial now");
});
