import { createGoogleDesk } from "./google.js";

export function startDesk(apiClient) {

const $ = (id) => document.getElementById(id);
const form = $("call-form");
const fields = ["result", "follow_up"];
const labels = { last_call: "Last call", result: "Call outcome", follow_up: "Follow-up" };
const batch = { queue: 5, business: 10 };
const state = {
  data: null, caller: "all", bucket: "due", queueLimit: batch.queue, businessLimit: batch.business,
  detail: null, openId: null, latest: null, request: null, saving: false, refreshVersion: 0,
  pageScroll: 0, detailLoad: 0, user: null,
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

async function refresh() {
  const current = ++state.refreshVersion;
  $("refresh").disabled = true;
  try {
    const records = await api("/api/businesses");
    if (current !== state.refreshVersion) return;
    state.data = records;
    const sourceStamp = new Date(state.data.source_updated_at);
    $("snapshot").textContent = "Refreshed " + stampFormat.format(sourceStamp) + " CT";
    $("mobile-snapshot").textContent = "Refreshed " + dateFormat.format(sourceStamp);
    $("central-date").textContent = shortDate(state.data.today) + " · Central time";
    label("load-error", "");
    renderLists();
  } catch (error) {
    if (current !== state.refreshVersion) return;
    if (error.status === 401) {
      showLogin("Your Google session ended. Sign in again.");
      void apiClient.signOut();
      return;
    }
    const prior = state.data ? " Showing the last loaded records." : "";
    label("load-error", error.message + prior);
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
    if (lead.bucket) grouped[lead.bucket].push(lead);
  }
  for (const leads of Object.values(grouped)) {
    leads.sort((a, b) => a.follow_up.localeCompare(b.follow_up) || a.name.localeCompare(b.name));
  }
  grouped.due = [...grouped.overdue, ...grouped.today];
  for (const [key, rows] of Object.entries(grouped)) {
    $("count-" + key).textContent = String(rows.length);
    $("count-" + key).parentElement.classList.toggle("has-count", rows.length > 0);
  }
  $("queue-summary").textContent = grouped.due.length
    ? `${grouped.due.length} follow-up${grouped.due.length === 1 ? "" : "s"} due now`
    : "No follow-ups due now";
  renderRows("queue", grouped[state.bucket], state.queueLimit, "No follow-ups in this view.");

  const query = searchKey($("search").value.trim());
  const digits = phoneDigits(query);
  const matches = scoped.filter((lead) => {
    const text = [lead.name, lead.city, lead.trade, lead.owner, lead.phone, callerName(lead.assignee)].join(" ");
    return searchKey(text).includes(query) ||
      (digits.length >= 3 && !/[a-z]/.test(query) && phoneDigits(lead.phone).includes(digits));
  }).sort((a, b) => a.name.localeCompare(b.name));
  $("business-count").textContent = `${matches.length} ${matches.length === 1 ? "business" : "businesses"}`;
  renderRows("business", matches, state.businessLimit, "No businesses match this view.");
}

function renderRows(name, rows, limit, emptyText) {
  const list = $(name + "-list");
  list.replaceChildren(...rows.slice(0, limit).map((lead) => leadRow(lead, name === "queue")));
  label(name + "-empty", rows.length ? "" : emptyText);
  const more = $(name === "queue" ? "more-queue" : "more-business");
  more.hidden = rows.length <= limit;
  more.textContent = name === "queue"
    ? `Show more follow-ups (${rows.length - limit})`
    : `Show more businesses (${rows.length - limit})`;
}

function leadRow(lead, isQueue) {
  const row = element("li");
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
    button.append(description, element("span", when, "flag " + tone), arrow);
  } else {
    const wording = lead.do_not_call ? "Do not contact" : (lead.status || "Status unlisted");
    button.append(description, element("span", wording, lead.do_not_call ? "flag blocked" : "flag"), arrow);
  }
  row.append(button);
  return row;
}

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
  return edits;
}

async function openDetail(id) {
  if (state.openId === id && state.detail) {
    $("detail-name").focus();
    return;
  }
  if (!mayLeave()) return;
  const request = ++state.detailLoad;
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
      showLogin("Your Google session ended. Sign in again.");
      void apiClient.signOut();
    } else {
      label("detail-error", error.message + " Return to the list and try again.");
    }
  }
}

function closeDetail(force = false) {
  if (force !== true && !mayLeave()) return;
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
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    const link = element("a", text);
    link.href = url.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    return link;
  } catch {
    return null;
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
  $("contact").replaceChildren(...[business.owner, business.phone].filter(Boolean).map((text) => element("span", text)));
  $("asset-links").replaceChildren(...[
    safeLink(business.preview_url, "Website preview"), safeLink(business.video_url, "Video preview"),
  ].filter(Boolean));
  $("dnc-notice").hidden = !record.do_not_call;
  form.elements.last_call.value = record.calls.last_call;
  for (const field of fields) {
    form.elements[field].value = draft[field] ?? record.calls[field];
  }
  form.elements.note.value = draft.note ?? "";
  form.elements.actor.value = state.user?.actor ?? actor ?? (typeOf(business.assignee) === "tito" ? "Tito" : "User");
  label("form-message", state.user?.can_write ? "" : "Read-only during setup.");
  showSourceConflicts(record);
  $("edit-conflict").hidden = true;
  const writable = Boolean(state.user?.can_write) && !record.do_not_call;
  form.querySelector('button[type="submit"]').disabled = !writable;
  for (const field of [...fields, "note"]) form.elements[field].readOnly = !writable;
  renderHistory(record.history);
  label("source-note", business.notes || "No notes in the current sheets.");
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
}

async function save(event) {
  event.preventDefault();
  if (!state.detail || state.saving || state.latest || !state.user?.can_write || state.detail.state.do_not_call) return;
  const edits = entriesChanged();
  if (!Object.keys(edits).length) {
    label("form-message", "Enter a result, date change, or note to save.");
    return;
  }
  const actor = state.user.actor;
  const payload = { actor, revision: state.detail.state.revision, ...edits };
  const key = JSON.stringify(payload);
  if (state.request?.key !== key) state.request = { key, id: crypto.randomUUID(), savedAt: new Date().toISOString() };
  payload.request_id = state.request.id;
  payload.saved_at = state.request.savedAt;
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
    void refresh();
  } catch (error) {
    if (error.status === 409 && error.response.state) showEditConflict(error.response);
    else if (error.status === 401) {
      showLogin("Your Google session ended before the save was confirmed. Sign in and check the call history.");
      void apiClient.signOut();
    }
    else label("form-message", error.message);
  } finally {
    for (const control of form.elements) control.disabled = false;
    form.querySelector('button[type="submit"]').disabled = Boolean(state.latest) || !state.user?.can_write || state.detail?.state.do_not_call;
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
  state.queueLimit = batch.queue;
  for (const tab of $("queue-scopes").querySelectorAll("button")) {
    tab.setAttribute("aria-pressed", String(tab === button));
  }
  renderLists();
});
$("search").addEventListener("input", () => { state.businessLimit = batch.business; renderLists(); });
$("more-queue").addEventListener("click", () => { state.queueLimit += 20; renderLists(); });
$("more-business").addEventListener("click", () => { state.businessLimit += 30; renderLists(); });
for (const list of [$("queue-list"), $("business-list")]) {
  list.addEventListener("click", (event) => {
    const id = event.target.closest("button")?.dataset.business;
    if (id) void openDetail(id);
  });
}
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
  if (Object.keys(entriesChanged()).length) event.preventDefault();
});
function showLogin(message = "") {
  state.refreshVersion++;
  if (state.openId) closeDetail(true);
  state.user = null;
  state.data = null;
  state.detail = null;
  form.reset();
  for (const id of ["queue-list", "business-list", "history-list", "asset-links", "contact"]) $(id).replaceChildren();
  for (const id of ["detail-name", "detail-status", "detail-subtitle", "source-note", "source-site"]) label(id, "");
  document.querySelector(".shell").hidden = true;
  $("login").hidden = false;
  $("whoami").hidden = true;
  $("signout").hidden = true;
  $("refresh").hidden = true;
  $("snapshot").textContent = "Signed out";
  label("login-error", message);
  $("login-form").elements.master.focus();
}

function enter() {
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
  void refresh();
}

$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button");
  button.disabled = true;
  try {
    state.user = await apiClient.signIn(form.elements.master.value);
    enter();
  } catch (error) {
    label("login-error", error.message);
  } finally {
    button.disabled = false;
  }
});

$("signout").addEventListener("click", async () => {
  if (!mayLeave()) return;
  showLogin("You’re signed out.");
  await apiClient.signOut();
});
showLogin(apiClient.setupMessage);
}

if (window.top === window.self && !document.documentElement.hasAttribute("data-fixture")) startDesk(createGoogleDesk());
