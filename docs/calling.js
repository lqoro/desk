import { blocked, notNeeded, restrictionKey, restrictions } from "./contact.js";

// One entry per outcome button. `code` is the same word Cue uses in its suggestion (cue-desk-handoff-v1.md).
// `edits` has the exact shape of a Call Desk save, so a draft can be sent unchanged once the writer is approved.
export const outcomes = [
  { code: "no_answer", label: "No answer", key: "1", days: 2, edits: { result: "No answer", called: true } },
  { code: "voicemail", label: "Left voicemail", key: "2", days: 3, edits: { result: "Left voicemail", called: true } },
  { code: "interested", label: "Talked: interested", key: "3", days: 1,
    edits: { result: "Reached by phone", called: true, note: "Talked, interested." } },
  { code: "not_now", label: "Talked: not now", key: "4", days: 7,
    edits: { result: "Callback requested", called: true, note: "Talked, not now. Call back later." } },
  // The writer treats these two as a block on the phone number, so the desk asks for a second tap.
  { code: "not_interested", label: "Not interested", key: "5", days: null, confirm: true,
    edits: { result: "Not interested", called: true, opt_out: true, note: "Not interested." } },
  { code: "do_not_contact", label: "Do not contact", key: "6", days: null, confirm: true, stop: true,
    edits: { result: "Do not contact", called: true, opt_out: true, note: "Asked not to be contacted." } },
  { code: "wrong_number", label: "Wrong number", key: "7", days: null, small: true,
    edits: { result: "Wrong number", called: true, note: "Wrong number." } },
];

export const outcomeByCode = Object.fromEntries(outcomes.map((outcome) => [outcome.code, outcome]));

const isoDay = (date) => date.toISOString().slice(0, 10);

/** Add business days (Mon to Fri) to a YYYY-MM-DD day. `days` of 0 returns the same day. */
export function addBusinessDays(day, days) {
  const date = new Date(day + "T12:00:00Z");
  let left = days;
  while (left > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    const weekday = date.getUTCDay();
    if (weekday !== 0 && weekday !== 6) left -= 1;
  }
  return isoDay(date);
}

/** Manual dates use business days. Cue's followUpDays uses calendar days from today in Central time. */
export function followUpFor(outcome, today, cueDays = null) {
  if (outcome.days === null) return "";
  if (!Number.isInteger(cueDays) || cueDays < 0 || cueDays > 60) return addBusinessDays(today, outcome.days);
  const date = new Date(today + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() + cueDays);
  return isoDay(date);
}

/** Cue's suggestion. Only the known codes count. A stop request is a hint and is never preselected. */
export function readSuggestion(raw) {
  const outcome = outcomeByCode[raw?.outcome];
  if (!outcome) return { outcome: null, hint: null, days: null };
  const days = Number.isInteger(raw.followUpDays) ? raw.followUpDays : null;
  return outcome.confirm || outcome.code === "wrong_number"
    ? { outcome: null, hint: outcome, days: null }
    : { outcome, hint: null, days };
}

export function makeDraft(lead, outcome, today, cueDays = null, now = new Date()) {
  const followUp = followUpFor(outcome, today, cueDays);
  const edits = { ...outcome.edits, follow_up: followUp };
  return { id: lead.id, name: lead.name, outcome: outcome.code, label: outcome.label, edits, followUp, at: now.toISOString() };
}

/** Why a business cannot be called from the queue. Empty text means it can. */
export function skipReason(lead, stale = false) {
  if (stale) return "Refresh first";
  if (blocked({ business: lead, state: lead })) return restrictions[restrictionKey(lead)][0];
  const digits = (lead.phone ?? "").replace(/\D/g, "");
  const national = digits.length === 11 && digits[0] === "1" ? digits.slice(1) : digits;
  return national.length === 10 ? "" : "No usable phone number";
}

/** The calling list: due now first (oldest first), then today. Skips off-limits businesses and ones already done this session. */
export function callQueue(data, caller, doneIds, includeUpcoming = false) {
  const wanted = new Set(includeUpcoming ? ["overdue", "today", "upcoming"] : ["overdue", "today"]);
  const order = { overdue: 0, today: 1, upcoming: 2 };
  const scoped = (data?.businesses ?? []).filter((lead) =>
    lead.bucket && !notNeeded(lead) && wanted.has(lead.bucket) && (caller === "all" || lead.assignee.trim().toLowerCase() === caller));
  scoped.sort((a, b) => order[a.bucket] - order[b.bucket] || a.follow_up.localeCompare(b.follow_up) || a.name.localeCompare(b.name));
  const ready = [];
  const skipped = [];
  for (const lead of scoped) {
    if (doneIds.has(lead.id)) continue;
    const reason = skipReason(lead);
    (reason ? skipped : ready).push(reason ? { lead, reason } : lead);
  }
  return { ready, skipped };
}

/** Plain text for Copy drafts. It stays on the PC clipboard when someone presses the button. */
export function draftsText(drafts) {
  if (!drafts.length) return "";
  return ["Business\tOutcome\tFollow-up", ...drafts.map((draft) => `${draft.name}\t${draft.label}\t${draft.followUp || "none"}`)].join("\n");
}
