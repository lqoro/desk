import assert from "node:assert/strict";
import test from "node:test";
import { addBusinessDays, callQueue, draftsText, followUpFor, makeDraft, outcomeByCode, outcomes, readSuggestion, skipReason } from "../docs/calling.js";
import { notNeeded } from "../docs/contact.js";
import { createCueLink, testCard } from "../docs/handoff.js";
import { buildCueCard } from "../docs/cue.js";
import { startFakeCue } from "../tools/fake-cue-bridge.mjs";

const lead = (over) => ({ id: "a", name: "Alder Roofing", phone: "(202) 555-0101", assignee: "Tito", bucket: "overdue", follow_up: "2026-12-09",
  do_not_call: false, outreach: "open", ...over });

test("business days skip weekends", () => {
  assert.equal(addBusinessDays("2026-12-11", 2), "2026-12-15"); // Friday + 2 = Tuesday
  assert.equal(addBusinessDays("2026-12-11", 7), "2026-12-22");
  assert.equal(addBusinessDays("2026-12-12", 1), "2026-12-14"); // Saturday + 1 = Monday
  assert.equal(addBusinessDays("2026-12-11", 0), "2026-12-11");
});

test("every button has a date rule, and Cue's days override only when valid", () => {
  assert.equal(followUpFor(outcomeByCode.no_answer, "2026-12-10"), "2026-12-14");
  assert.equal(followUpFor(outcomeByCode.voicemail, "2026-12-10", 5), "2026-12-15");
  assert.equal(followUpFor(outcomeByCode.voicemail, "2026-12-10", 99), "2026-12-15");
  assert.equal(followUpFor(outcomeByCode.voicemail, "2026-12-10", "3"), "2026-12-15");
  assert.equal(followUpFor(outcomeByCode.not_now, "2026-12-11", 1), "2026-12-12", "Cue's tomorrow includes weekends");
  assert.equal(followUpFor(outcomeByCode.do_not_contact, "2026-12-10", 3), "");
  assert.equal(outcomes.length, 7);
});

test("drafts have the exact shape of a save and never hold a phone number", () => {
  const draft = makeDraft(lead(), outcomeByCode.not_now, "2026-12-10", null, new Date("2026-12-10T15:00:00Z"));
  assert.deepEqual(draft.edits, { result: "Callback requested", called: true, note: "Talked, not now. Call back later.", follow_up: "2026-12-21" });
  assert.equal(JSON.stringify(draft).includes("555"), false);
  const stop = makeDraft(lead(), outcomeByCode.do_not_contact, "2026-12-10");
  assert.equal(stop.edits.opt_out, true);
  assert.equal(stop.edits.follow_up, "");
  assert.equal(draftsText([draft]).split("\n")[1], "Alder Roofing\tTalked: not now\t2026-12-21");
});

test("a suggestion never preselects a stop or a block", () => {
  assert.equal(readSuggestion({ outcome: "voicemail", followUpDays: 3 }).outcome.code, "voicemail");
  assert.equal(readSuggestion({ outcome: "do_not_contact" }).outcome, null);
  assert.equal(readSuggestion({ outcome: "do_not_contact" }).hint.code, "do_not_contact");
  assert.equal(readSuggestion({ outcome: "not_interested" }).outcome, null);
  assert.equal(readSuggestion({ outcome: "wrong_number" }).outcome, null);
  assert.equal(readSuggestion({ outcome: "<script>" }).outcome, null);
  assert.equal(readSuggestion({ outcome: "unsure" }).outcome, null);
  assert.equal(readSuggestion(null).outcome, null);
});

test("queue: due first, oldest first, skips off-limits, done and callers", () => {
  const data = { businesses: [
    lead({ id: "today", name: "B Today", bucket: "today", follow_up: "2026-12-10" }),
    lead({ id: "old", name: "A Old", follow_up: "2026-12-01" }),
    lead({ id: "older", name: "Z Older", follow_up: "2026-11-20" }),
    lead({ id: "dnc", name: "DNC", do_not_call: true, follow_up: "2026-11-01" }),
    lead({ id: "hold", name: "Hold", outreach: "hold", follow_up: "2026-11-02" }),
    lead({ id: "screen", name: "Screen", outreach: "screened" }),
    lead({ id: "wrong", name: "Wrong", outreach: "wrong_number" }),
    lead({ id: "nophone", name: "No phone", phone: "" }),
    lead({ id: "care", name: "Call first", outreach: "call_first", follow_up: "2026-12-05" }),
    lead({ id: "soon", name: "Soon", bucket: "upcoming", follow_up: "2026-12-20" }),
    lead({ id: "user", name: "Other caller", assignee: "User", follow_up: "2026-11-01" }),
    lead({ id: "unscheduled", name: "None", bucket: null }),
  ] };
  const { ready, skipped } = callQueue(data, "tito", new Set(["old"]));
  assert.deepEqual(ready.map((item) => item.id), ["older", "care", "today"]);
  assert.deepEqual(skipped.map(({ lead: item }) => item.id).sort(), ["dnc", "hold", "nophone", "wrong"]);
  assert.equal(callQueue(data, "all", new Set()).ready.at(0).id, "user");
  assert.equal(skipReason(lead({ do_not_call: true })), "Do not contact");
});

test("the test card passes the same shape rules as a real card", () => {
  const card = testCard(new Date("2026-12-11T20:00:00Z"));
  const real = buildCueCard({ business: { name: "Cue Connection Test", owner: "", phone: "(555) 010-0199", trade: "", city: "", status: "", result: "", outreach: "open", last_text: "", preview_url: "", video_url: "", notes: "" },
    state: { do_not_call: false, calls: { result: "", last_call: "", follow_up: "" }, history: [] } }, new Date("2026-12-11T20:00:00Z"));
  assert.deepEqual(card, real);
});

async function withCue(run, options) {
  const fake = await startFakeCue({ port: 0, ...options });
  const base = `http://127.0.0.1:${fake.port}`;
  const control = (path) => fetch(base + "/_test/" + path).then((r) => r.json());
  // Node has no Origin header by default, so the link adds the desk's origin like a browser would.
  const fetcher = (url, init) => fetch(url, { ...init, headers: { ...init.headers, Origin: options?.sendOrigin ?? "https://desk.lqoro.com" } });
  const link = createCueLink({ fetcher, base, wake: () => { fake.woke = true; }, timeout: 400 });
  try { await run({ fake, link, control, base }); } finally { await fake.close(); }
}

test("bridge: the fictional health check accepts Cue's test acknowledgement only as a test", async () => {
  await withCue(async ({ link, fake }) => {
    const result = await link.test();
    assert.equal(result.ok, true);
    assert.equal(fake.cue.state, "idle");
    assert.equal(fake.cue.cardId, null);
    assert.equal((await link.send(testCard())).ok, false);
  });
});

test("bridge: hello, card, clear, call state and suggestion", async () => {
  await withCue(async ({ link, control, fake }) => {
    assert.equal((await link.hello()).ok, true);
    const card = buildCueCard({ business: { name: "Alder Roofing", owner: "Sam", phone: "202-555-0101", trade: "Roofing", city: "Frisco", status: "", result: "", outreach: "open", last_text: "", preview_url: "", video_url: "", notes: "" },
      state: { do_not_call: false, calls: { result: "", last_call: "", follow_up: "" }, history: [] } });
    const sent = await link.send(card);
    assert.equal(sent.ok, true);
    assert.match(sent.cardId, /^[0-9a-f]{32}$/);
    assert.deepEqual(await link.call(sent.cardId), { state: "ready", suggestion: null });
    await control("end?outcome=voicemail&days=3");
    assert.deepEqual(await link.call(sent.cardId), { state: "ended", suggestion: { outcome: "voicemail", followUpDays: 3 } });
    assert.equal((await link.call("0".repeat(32))).state, "unknown");
    await link.clear(sent.cardId);
    assert.deepEqual(fake.cue.cleared, [sent.cardId]);
  });
});

test("bridge: each Cue refusal maps to a plain problem", async () => {
  await withCue(async ({ link, control, fake }) => {
    const card = testCard();
    for (const [mode, reason] of [["stale", "stale"], ["invalid", "invalid"], ["stop", "stop"]]) {
      await control("mode?v=" + mode);
      assert.deepEqual(await link.send(card), { ok: false, reason });
    }
    await control("mode?v=ok");
    await control("call");
    assert.deepEqual(await link.send(card), { ok: false, reason: "busy" });
    await control("reset");
    assert.equal((await link.send({ ...card, extra: 1 })).reason, "invalid");
    assert.equal((await link.send({ ...card, stops: ["hold"] })).reason, "stop");
    assert.equal((await link.send({ ...card, copiedAt: "2020-01-01T00:00:00.000Z" })).reason, "stale");
    assert.equal(fake.cue.received.length, 0, "a card Cue refused is not kept");
  });
});

test("bridge: wrong origin is refused, silent Cue times out, nothing listening is unreachable", async () => {
  await withCue(async ({ link }) => {
    assert.equal((await link.hello()).reason, "blocked");
    assert.equal((await link.test()).reason, "blocked");
  }, { sendOrigin: "https://evil.example" });
  await withCue(async ({ link, control }) => {
    await control("mode?v=hang");
    assert.equal((await link.hello()).reason, "timeout");
  });
  const link = createCueLink({ base: "http://127.0.0.1:9", timeout: 300, waitMs: 1200, wake: () => {} });
  assert.equal((await link.hello()).reason, "unreachable");
  assert.equal((await link.test()).reason, "unreachable");
});

test("Test Cue connection gives up in about three seconds when Cue is not there", async () => {
  const link = createCueLink({ base: "http://127.0.0.1:9", wake() {}, timeout: 500 });
  const started = Date.now();
  const result = await link.test();
  const took = Date.now() - started;
  assert.deepEqual(result, { ok: false, reason: "unreachable" });
  assert.ok(took >= 2500 && took < 5000, `took ${took} ms`);
});

test("not needed, dropped and screened rows never reach the calling list", () => {
  const data = { businesses: [
    lead({ id: "ok", name: "Kept" }),
    lead({ id: "screened", name: "AG Roofing Irving", outreach: "screened" }),
    lead({ id: "dropped", name: "Dropped Co", status: "Dropped" }),
    lead({ id: "nn", name: "Not Needed Co", status: "Not needed." }),
    lead({ id: "nnr", name: "Result Co", result: "Screened out" }),
  ] };
  const list = callQueue(data, "all", new Set(), true);
  assert.deepEqual([...list.ready, ...list.skipped.map((item) => item.lead ?? item)].map((item) => (item.lead ?? item).id), ["ok"]);
  assert.equal(notNeeded(lead({ status: "Contacted" })), false);
  assert.equal(notNeeded(lead({ outreach: "hold" })), false);
});
