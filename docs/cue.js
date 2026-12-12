import { leadingDate, outreachLinks, splitNotes } from "./contact.js";

const callEvidence = /^(?:called|call placed|call attempted|reached by phone|confirmed open by phone|no answer|left (?:a )?voicemail|voicemail (?:left|full)|callback requested)\b/i;
const answeredEvidence = /^(?:reached by phone|confirmed open by phone)\b/i;
const textEvidence = /^(?:texted|sent (?:a )?(?:text|sms)|(?:text|sms) sent|replied (?:by|to (?:my|our|the)) (?:text|sms))\b/i;
const displayChars = /^[\p{L}\p{N} &'’.,\-–/#()!+]+$/u;
const phoneChars = /^[0-9+ ().-]+$/;
const callDate = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit",
});

const oneLine = (value) => value.replace(/[\p{Cc}\s]+/gu, " ").trim();
const digits = (value) => value.replace(/\D/g, "");

function dateOnly(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : "";
}

function safeDisplay(value, limit) {
  if (typeof value !== "string") return null;
  const text = oneLine(value);
  if (text && (!displayChars.test(text) || digits(text).length >= 7)) return null;
  return clip(text, limit);
}

function clip(value, max) {
  return value.slice(0, max).replace(/[\uD800-\uDBFF]$/u, "");
}

function noteText(value, max, phone) {
  const text = oneLine(value)
    .replace(/[\w.!#$%&'*+/=?^`{|}~-]+@[\w-]+(?:\.[\w.-]+)?/g, "[removed]")
    .replace(/(?:\+?\d[\d .()-]{8,}\d|\(\d{3}\)[ .-]*\d{3}[ .-]*\d{4})/g, (part) => digits(part).length >= 10 ? "[removed]" : part);
  return digits(text).includes(phone) ? "[removed]" : clip(text, max);
}

function loggedHistory(events, today) {
  return [...events].sort((a, b) => Date.parse(b.saved_at) - Date.parse(a.saved_at)).map((event) => ({
    logged: callDate.format(new Date(event.saved_at)),
    call: dateOnly(event.call_date) <= today ? dateOnly(event.call_date) : "",
    outcome: event.changes.find((change) => change.field === "result")?.value ?? "",
    note: event.note,
  }));
}

function sourceNotes(notes, today) {
  return notes.flatMap((note) => note.split(/\n+/)).map((note) => {
    const prefix = leadingDate(note);
    return { date: dateOnly(prefix) <= today ? dateOnly(prefix) : "", wording: note.slice(prefix.length).replace(/^[\s:–-]+/, "") };
  });
}

function priorText(business, result, history, notes, today) {
  const dated = [dateOnly(business.last_text)].filter((value) => value && value <= today);
  const logMatches = history.filter(({ outcome, note }) => textEvidence.test(outcome) || textEvidence.test(note));
  const noteMatches = notes.filter(({ wording }) => textEvidence.test(wording));
  const dates = [...dated, ...logMatches.map(({ logged }) => logged), ...noteMatches.map(({ date }) => date)];
  const sent = dates.length > 0 || [business.status, business.result, result].some((value) => textEvidence.test(value));
  return { sent, on: dates.filter((date) => date <= today).sort().at(-1) ?? "" };
}

function priorCalls(detail, history, notes, today) {
  const { business, state } = detail;
  const priorDay = dateOnly(state.calls.last_call);
  const calledEvents = history.filter(({ call, outcome }) => call || callEvidence.test(outcome));
  const loggedDates = calledEvents.map(({ call, logged }) => call || logged);
  const noteCalls = notes.filter(({ wording }) => callEvidence.test(wording));
  const otherDays = new Set(noteCalls.map(({ date }) => date).filter(Boolean));
  if (priorDay && priorDay <= today) otherDays.add(priorDay);
  const extraDays = [...otherDays].filter((day) => !loggedDates.includes(day));
  const outcomes = [business.status, business.result, state.calls.result, ...calledEvents.map(({ outcome }) => outcome), ...noteCalls.map(({ wording }) => wording)];
  const minimum = noteCalls.length || outcomes.some((value) => callEvidence.test(value)) ? 1 : 0;
  return {
    count: Math.min(99, Math.max(minimum, calledEvents.length + extraDays.length)),
    last: [...otherDays, ...loggedDates].filter((value) => value <= today).sort().at(-1) ?? "",
    answered: outcomes.some((value) => answeredEvidence.test(value)),
  };
}

function cueStops(detail) {
  const { business, state } = detail;
  const explicit = [state.calls.result, business.status, business.result].map((value) => (value ?? "").trim().toLowerCase().replace(/[.!]+$/, ""));
  const stops = [];
  if (business.outreach === "hold") stops.push("hold");
  if (business.outreach === "screened") stops.push("screening_skip");
  if (business.outreach === "wrong_number") stops.push("wrong_number");
  if (business.do_not_call || state.do_not_call) {
    if (explicit.some((value) => /^(?:opted out|opt[- ]?out|unsubscribe)$/.test(value))) stops.push("opted_out");
    else if (explicit.includes("not interested")) stops.push("not_interested");
    else if (explicit.some((value) => /^(?:stop|asked to stop)$/.test(value))) stops.push("asked_to_stop");
    else stops.push("do_not_contact");
  }
  return stops;
}

function cueLimits(detail) {
  const { business } = detail;
  const { previewUrl, videoUrl } = outreachLinks(detail);
  const wording = business.notes.replace(/’/g, "'");
  const limits = [];
  if (business.outreach === "call_first" || /(?:no|don't|do not) text if (?:unanswered|nobody answers|no answer)/i.test(wording)) limits.push("no_text_if_unanswered");
  if (/\b(?:no voicemail|(?:don't|do not) leave (?:a )?voicemail)\b/i.test(wording)) limits.push("no_voicemail");
  if (business.outreach === "no_send" || (business.outreach === "call_first" && !previewUrl && !videoUrl)
    || /\b(?:no video offer|(?:do not|don't) (?:offer|send) (?:a |the )?(?:video|link))\b/i.test(wording)) limits.push("no_video_offer");
  if (/\b(?:owners? only|(?:speak|talk) to (?:the )?owner only)\b/i.test(wording)) limits.push("owner_only");
  return { limits, preview: Boolean(previewUrl || videoUrl) && !limits.includes("no_video_offer") };
}

export function buildCueCard(detail, copiedAt = new Date()) {
  const { business, state } = detail;
  const name = safeDisplay(business.name, 120);
  const trade = safeDisplay(business.trade, 60);
  const city = safeDisplay(business.city, 60);
  const phone = digits(business.phone);
  if (!name || trade === null || city === null || !phoneChars.test(business.phone) || phone.length < 10 || phone.length > 15) return null;

  const firstName = oneLine(business.owner).split(" ")[0];
  const contact = /^[\p{L}'’-]+$/u.test(firstName) ? clip(firstName, 40) : "";
  const today = callDate.format(copiedAt);
  const notes = splitNotes(business.notes);
  const history = loggedHistory(state.history, today);
  const datedNotes = sourceNotes(notes, today);
  const text = priorText(business, state.calls.result, history, datedNotes, today);
  const calls = priorCalls(detail, history, datedNotes, today);
  const sourceStatus = (state.calls.result || business.status).trim().toLowerCase();
  const status = sourceStatus === "booked" ? "booked" : text.sent ? (sourceStatus.startsWith("replied") ? "replied" : "texted") : calls.count ? "called" : "new";
  const stops = cueStops(detail);
  const next = dateOnly(state.calls.follow_up);
  return {
    cue: "call-card", v: 2, business: name, contact, phone, trade, city, status,
    opener: text.sent ? "follow_up" : calls.count ? "callback" : "first", priorText: text, priorCalls: calls,
    lastContact: [calls.last, text.on].sort().at(-1), nextFollowUp: next >= "2020-01-01" && next <= "2100-01-01" ? next : "",
    stops, ...cueLimits(detail),
    notes: stops.length ? [] : notes.slice(0, 3).map((value) => noteText(value, 200, phone)),
    history: stops.length ? [] : history.slice(0, 5).map(({ logged, outcome, note }) => ({
      date: logged, outcome: noteText(outcome, 40, phone), note: noteText(note, 120, phone),
    })),
    copiedAt: copiedAt.toISOString(),
  };
}

export async function copyCueCard(verifiedCard) {
  const clipboard = navigator.clipboard;
  if (clipboard?.write && typeof ClipboardItem === "function") {
    // Safari requires starting the write during the click. No data is provided until verified.
    const payload = verifiedCard.then((card) => {
      if (!card) throw new Error("Contact was not cleared");
      return new Blob([JSON.stringify(card)], { type: "text/plain" });
    });
    void payload.catch(() => {});
    try {
      await clipboard.write([new ClipboardItem({ "text/plain": payload })]);
      return true;
    } catch {
      // Retry below with the older clipboard APIs after checking for a verified payload.
    }
  }
  const card = await verifiedCard;
  if (!card) return false;
  const text = JSON.stringify(card);
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    // Some browsers lack the Clipboard API or require the legacy copy command.
  }
  const active = document.activeElement;
  const selection = document.getSelection();
  const previousRange = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
  const field = document.createElement("textarea");
  field.className = "cue-clipboard";
  field.readOnly = true;
  field.value = text;
  document.body.append(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    if (!document.execCommand("copy")) throw new Error("Clipboard access denied");
    return true;
  } finally {
    field.remove();
    active?.focus({ preventScroll: true });
    if (previousRange) {
      selection.removeAllRanges();
      selection.addRange(previousRange);
    }
  }
}
