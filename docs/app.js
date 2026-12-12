import { createGoogleDesk } from "./google.js";
import { blocked, notNeeded, outreachLinks, restrictionKey, restrictions, splitNotes } from "./contact.js";
import { buildCueCard, copyCueCard } from "./cue.js";
import { createCueLink } from "./handoff.js";
import { createCalling } from "./calling-ui.js";

export function startDesk(apiClient, dial = (number) => window.location.assign(number), cueLink = createCueLink(), options = {}) {

const $ = (id) => document.getElementById(id);
const form = $("call-form");
const fields = ["result", "follow_up"];
const labels = { last_call: "Last call", result: "Call outcome", follow_up: "Follow-up" };
const batch = { queue: 5, business: 10 };
const state = {
  data: null, caller: "all", bucket: "overdue", bucketChosen: false, queueLimit: batch.queue, businessLimit: batch.business,
  detail: null, openId: null, latest: null, request: null, saving: false, refreshVersion: 0,
  pageScroll: 0, detailLoad: 0, user: null, reauth: null, stale: false, contactCheck: false,
};

const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "America/Chicago" });
const stampFormat = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium", timeStyle: "short", timeZone: "America/Chicago",
});
const shortDate = (date) => /^\d{4}-\d{2}-\d{2}$/.test(date)
  ? dateFormat.format(new Date(date + "T12:00:00Z")) : date;
const callerName = (caller) => {
  const key = caller.toLowerCase();
  if (state.user) return key === state.user.actor.toLowerCase() ? "You" : key === "user" ? "Owner" : "Tito";
  return key === "user" ? "You" : caller;
};
const typeOf = (caller) => caller.trim().toLowerCase();
const searchKey = (text) => text.normalize("NFKD").replace(/\p{Diacritic}/gu, "").toLowerCase();
const phoneDigits = (phone) => phone.replace(/[^0-9]/g, "");
const activeMobile = () => matchMedia("(max-width: 680px)").matches;
const telLink = (phone) => {
  const digits = phoneDigits(phone);
  const national = digits.length === 11 && digits[0] === "1" ? digits.slice(1) : digits;
  return national.length === 10 ? "tel:+1" + national : null;
};

function element(tag, text = "", classes = "") {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (classes) node.className = classes;
  return node;
}

function label(id, text, style = "") {
  const node = $(id);
  node.textContent = text;
  node.hidden = !text;
  if (style) node.className = style;
}

const api = (path, options) => apiClient.request(path, options);
let calling = null;

async function refresh() {
  const current = ++state.refreshVersion;
  $("refresh").disabled = true;
  try {
    const records = await api("/api/businesses");
    if (current !== state.refreshVersion) return;
    state.data = records;
    state.stale = false;
    const sourceStamp = new Date(state.data.source_updated_at);
    $("snapshot").textContent = "Refreshed " + stampFormat.format(sourceStamp) + " CT";
    $("mobile-snapshot").textContent = "Refreshed " + dateFormat.format(sourceStamp);
    $("central-date").textContent = shortDate(state.data.today) + " · Central time";
    label("load-error", "");
    renderLists();
    if (state.detail && !state.saving) refreshDetail(records);
    return records;
  } catch (error) {
    if (current !== state.refreshVersion) return;
    if (error.status === 401) {
      recoverSignIn();
      return;
    }
    state.stale = true;
    if (state.detail) {
      renderContact(state.latest ?? state.detail);
      updateSaveControls();
    }
    renderLists();
    label("load-error", error.message + " Contact actions are paused until a refresh succeeds.");
    if (!state.data) {
      $("snapshot").textContent = "Records unavailable";
      label("queue-empty", "Couldn’t load scheduled follow-ups.");
      label("business-empty", "Couldn’t load businesses.");
    }
  } finally {
    if (current === state.refreshVersion) $("refresh").disabled = false;
  }
}

function renderLists() {
  if (!state.data) return;
  const scoped = state.data.businesses.filter((lead) => state.caller === "all" || typeOf(lead.assignee) === state.caller);
  const grouped = { overdue: [], today: [], upcoming: [] };
  for (const lead of scoped) {
    if (lead.bucket && !state.stale && !notNeeded(lead)) grouped[lead.bucket].push(lead);
  }
  for (const leads of Object.values(grouped)) {
    leads.sort((a, b) => a.follow_up.localeCompare(b.follow_up) || a.name.localeCompare(b.name));
  }
  const dueNow = grouped.overdue.length + grouped.today.length;
  if (!state.bucketChosen) {
    state.bucket = ["overdue", "today", "upcoming"].find((key) => grouped[key].length) ?? "overdue";
  }
  for (const [key, rows] of Object.entries(grouped)) {
    $("count-" + key).textContent = String(rows.length);
    $("count-" + key).parentElement.classList.toggle("has-count", rows.length > 0);
  }
  for (const tab of $("queue-scopes").querySelectorAll("button")) {
    tab.setAttribute("aria-pressed", String(tab.dataset.bucket === state.bucket));
  }
  $("queue-summary").textContent = dueNow
    ? `${dueNow} follow-up${dueNow === 1 ? "" : "s"} due now (overdue or today)`
    : "No follow-ups due now";
  renderRows("queue", grouped[state.bucket], state.queueLimit, "No follow-ups in this view.");

  const query = searchKey($("search").value.trim());
  const digits = phoneDigits(query);
  const matches = scoped.filter((lead) => {
    const text = [lead.name, lead.city, lead.trade, lead.owner, lead.phone, callerName(lead.assignee)].join(" ");
    return searchKey(text).includes(query) ||
      (digits.length >= 3 && !/[a-z]/.test(query) && phoneDigits(lead.phone).includes(digits));
  }).sort((a, b) => a.name.localeCompare(b.name));
  const parked = matches.filter(notNeeded);
  const active = matches.filter((lead) => !notNeeded(lead));
  $("business-count").textContent = `${active.length} ${active.length === 1 ? "business" : "businesses"}`;
  $("clear-search").hidden = !$("search").value;
  renderRows("business", active, state.businessLimit, query
    ? `No businesses match “${$("search").value.trim()}”.` : "No businesses for this caller.");
  $("not-needed").hidden = !parked.length;
  $("not-needed").open = Boolean(query) && parked.length > 0;
  $("not-needed-title").textContent = `Not needed (${parked.length})`;
  $("not-needed-list").replaceChildren(...parked.map((lead) => leadRow(lead, false)));
  calling?.update();
}

function renderRows(name, rows, limit, emptyText) {
  const list = $(name + "-list");
  list.removeAttribute("aria-busy");
  list.replaceChildren(...rows.slice(0, limit).map((lead) => leadRow(lead, name === "queue")));
  label(name + "-empty", rows.length ? "" : emptyText);
  const more = $(name === "queue" ? "more-queue" : "more-business");
  more.hidden = rows.length <= limit;
  more.textContent = name === "queue"
    ? `Show more follow-ups (${rows.length - limit})`
    : `Show more businesses (${rows.length - limit})`;
}

function leadRow(lead, isQueue) {
  const row = element("li", "", "lead-with-actions");
  const button = element("button", "", "lead-row");
  button.type = "button";
  button.dataset.business = lead.id;
  if (state.openId === lead.id) button.setAttribute("aria-current", "true");
  const description = element("span");
  description.append(
    element("span", lead.name, "name"),
    element("span", [lead.city, lead.trade, callerName(lead.assignee)].filter(Boolean).join(" · "), "meta"),
  );
  const arrow = element("span", "›", "arrow");
  arrow.setAttribute("aria-hidden", "true");
  if (isQueue) {
    const when = lead.bucket === "today" ? "Today" : shortDate(lead.follow_up);
    const tone = { overdue: "late", today: "now", upcoming: "soon" }[lead.bucket];
    const flags = element("span", "", "flags");
    flags.append(element("span", when, "flag " + tone));
    const kind = restrictionKey(lead);
    if (kind) flags.append(element("span", restrictions[kind][0], "flag " + (restrictions[kind][2] === "stop" ? "blocked" : "care")));
    button.append(description, flags, arrow);
  } else {
    const kind = restrictionKey(lead);
    const wording = kind ? restrictions[kind][0] : lead.status || "Status unlisted";
    const tone = kind ? (restrictions[kind][2] === "stop" ? "flag blocked" : "flag care") : "flag";
    button.append(description, element("span", wording, tone), arrow);
  }
  const copy = element("button", "", "plain-button cue-row-button");
  copy.type = "button";
  copy.dataset.cue = lead.id;
  const reason = cueBlockReason({ business: lead, state: lead });
  copy.disabled = Boolean(reason);
  copy.title = reason || "Copy for Cue";
  copy.setAttribute("aria-label", `${copy.title} · ${lead.name}`);
  row.append(button, copy);
  return row;
}

function cueBlockReason(detail) {
  const kind = restrictionKey({
    do_not_call: detail.state.do_not_call || detail.business.do_not_call,
    outreach: detail.business.outreach,
  });
  if (blocked(detail)) return `${restrictions[kind][0]}: not copyable`;
  if (notNeeded(detail.business)) return "Not needed: not copyable";
  return state.stale ? "Refresh to copy for Cue" : "";
}

let copyTimeout;
function cueToast(message) {
  clearTimeout(copyTimeout);
  $("cue-toast").textContent = message;
  if (message) copyTimeout = setTimeout(() => { $("cue-toast").textContent = ""; }, 3500);
}

function snapshotDetail(records, id) {
  return Object.hasOwn(records?.details ?? {}, id) ? records.details[id] : null;
}

async function checkContact(id, action) {
  state.checkNote = "";
  if (!id || !state.user || state.contactCheck) return null;
  if (state.saving) {
    state.checkNote = "Wait for the call update to finish, then try again.";
    cueToast(state.checkNote);
    return null;
  }
  state.contactCheck = true;
  const user = state.user;
  const selection = state.detailLoad;
  cueToast("Checking contact permissions…");
  try {
    const records = await refresh();
    if (state.user !== user || state.detailLoad !== selection) return null;
    const detail = snapshotDetail(records, id);
    const reason = detail && cueBlockReason(detail);
    if (!detail || reason) {
      state.checkNote = reason || "Contact could not be verified. Refresh and try again.";
      cueToast(state.checkNote);
      return null;
    }
    return action(detail);
  } finally {
    state.contactCheck = false;
  }
}

async function copyForCue(id) {
  if (state.contactCheck) return;
  const user = state.user;
  const copiedAt = new Date();
  const verifiedCard = checkContact(id, (detail) => {
    const card = buildCueCard(detail, copiedAt);
    if (card && !card.stops.length) return card;
    cueToast(card ? "This business is not copyable." : "This business has details Cue can’t use. Check its name and phone number.");
    return null;
  });
  try {
    // Begin clipboard access in the click handler. The payload waits for the Sheets check.
    if (await copyCueCard(verifiedCard) && state.user === user) cueToast("Copied for Cue");
  } catch {
    if (state.user === user) cueToast("Clipboard access failed. Try Copy for Cue again.");
  }
}

function callBusiness(id, expectedNumber) {
  return checkContact(id, (detail) => {
    const number = telLink(detail.business.phone);
    if (!number || number !== expectedNumber) {
      cueToast("The phone number changed. Review the current number and tap again.");
      return;
    }
    cueToast("");
    dial(number);
  });
}

calling = createCalling({
  $, element, state, link: cueLink, checkContact, buildCueCard, copyCueCard, dial, telLink, toast: cueToast, mayLeave: () => mayLeave(), phoneOnly: options.phoneOnly,
  signIn: () => recoverSignIn(),
});

function setCaller(caller) {
  state.caller = caller;
  state.businessLimit = batch.business;
  state.queueLimit = batch.queue;
  $("mobile-caller").value = caller;
  for (const button of $("caller-buttons").querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.caller === caller));
  }
  renderLists();
}

function mayLeave() {
  if (state.saving) return false;
  if (!state.detail) return true;
  const edits = entriesChanged();
  return !Object.keys(edits).length || window.confirm("Leave this business and discard the unsaved call update?");
}

function entriesChanged() {
  if (!state.detail) return {};
  const edits = {};
  for (const field of fields) {
    const value = form.elements[field].value.trim();
    if (value !== state.detail.state.calls[field]) edits[field] = value;
  }
  const note = form.elements.note.value.trim();
  if (note) edits.note = note;
  for (const field of ["called", "opt_out"]) {
    if (form.elements[field].checked) edits[field] = true;
  }
  return edits;
}

async function openDetail(id) {
  if (state.openId === id && state.detail) {
    $("detail-name").focus();
    return;
  }
  if (!mayLeave()) return;
  const request = ++state.detailLoad;
  cueToast("");
  if (!state.openId) state.pageScroll = window.scrollY;
  state.openId = id;
  state.detail = null;
  state.latest = null;
  state.request = null;
  document.querySelector(".desk").classList.add("has-detail");
  $("close-detail").hidden = false;
  $("detail-body").hidden = true;
  label("detail-error", "");
  label("detail-empty", "Loading business details…");
  renderLists();
  if (activeMobile()) window.scrollTo(0, 0);

  try {
    const detail = await api("/api/businesses/" + encodeURIComponent(id));
    if (state.detailLoad !== request) return;
    displayDetail(detail);
    $("detail-name").focus();
  } catch (error) {
    if (state.detailLoad !== request) return;
    label("detail-empty", "");
    if (error.status === 401) {
      recoverSignIn();
    } else {
      label("detail-error", error.message + " Return to the list and try again.");
    }
  }
}

function closeDetail(force = false) {
  if (force !== true && !mayLeave()) return;
  cueToast("");
  const id = state.openId;
  state.detailLoad += 1;
  state.openId = null;
  state.detail = null;
  state.latest = null;
  state.request = null;
  document.querySelector(".desk").classList.remove("has-detail");
  $("close-detail").hidden = true;
  $("detail-body").hidden = true;
  label("detail-error", "");
  label("detail-empty", "Select a business to see its contact details, preview and call history.");
  renderLists();
  if (activeMobile()) window.scrollTo(0, state.pageScroll);
  const launcher = document.querySelector(`[data-business="${CSS.escape(id)}"]`);
  (launcher ?? $("search")).focus({ preventScroll: true });
}

function safeLink(value, text) {
  if (!value) return null;
  const link = element("a", text);
  link.href = value;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

function renderContact(detail) {
  const { business, state: record } = detail;
  const held = state.stale || blocked(detail);
  const contact = [];
  if (!held) {
    if (business.owner) contact.push(element("span", business.owner));
    if (business.phone) {
      const href = telLink(business.phone);
      if (href) {
        const button = element("button", business.phone, "tel");
        button.type = "button";
        button.setAttribute("aria-label", "Call " + business.phone);
        button.addEventListener("click", () => void callBusiness(business.id, href));
        contact.push(button);
      } else {
        contact.push(element("span", business.phone));
      }
    }
  }
  $("contact").replaceChildren(...contact);
  const { previewUrl, videoUrl } = outreachLinks(detail);
  $("asset-links").replaceChildren(...(held ? [] : [safeLink(previewUrl, "Website preview"), safeLink(videoUrl, "Video preview")].filter(Boolean)));
  const copyReason = cueBlockReason(detail);
  $("cue-copy").disabled = Boolean(copyReason);
  $("cue-copy").textContent = copyReason || "Copy for Cue";
  $("cue-privacy").hidden = Boolean(copyReason);
  const banner = $("restriction");
  const kind = restrictionKey({ do_not_call: record.do_not_call, outreach: business.outreach });
  if (state.stale) {
    banner.replaceChildren(element("strong", "Paused"), document.createTextNode(" Contact information is paused until the list refreshes."));
    banner.className = "restriction care";
    banner.hidden = false;
  } else if (kind) {
    const [name, text, tone] = restrictions[kind];
    banner.replaceChildren(element("strong", name), document.createTextNode(" " + text));
    banner.className = "restriction " + (tone === "stop" ? "stop" : "care");
    banner.hidden = false;
  } else {
    banner.replaceChildren();
    banner.hidden = true;
  }
}

function renderNotes(text) {
  const box = $("source-note");
  const parts = splitNotes(text);
  box.replaceChildren(...(parts.length ? parts : ["No notes in the current sheets."]).map((part) => element("p", part)));
}

function updateSaveControls() {
  const writable = Boolean(state.user?.can_write && state.detail && !state.stale && !blocked(state.latest ?? state.detail));
  form.querySelector('button[type="submit"]').disabled = !writable || Boolean(state.latest);
  for (const field of [...fields, "note"]) form.elements[field].readOnly = !writable;
  for (const field of ["called", "opt_out"]) form.elements[field].disabled = !writable;
}

function refreshDetail(records) {
  const previous = state.detail;
  const current = snapshotDetail(records, state.openId);
  if (!current) throw new Error("This business is no longer on the sheet.");
  if (previous.state.revision !== current.state.revision && Object.keys(entriesChanged()).length) {
    showEditConflict(current);
  } else if (previous.state.revision !== current.state.revision) {
    state.latest = null;
    displayDetail(current);
  } else {
    renderContact(current);
    updateSaveControls();
  }
}

function displayDetail(detail, draft = {}, actor = null) {
  state.detail = detail;
  const business = detail.business;
  const record = detail.state;
  label("detail-empty", "");
  label("detail-error", "");
  label("detail-status", [business.status, callerName(business.assignee)].filter(Boolean).join(" · "));
  label("detail-name", business.name);
  label("detail-subtitle", [business.city, business.trade].filter(Boolean).join(" · "));
  renderContact(detail);
  form.elements.last_call.value = record.calls.last_call;
  for (const field of fields) {
    form.elements[field].value = draft[field] ?? record.calls[field];
  }
  form.elements.note.value = draft.note ?? "";
  for (const field of ["called", "opt_out"]) form.elements[field].checked = Boolean(draft[field]);
  form.elements.actor.value = state.user?.actor ?? actor ?? (typeOf(business.assignee) === "tito" ? "Tito" : "User");
  label("form-message", state.user?.can_write ? "" : "Read-only during setup.");
  showSourceConflicts(record);
  $("edit-conflict").hidden = true;
  updateSaveControls();
  renderHistory(record.history);
  renderNotes(business.notes);
  label("source-site", [business.site_problem, business.reviewer_verdict].filter(Boolean).join(" · "));
  $("detail-body").hidden = false;
}

function showSourceConflicts(record) {
  const descriptions = record.conflicts.map((field) => {
    const value = field === "result" ? record.calls[field] : shortDate(record.calls[field]);
    return `${labels[field]} in the records is ${value || "blank"}`;
  });
  label("upstream-conflict", descriptions.length
    ? `An overlapping edit needs review. Both entries are in the call history. ${descriptions.join(". ")}.` : "");
}

function renderHistory(history) {
  $("history-list").replaceChildren(...history.map((event) => {
    const item = element("li");
    const stamp = stampFormat.format(new Date(event.saved_at));
    item.append(element("strong", callerName(event.actor)), element("p", stamp + " CT", "muted"));
    for (const change of event.changes) {
      const value = change.field === "result" ? change.value : shortDate(change.value);
      item.append(element("p", `${labels[change.field]}: ${value || "Cleared"}`));
    }
    if (event.note) item.append(element("p", event.note));
    return item;
  }));
  $("history-empty").hidden = history.length > 0;
}

function showEditConflict(latest) {
  state.latest = latest;
  const edits = entriesChanged();
  const report = fields.filter((field) => field in edits &&
    state.detail.state.calls[field] !== latest.state.calls[field])
    .map((field) => `${labels[field]} is now ${latest.state.calls[field] || "blank"}`);
  const extra = report.length ? " " + report.join(". ") + "." : "";
  $("conflict-message").textContent = "Someone saved a newer version. Your entries are still in the form." + extra;
  $("edit-conflict").hidden = false;
  label("form-message", "");
  renderContact(latest);
  updateSaveControls();
}

async function save(event) {
  event.preventDefault();
  if (!state.detail || state.saving || state.contactCheck || state.latest || state.stale || !state.user?.can_write || blocked(state.detail)) return;
  const edits = entriesChanged();
  if (!Object.keys(edits).length) {
    label("form-message", "Enter a result, date change, or note to save.");
    return;
  }
  const actor = state.user.actor;
  const payload = { revision: state.detail.state.revision, ...edits };
  const key = JSON.stringify(payload);
  if (state.request?.key !== key) state.request = { key, id: crypto.randomUUID() };
  payload.request_id = state.request.id;
  state.saving = true;
  for (const control of form.elements) control.disabled = true;
  label("form-message", "Saving…");
  try {
    const updated = await api("/api/businesses/" + encodeURIComponent(state.openId), {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
    state.request = null;
    displayDetail(updated, {}, actor);
    label("form-message", updated.state.conflicts.length ? "Saved to call history. Review the overlapping edit above." : "Saved to Google Sheets.");
    await refresh();
  } catch (error) {
    if (error.status === 409 && error.response?.state) showEditConflict(error.response);
    else if (error.status === 401) {
      recoverSignIn();
    }
    else label("form-message", error.message);
  } finally {
    for (const control of form.elements) control.disabled = false;
    updateSaveControls();
    state.saving = false;
  }
}

$("refresh").addEventListener("click", refresh);
$("caller-buttons").addEventListener("click", (event) => {
  const caller = event.target.closest("button")?.dataset.caller;
  if (caller) setCaller(caller);
});
$("mobile-caller").addEventListener("change", (event) => setCaller(event.target.value));
$("queue-scopes").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  state.bucket = button.dataset.bucket;
  state.bucketChosen = true;
  state.queueLimit = batch.queue;
  for (const tab of $("queue-scopes").querySelectorAll("button")) {
    tab.setAttribute("aria-pressed", String(tab === button));
  }
  renderLists();
});
$("search").addEventListener("input", () => { state.businessLimit = batch.business; renderLists(); });
$("search").addEventListener("keydown", (event) => {
  if (event.key === "Escape" && $("search").value) { event.preventDefault(); clearSearch(); }
});
$("clear-search").addEventListener("click", clearSearch);
function clearSearch() {
  $("search").value = "";
  state.businessLimit = batch.business;
  renderLists();
  $("search").focus();
}
$("more-queue").addEventListener("click", () => { state.queueLimit += 20; renderLists(); });
$("more-business").addEventListener("click", () => { state.businessLimit += 30; renderLists(); });
for (const list of [$("queue-list"), $("business-list"), $("not-needed-list")]) {
  list.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (button?.dataset.cue) void copyForCue(button.dataset.cue);
    if (button?.dataset.business) void openDetail(button.dataset.business);
  });
}
$("cue-copy").addEventListener("click", () => void copyForCue(state.openId));
$("close-detail").addEventListener("click", closeDetail);
form.addEventListener("submit", save);
$("rebase").addEventListener("click", () => {
  const latest = state.latest;
  if (!latest) return;
  const edits = entriesChanged();
  const actor = form.elements.actor.value;
  state.latest = null;
  state.request = null;
  displayDetail(latest, edits, actor);
  label("form-message", "Review your entries, then save when ready.");
});
window.addEventListener("beforeunload", (event) => {
  if (Object.keys(entriesChanged()).length || state.reauth || calling?.hasDrafts()) event.preventDefault();
});
function recoverSignIn() {
  const edits = entriesChanged();
  if (state.user && state.detail && (Object.keys(edits).length || state.request)) {
    state.reauth = { identity: state.user.identity, id: state.openId, detail: state.detail, edits, request: state.request };
  }
  const held = calling?.uncopied() ?? 0;
  apiClient.clear();
  showLogin((state.reauth ? "Your draft is still in this tab. Sign in again with the same Google account and Master link."
    : "Your Google session ended. Sign in again.") + (held ? ` Your ${held} call outcome${held === 1 ? " is" : "s are"} still held in this tab.` : ""), { keepOutcomes: true });
}

function showLogin(message = "", { keepOutcomes = false } = {}) {
  cueToast("");
  if (keepOutcomes) calling?.suspend(); else calling?.reset();
  state.refreshVersion++;
  if (state.openId) closeDetail(true);
  state.user = null;
  state.data = null;
  state.stale = false;
  state.detail = null;
  state.bucketChosen = false;
  form.reset();
  $("search").value = "";
  for (const id of ["queue-list", "business-list", "not-needed-list", "history-list", "asset-links", "contact"]) $(id).replaceChildren();
  for (const id of ["detail-name", "detail-status", "detail-subtitle", "source-site"]) label(id, "");
  $("source-note").replaceChildren();
  document.querySelector(".shell").hidden = true;
  $("login").hidden = false;
  $("whoami").hidden = true;
  $("signout").hidden = true;
  $("refresh").hidden = true;
  $("snapshot").textContent = "Signed out";
  label("login-error", message);
  $("scope-notice").hidden = true;
  const remembered = rememberedLink();
  if (remembered && !$("login-form").elements.master.value) $("login-form").elements.master.value = remembered;
  $("login-form").elements.master.focus();
}

function skeleton(list, rows) {
  list.setAttribute("aria-busy", "true");
  list.replaceChildren(...Array.from({ length: rows }, () => {
    const row = element("li", "", "skeleton-row");
    row.setAttribute("aria-hidden", "true");
    row.append(element("span", "", "bar wide"), element("span", "", "bar narrow"));
    return row;
  }));
}

function enter() {
  skeleton($("queue-list"), 3);
  skeleton($("business-list"), 5);
  label("queue-empty", "");
  label("business-empty", "");
  $("login").hidden = true;
  document.querySelector(".shell").hidden = false;
  $("refresh").hidden = false;
  $("refresh").disabled = false;
  const signedIn = Boolean(state.user);
  $("whoami").hidden = !signedIn;
  $("signout").hidden = !signedIn;
  if (signedIn) $("whoami").textContent = "Signed in as " + state.user.display_name;
  form.elements.actor.closest("label").hidden = signedIn;
  for (const key of ["tito", "user"]) {
    const name = callerName(key === "user" ? "User" : "Tito");
    const button = $("caller-buttons").querySelector(`[data-caller="${key}"]`);
    button.lastChild.textContent = name;
    button.querySelector(".initial").textContent = name[0];
    $("mobile-caller").querySelector(`[value="${key}"]`).textContent = name;
  }
}

function refreshWhileVisible() {
  if (state.user && !document.hidden && !$("refresh").disabled && !state.saving && !state.contactCheck) void refresh();
}
window.addEventListener("focus", refreshWhileVisible);
setInterval(refreshWhileVisible, 30_000);

const linkKey = "desk-master-link";
function rememberedLink() {
  // A link like https://desk.example/#sheet=<Google Sheets link or ID> prefills the field and is then removed from the address bar.
  const fromHash = new URLSearchParams(location.hash.slice(1)).get("sheet");
  if (fromHash) {
    history.replaceState(null, "", location.pathname + location.search);
    try { localStorage.setItem(linkKey, fromHash); } catch { /* optional */ }
    return fromHash;
  }
  try { return localStorage.getItem(linkKey) ?? ""; } catch { return ""; }
}

async function attemptSignIn(options = {}) {
  const loginForm = $("login-form");
  const button = loginForm.querySelector(".primary");
  button.disabled = true;
  $("scope-retry").disabled = true;
  label("login-error", "");
  $("scope-notice").hidden = true;
  try {
    const recovery = state.reauth;
    state.user = await apiClient.signIn(loginForm.elements.master.value, recovery?.identity, options);
    calling?.signedIn(state.user.identity);
    try { localStorage.setItem(linkKey, loginForm.elements.master.value.trim()); } catch { /* optional */ }
    const current = recovery && await api("/api/businesses/" + encodeURIComponent(recovery.id));
    enter();
    state.reauth = null;
    if (recovery) {
      const saved = recovery.request && current.state.history.some((item) => item.id === recovery.request.id);
      state.openId = recovery.id;
      document.querySelector(".desk").classList.add("has-detail");
      $("close-detail").hidden = false;
      displayDetail(saved ? current : recovery.detail, saved ? {} : recovery.edits);
      state.request = saved ? null : recovery.request;
      if (!saved && recovery.detail.state.revision !== current.state.revision) showEditConflict(current);
      else label("form-message", saved ? "Your previous save was received." : "Your draft was restored.");
    }
    void refresh();
  } catch (error) {
    if (error.code === "scope") {
      $("scope-message").textContent = error.message;
      $("scope-notice").hidden = false;
    } else {
      label("login-error", error.message);
    }
  } finally {
    button.disabled = false;
    $("scope-retry").disabled = false;
    if (!$("scope-notice").hidden) $("scope-retry").focus();
  }
}
$("login-form").addEventListener("submit", (event) => {
  event.preventDefault();
  void attemptSignIn();
});
$("scope-retry").addEventListener("click", () => void attemptSignIn({ consent: true }));

$("signout").addEventListener("click", async () => {
  if (!mayLeave()) return;
  if (calling.hasDrafts() && !window.confirm(`You have ${calling.uncopied()} outcome${calling.uncopied() === 1 ? "" : "s"} not copied yet. Sign out and lose ${calling.uncopied() === 1 ? "it" : "them"}? Saving is off, so press “Copy my outcomes” first.`)) return;
  showLogin("You’re signed out.");
  await apiClient.signOut();
});
showLogin(apiClient.setupMessage);
}

if (window.top === window.self && !document.documentElement.hasAttribute("data-fixture")) startDesk(createGoogleDesk());
