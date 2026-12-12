import assert from "node:assert/strict";
import test from "node:test";
import { buildCueCard } from "../docs/cue.js";

const copiedAt = new Date("2026-12-11T22:30:00Z");
const detail = {
  business: {
    name: "Example Roofing", owner: "Sam Example", phone: "202-555-0101", trade: "Roofing", city: "Example City",
    status: "Follow up", result: "", outreach: "open", last_text: "",
    preview_url: "https://example.invalid/preview", video_url: "https://example.invalid/video",
    notes: "2026-12-01 First note | 2026-12-06 Newer note",
  },
  state: {
    do_not_call: false, calls: { result: "No answer", last_call: "2026-12-10", follow_up: "2026-12-18" },
    history: [{ saved_at: "2026-12-11T02:00:00Z", call_date: "2026-12-10", note: "Try after lunch", changes: [{ field: "result", value: "No answer" }] }],
  },
};

test("exports the exact v2 keys and a callback for an unanswered call", () => {
  assert.deepEqual(buildCueCard(detail, copiedAt), {
    cue: "call-card", v: 2, business: "Example Roofing", contact: "Sam", phone: "2025550101", trade: "Roofing",
    city: "Example City", status: "called", opener: "callback", priorText: { sent: false, on: "" },
    priorCalls: { count: 1, last: "2026-12-10", answered: false }, lastContact: "2026-12-10", nextFollowUp: "2026-12-18",
    stops: [], limits: [], preview: true, notes: ["2026-12-06 Newer note", "2026-12-01 First note"],
    history: [{ date: "2026-12-10", outcome: "No answer", note: "Try after lunch" }],
    copiedAt: "2026-12-11T22:30:00.000Z",
  });
});

test("keeps stop codes explicit and removes notes and history from a blocked card", () => {
  const stopped = structuredClone(detail);
  stopped.state.do_not_call = true;
  stopped.state.calls.result = "Not interested";
  assert.deepEqual(buildCueCard(stopped, copiedAt).stops, ["not_interested"]);
  assert.deepEqual(buildCueCard(stopped, copiedAt).notes, []);
  assert.deepEqual(buildCueCard(stopped, copiedAt).history, []);
  for (const [outreach, code] of [["hold", "hold"], ["screened", "screening_skip"], ["wrong_number", "wrong_number"]]) {
    assert.deepEqual(buildCueCard({ ...detail, business: { ...detail.business, outreach } }, copiedAt).stops, [code]);
  }
});

test("chooses first for a schedule alone and follow-up only for recorded text", () => {
  const first = structuredClone(detail);
  first.business.notes = "Call to confirm opening hours. | Do not text if nobody answers.";
  first.state.calls = { result: "", last_call: "", follow_up: "2026-12-18" };
  first.state.history = [{ saved_at: "2026-12-10T12:00:00Z", changes: [], note: "Website preview drafted." }];
  assert.equal(buildCueCard(first, copiedAt).opener, "first");
  first.business.last_text = "2026-12-09";
  assert.deepEqual(buildCueCard(first, copiedAt).priorText, { sent: true, on: "2026-12-09" });
  assert.equal(buildCueCard(first, copiedAt).opener, "follow_up");
  first.business.last_text = "";
  first.business.notes = "2026-12-08 Texted the owner.";
  assert.equal(buildCueCard(first, copiedAt).lastContact, "2026-12-08");
  first.business.notes = "";
  first.state.calls.result = "No answer";
  assert.equal(buildCueCard(first, copiedAt).opener, "callback");
  assert.equal(buildCueCard(first, copiedAt).lastContact, "");
});

test("applies typed limits and requires confirmation they are open to offer a preview", () => {
  const restricted = structuredClone(detail);
  restricted.business.outreach = "call_first";
  restricted.business.notes = "No voicemail. Talk to the owner only.";
  assert.deepEqual(buildCueCard(restricted, copiedAt).limits, ["no_text_if_unanswered", "no_voicemail", "no_video_offer", "owner_only"]);
  restricted.state.calls.result = "Reached by phone";
  assert.equal(buildCueCard(restricted, copiedAt).preview, false);
  assert.deepEqual(buildCueCard(restricted, copiedAt).priorCalls, { count: 1, last: "2026-12-10", answered: true });
  restricted.state.calls.result = "Confirmed open by phone";
  assert.equal(buildCueCard(restricted, copiedAt).preview, true);
});

test("keeps only the latest bounded notes and history and removes copied contact details from both", () => {
  const long = structuredClone(detail);
  const privateText = "phone (202) 555-0101 and 202-555-0147. Email sample@example.invalid. ";
  long.business.notes = [1, 2, 3, 4, 5].map((day) => `2026-12-0${day} ${privateText}` + "🌲\"".repeat(200)).join(" | ");
  long.state.history = Array.from({ length: 30 }, (_, i) => ({
    saved_at: new Date(Date.UTC(2026, 10, i + 1, 16)).toISOString(), note: privateText + "a".repeat(1200),
    changes: [{ field: "result", value: `Result ${i} ` + "x".repeat(80) }],
  }));
  const card = buildCueCard(long, copiedAt);
  assert.equal(card.notes.length, 3);
  assert.match(card.notes[0], /^2026-12-05/);
  assert.ok(card.notes.every((value) => value.length <= 200));
  assert.equal(card.history.length, 5);
  assert.equal(card.history[0].date, "2026-11-30");
  assert.ok(card.history.every((event) => event.outcome.length <= 40 && event.note.length <= 120));
  const content = JSON.stringify({ notes: card.notes, history: card.history });
  assert.doesNotMatch(content, /0101|0147|@example/);
  assert.ok(JSON.stringify(card).length <= 12000);
});

test("refuses a non-dialable phone or invalid business name and discards an impossible date", () => {
  const invalid = structuredClone(detail);
  invalid.business.phone = "202-555-0101 x3";
  assert.equal(buildCueCard(invalid, copiedAt), null);
  invalid.business.phone = detail.business.phone;
  invalid.business.name = "Reach sample@example.invalid";
  assert.equal(buildCueCard(invalid, copiedAt), null);
  invalid.business.name = detail.business.name;
  invalid.state.calls.follow_up = "2026-02-30";
  assert.equal(buildCueCard(invalid, copiedAt).nextFollowUp, "");
});
