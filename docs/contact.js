// The detail panel and the Cue card use the same outreach rules.
export const restrictions = {
  do_not_call: ["Do not contact", "This phone number opted out. Do not call or text.", "stop"],
  screened: ["Screened out", "This business was skipped in screening. Do not call or text.", "stop"],
  hold: ["Hold", "Not an outreach lead. Contact details are hidden.", "stop"],
  wrong_number: ["Wrong number", "This business has the wrong phone number. Do not call or text.", "stop"],
  no_send: ["Do not send", "Do not send outreach for this business.", "care"],
  call_first: ["Call first", "Only send after a call confirms they are open. If nobody answers, do not text.", "care"],
};

const parkedWords = new Set(["not needed", "dropped", "screened out", "do not return"]);
/** Rows that must never reach the follow-up queue or Start calling, and sit in the collapsed "Not needed" list. */
export function notNeeded(lead) {
  if (lead.outreach === "screened") return true;
  return [lead.status, lead.result].some((value) => parkedWords.has(String(value ?? "").trim().replace(/[.!]+$/, "").toLowerCase()));
}

export function restrictionKey(lead) {
  if (lead.do_not_call) return "do_not_call";
  return Object.hasOwn(restrictions, lead.outreach) ? lead.outreach : null;
}

export function blocked(detail) {
  return detail.state.do_not_call || detail.business.do_not_call || restrictions[detail.business.outreach]?.[2] === "stop";
}

export function httpsLink(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
  } catch {
    return "";
  }
}

export function outreachLinks(detail) {
  const { business, state } = detail;
  const confirmedOpen = state.calls.result.trim().toLowerCase() === "confirmed open by phone";
  if (blocked(detail) || business.outreach === "no_send" || (business.outreach === "call_first" && !confirmedOpen)) {
    return { previewUrl: "", videoUrl: "" };
  }
  return { previewUrl: httpsLink(business.preview_url), videoUrl: httpsLink(business.video_url) };
}

export const leadingDate = (text) => text.match(/^\d{4}-\d{2}-\d{2}\b/)?.[0] ?? "";

export function splitNotes(text) {
  return (text || "").split(" | ").map((part) => part.trim()).filter(Boolean)
    .sort((a, b) => leadingDate(b).localeCompare(leadingDate(a)));
}
