import { callQueue, draftsText, makeDraft, outcomeByCode, outcomes, readSuggestion, skipReason, followUpFor } from "./calling.js";
import { problems } from "./handoff.js";
import { restrictionKey, restrictions } from "./contact.js";

const coachSeen = "desk-coach-seen";
const coachSteps = [
  ["Step 1 of 3", "Press Call", "The big Call button sends this business to Cue and starts the phone call."],
  ["Step 2 of 3", "Tap what happened", "When the call ends, tap one button: No answer, Left voicemail, Talked, or Not interested. Cue will suggest one."],
  ["Step 3 of 3", "Press Next", "Next keeps your answer in this tab and shows the next business."],
];
// On a phone the PC-only Cue link makes no sense: Call just dials.
const onPhone = () => navigator.userAgentData?.mobile === true || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

/** Calling mode: one business at a time, a big Call button, one-tap outcomes. Outcomes stay drafts while saving is off. */
export function createCalling({ $, element, state, link, checkContact, buildCueCard, copyCueCard, dial, telLink, toast, mayLeave, phoneOnly = onPhone, signIn = () => {}, now = Date.now, recheckMs = 30_000 }) {
  const mode = {
    active: false, id: null, phase: "ready", cardId: null, chosen: null, armed: null, cueDays: null, suggestion: null,
    date: "", drafts: [], copied: 0, done: new Set(), passed: new Set(), poll: 0, busy: false, coach: -1, cueUp: null, owner: null, checked: 0,
  };

  const today = () => state.data?.today ?? "";
  const lead = () => state.data?.businesses.find((item) => item.id === mode.id) ?? null;
  const show = (id, on) => { $(id).hidden = !on; };

  function problem(key, fixes = {}, detail = "") {
    const info = problems[key] ?? { text: key, fix: ["skip"] };
    $("calling-problem-text").textContent = detail ? `${detail} ${info.text}` : info.text;
    const labels = { open: "Open Cue", copy: "Copy card and call anyway", retry: "Try again", skip: "Skip this business", plain: "Call without Cue", signin: "Sign in" };
    const buttons = info.fix.filter((name) => fixes[name]).map((name) => {
      const button = element("button", labels[name], name === info.fix[0] ? "primary" : "plain-button");
      button.type = "button";
      button.addEventListener("click", fixes[name]);
      return button;
    });
    if (info.fix.includes("copy") && fixes.plain) {
      const plain = element("button", labels.plain, "plain-button");
      plain.type = "button";
      plain.addEventListener("click", fixes.plain);
      buttons.push(plain);
    }
    $("calling-problem-fix").replaceChildren(...buttons);
    show("calling-problem", true);
    buttons[0]?.focus();
  }

  function clearProblem() { show("calling-problem", false); }

  function setCue(text, tone = "") {
    $("cue-status").textContent = text;
    $("cue-status").className = "cue-status " + tone;
  }

  async function checkCue() {
    const answer = await link.hello();
    mode.cueUp = answer.ok;
    if (!mode.active) return;
    setCue(answer.ok ? "✓ Cue is ready" : "Cue isn’t answering yet. Press Call to see your options.", answer.ok ? "ok" : "");
  }

  function renderOutcomes() {
    const buttons = outcomes.map((outcome) => {
      const button = element("button", "", "outcome" + (outcome.small ? " small" : "") + (outcome.stop ? " stop" : ""));
      button.type = "button";
      button.dataset.outcome = outcome.code;
      button.append(element("span", outcome.label, "outcome-label"), element("span", outcome.key, "outcome-key"));
      button.addEventListener("click", () => choose(outcome.code));
      return button;
    });
    $("outcome-buttons").replaceChildren(...buttons);
  }

  function paintOutcomes() {
    for (const button of $("outcome-buttons").children) {
      const code = button.dataset.outcome;
      const chosen = mode.chosen === code;
      const armed = mode.armed === code;
      const suggested = mode.suggestion?.outcome?.code === code;
      button.setAttribute("aria-pressed", String(chosen));
      button.classList.toggle("chosen", chosen);
      button.classList.toggle("armed", armed);
      button.classList.toggle("suggested", suggested && !chosen);
      const label = button.querySelector(".outcome-label");
      const base = outcomeByCode[code].label;
      label.textContent = armed ? `Tap again to confirm: ${base}` : suggested && !chosen ? `${base} · Cue suggests` : base;
    }
    $("calling-next").disabled = !mode.chosen;
    const hint = mode.suggestion?.hint;
    $("calling-cue-hint").textContent = hint
      ? `Cue heard “${hint.label}”. Tap it to confirm.`
      : mode.suggestion?.outcome ? `Cue suggests “${mode.suggestion.outcome.label}”. Tap Next to accept it, or pick another.`
      : mode.phase === "after" && mode.cardId ? "Cue will suggest an outcome when you stop the call in Cue." : "";
  }

  function choose(code) {
    if (mode.phase !== "after") return;
    const outcome = outcomeByCode[code];
    if (outcome.confirm && mode.armed !== code) {
      mode.armed = code;
      mode.chosen = null;
      $("calling-date").disabled = true;
      paintOutcomes();
      return;
    }
    mode.armed = null;
    mode.chosen = code;
    const days = mode.suggestion?.outcome?.code === code ? mode.suggestion.days : null;
    mode.date = followUpFor(outcome, today(), days);
    $("calling-date").value = mode.date;
    $("calling-date").disabled = outcome.days === null;
    paintOutcomes();
    $("calling-next").focus();
  }

  const uncopied = () => mode.drafts.length - mode.copied;

  function paintDrafts() {
    $("calling-copy-drafts").disabled = !mode.drafts.length;
    const left = uncopied();
    $("calling-drafts-note").textContent = left
      ? `Saving is off. You have ${left} outcome${left === 1 ? "" : "s"} not copied yet. Press “Copy my outcomes” before you close this tab.`
      : mode.drafts.length ? `Saving is off. ${mode.drafts.length === 1 ? "Your outcome is" : `All ${mode.drafts.length} outcomes are`} copied.`
        : "Saving is off. Outcomes you pick are held in this tab.";
  }

  function paintCard() {
    paintDrafts();
    const item = lead();
    const { ready } = callQueue(state.data, state.caller, new Set([...mode.done, ...mode.passed]));
    const left = ready.length;
    if (!item) {
      show("calling-card", false);
      show("calling-after", false);
      show("calling-done", true);
      const count = mode.drafts.length;
      $("calling-done-text").textContent = count
        ? `You logged ${count} call${count === 1 ? "" : "s"}. Saving is off, so press “Copy my outcomes” before you close this tab.`
        : "Nothing is due right now. Go back to the desk to look at upcoming follow-ups.";
      $("calling-progress").textContent = "All done";
      return;
    }
    show("calling-done", false);
    show("calling-card", true);
    $("calling-name").textContent = item.name;
    $("calling-meta").textContent = [item.trade, item.city, item.owner && item.owner.split(" ")[0]].filter(Boolean).join(" · ");
    $("calling-phone").textContent = item.phone;
    $("calling-last").textContent = item.result ? `Last time: ${item.result}${item.last_call ? " (" + item.last_call + ")" : ""}` : "First call";
    const kind = restrictionKey(item);
    const note = $("calling-restriction");
    note.hidden = !kind;
    if (kind) {
      note.className = "restriction " + restrictions[kind][2];
      note.replaceChildren(element("strong", restrictions[kind][0]), restrictions[kind][1]);
    }
    $("calling-progress").textContent = `${left} to call${mode.drafts.length ? " · " + mode.drafts.length + " logged" : ""}`;
    const callButton = $("calling-call");
    callButton.disabled = mode.busy;
    callButton.textContent = mode.phase === "after" ? "Call again" : mode.busy ? "Sending to Cue…" : "Call";
    callButton.classList.toggle("again", mode.phase === "after");
    show("calling-after", mode.phase === "after");
    paintOutcomes();
  }

  function stopPolling() {
    mode.poll += 1;
  }

  async function watchCue(cardId) {
    const mine = ++mode.poll;
    while (mode.poll === mine && mode.active) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      if (mode.poll !== mine) return;
      const answer = await link.call(cardId);
      if (mode.poll !== mine) return;
      if (!answer || answer.state === "unknown") continue;
      if (answer.state === "ended") {
        mode.suggestion = readSuggestion(answer.suggestion);
        if (mode.suggestion.outcome && !mode.chosen && !mode.armed) preselect();
        paintOutcomes();
        if (!mode.suggestion.outcome && !mode.suggestion.hint) $("calling-cue-hint").textContent = "Cue has no suggestion. Tap what happened.";
        return;
      }
    }
  }

  function preselect() {
    const outcome = mode.suggestion.outcome;
    mode.chosen = outcome.code;
    mode.date = followUpFor(outcome, today(), mode.suggestion.days);
    $("calling-date").value = mode.date;
    $("calling-date").disabled = outcome.days === null;
  }

  // A web page cannot ask Windows whether a phone app took tel:. If the window never loses focus, say so softly.
  let dialWatch = 0;
  function watchDial(item) {
    const mine = ++dialWatch;
    const hint = $("calling-dial-hint");
    hint.hidden = true;
    if ($("calling-dial-now")) $("calling-dial-now").hidden = true;
    let moved = false;
    const seen = () => { moved = true; };
    window.addEventListener("blur", seen, { once: true });
    document.addEventListener("visibilitychange", seen, { once: true });
    setTimeout(() => {
      window.removeEventListener("blur", seen);
      document.removeEventListener("visibilitychange", seen);
      if (mine !== dialWatch || moved || !mode.active || mode.phase !== "after") return;
      hint.textContent = phoneOnly()
        ? `Nothing seems to have started dialling. Dial ${item.phone} yourself.`
        : `Phone Link didn’t open? Turn on Bluetooth on both devices, pair your phone and allow Calls in Phone Link. In Windows Settings → Apps → Default apps, search for TEL and choose Phone Link. Set a headset as both Output and Input under System → Sound to avoid echo. In Cue, press Start session and check your words appear. If you dial ${item.phone} yourself, pick the outcome below.`;
      hint.hidden = false;
      const dialButton = $("calling-dial-now");
      if (dialButton) dialButton.hidden = false;
    }, 3000);
  }

  function dialLead(item) {
    const number = telLink(item.phone);
    if (number) dial(number);
    watchDial(item);
    mode.phase = "after";
    mode.chosen = null;
    mode.armed = null;
    mode.suggestion = null;
    $("calling-date").value = "";
    $("calling-date").disabled = true;
    paintCard();
    $("outcome-buttons").firstChild?.focus();
  }

  const recheckNeeded = () => now() - mode.checked > recheckMs;

  /** Re-read the sheet and build a fresh card. Shows its own plain message and returns null when the business is no longer callable. */
  async function verify(item) {
    const copiedAt = new Date();
    const retry = () => void pressCall();
    const card = await checkContact(item.id, (detail) => {
      const built = buildCueCard(detail, copiedAt);
      return built && !built.stops.length ? { card: built, detail } : { bad: built ? "stop" : "invalid" };
    });
    if (!mode.active) return null;
    if (!card) {
      if (!state.user) problem("signedout", { signin: () => { clearProblem(); signIn(); } });
      else problem("verify", { retry, skip }, state.checkNote);
      return null;
    }
    if (card.bad) { problem(card.bad, { skip }); return null; }
    mode.checked = now();
    return card;
  }

  /** The card checked earlier, or a fresh one when that check is older than about 30 seconds. Always call this right before dialling. */
  const stillOk = async (item, card) => (recheckNeeded() ? verify(item) : card);

  async function pressCall() {
    const item = lead();
    if (!item || mode.busy) return;
    mode.busy = true;
    clearProblem();
    paintCard();
    try {
      let card = await verify(item);
      if (!card) return;
      if (phoneOnly()) { dialLead(item); return; }
      let sent = await tryHand(card.card);
      if (!sent.ok && sent.reason === "stale") sent = await tryHand({ ...card.card, copiedAt: new Date().toISOString() });
      if (sent.ok) {
        const again = await stillOk(item, card);
        if (!again) { void link.clear(sent.cardId); return; }
        mode.cardId = sent.cardId;
        setCue("✓ Cue has this business", "ok");
        dialLead(item);
        void watchCue(sent.cardId);
        return;
      }
      setCue("Cue didn’t get the card", "bad");
      const fixes = {
        retry: () => void pressCall(), skip,
        open: async () => {
          clearProblem();
          setCue("Opening Cue…");
          const found = await link.start();
          if (found.ok) void pressCall();
          else {
            setCue("Cue still isn’t answering", "bad");
            problem("unreachable", fixes);
            $("calling-problem-text").textContent = "Cue still isn’t answering. Open Cue yourself and press “Turn on desk link” if you see that button. If your browser asked about local network access, choose Allow (lock icon next to the address). Or use the copy button.";
          }
        },
        copy: async () => {
          if (mode.fallback) return;
          mode.fallback = true;
          try {
          clearProblem();
          // The clipboard write starts inside the click. Its content waits for the sheet check, which repeats if the last one is old.
          const verified = stillOk(item, card);
          let copied = false;
          try {
            copied = await copyCueCard(verified.then((checked) => checked?.card ?? null));
          } catch {
            toast("Clipboard access failed.");
            problem("invalid", fixes);
            return;
          }
          const checked = await verified;
          if (!checked) return; // the check showed its own message
          if (!copied) { problem("invalid", fixes); return; }
          toast("Copied. In Cue, press Ctrl+Alt+V.");
          setCue("Card copied. Paste it in Cue with Ctrl+Alt+V.", "");
          dialLead(item);
          } finally { mode.fallback = false; }
        },
        plain: async () => {
          if (mode.fallback) return; // a double tap must not dial twice
          mode.fallback = true;
          try {
            clearProblem();
            const checked = await stillOk(item, card);
            if (!checked) return;
            setCue("Calling without Cue", "");
            dialLead(item);
          } finally { mode.fallback = false; }
        },
      };
      problem(sent.reason, fixes);
    } finally {
      mode.busy = false;
      paintCard();
    }
  }

  /** Second tap if the browser did not let the first one open the phone app. */
  async function dialNow() {
    const item = lead();
    if (!item || mode.phase !== "after" || mode.fallback) return;
    mode.fallback = true;
    try {
      if (recheckNeeded()) {
        const checked = await verify(item);
        if (!checked) return;
      }
      const number = telLink(item.phone);
      if (number) dial(number);
    } finally { mode.fallback = false; }
  }

  async function tryHand(card) {
    const found = await link.hello();
    if (!found.ok) return found;
    return link.send(card);
  }

  function next() {
    if (!mode.chosen || mode.phase !== "after") return;
    const item = lead();
    const outcome = outcomeByCode[mode.chosen];
    const draft = makeDraft(item, outcome, today(), mode.suggestion?.outcome?.code === outcome.code ? mode.suggestion.days : null);
    if (outcome.days !== null && /^\d{4}-\d{2}-\d{2}$/.test($("calling-date").value)) {
      draft.followUp = $("calling-date").value;
      draft.edits.follow_up = draft.followUp;
    }
    mode.drafts.push(draft);
    mode.done.add(item.id);
    if (mode.cardId) void link.clear(mode.cardId);
    advance();
  }

  function skip() {
    const item = lead();
    if (item) mode.passed.add(item.id);
    if (mode.cardId) void link.clear(mode.cardId);
    advance();
  }

  function advance() {
    stopPolling();
    dialWatch += 1;
    $("calling-dial-hint").hidden = true;
    clearProblem();
    mode.phase = "ready";
    mode.cardId = null;
    mode.chosen = null;
    mode.armed = null;
    mode.suggestion = null;
    const { ready } = callQueue(state.data, state.caller, new Set([...mode.done, ...mode.passed]));
    mode.id = ready[0]?.id ?? null;
    setCue(mode.cueUp ? "✓ Cue is ready" : "");
    paintCard();
    if (mode.id) $("calling-call").focus();
    else $("calling-copy-drafts").focus();
  }

  function begin() {
    if (!state.data || state.stale) { toast("Refresh the desk first."); return; }
    if (!mayLeave()) return;
    const { ready } = callQueue(state.data, state.caller, mode.done);
    mode.active = true;
    mode.owner = state.user?.identity ?? null;
    show("phone-note", phoneOnly());
    $("cue-status").hidden = phoneOnly();
    mode.passed = new Set();
    mode.phase = "ready";
    mode.id = ready[0]?.id ?? null;
    document.querySelector(".desk").hidden = true;
    show("calling", true);
    renderOutcomes();
    clearProblem();
    paintCard();
    if (!phoneOnly()) void checkCue();
    if (!localStorageGet(coachSeen)) coach(0);
    else if (mode.id) $("calling-call").focus();
    else $("calling-copy-drafts").focus();
  }

  function exit() {
    if (mode.phase === "after" && !window.confirm("You haven’t picked an outcome for this call. Leave anyway?")) return;
    stopPolling();
    if (mode.cardId) void link.clear(mode.cardId);
    mode.active = false;
    mode.phase = "ready";
    mode.cardId = null;
    show("calling", false);
    show("coach", false);
    document.querySelector(".desk").hidden = false;
  }

  function localStorageGet(key) { try { return localStorage.getItem(key); } catch { return "x"; } }
  function localStorageSet(key) { try { localStorage.setItem(key, "1"); } catch { /* optional */ } }

  function coach(step) {
    if (step >= coachSteps.length) {
      localStorageSet(coachSeen);
      show("coach", false);
      mode.coach = -1;
      $("calling-call").focus();
      return;
    }
    mode.coach = step;
    const [label, title, text] = coachSteps[step];
    $("coach-step").textContent = label;
    $("coach-title").textContent = title;
    $("coach-text").textContent = text;
    $("coach-next").textContent = step === coachSteps.length - 1 ? "Got it" : "Next";
    $("coach").dataset.step = String(step);
    show("coach", true);
    $("coach-next").focus();
  }

  async function copyDrafts() {
    const text = draftsText(mode.drafts);
    const count = mode.drafts.length;
    try {
      await navigator.clipboard.writeText(text);
      mode.copied = count;
      paintDrafts();
      toast("Copied your outcomes. Paste them into the sheet or send them to the owner.");
    } catch {
      toast("Clipboard access failed. Try again.");
    }
  }

  async function testCue() {
    const box = $("cue-test");
    box.hidden = false;
    $("cue-test-text").textContent = "Testing Cue…";
    $("cue-test-text").className = "";
    $("cue-test-fix").replaceChildren();
    $("test-cue").disabled = true;
    try {
      const result = await link.test();
      if (result.ok) {
        $("cue-test-text").textContent = "✓ Cue received the test card. You’re all set.";
        $("cue-test-text").className = "ok";
        return;
      }
      $("cue-test-text").textContent = (problems[result.reason] ?? problems.unreachable).text;
      $("cue-test-text").className = "bad";
      const buttons = [];
      if ((problems[result.reason] ?? problems.unreachable).fix.includes("open")) {
        const open = element("button", "Open Cue", "primary");
        open.type = "button";
        open.addEventListener("click", async () => { await link.start(); void testCue(); });
        buttons.push(open);
      }
      const retry = element("button", "Test again", "plain-button");
      retry.type = "button";
      retry.addEventListener("click", () => void testCue());
      buttons.push(retry);
      $("cue-test-fix").replaceChildren(...buttons);
    } finally {
      $("test-cue").disabled = false;
    }
  }

  document.addEventListener("keydown", (event) => {
    if (!mode.active || event.ctrlKey || event.metaKey || event.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) return;
    const key = event.key.toLowerCase();
    if (key === "c" && mode.phase === "ready") { event.preventDefault(); void pressCall(); }
    else if (key === "n") { event.preventDefault(); next(); }
    else if (key === "s") { event.preventDefault(); skip(); }
    else if (key === "escape" && mode.coach >= 0) coach(coachSteps.length);
    else {
      const outcome = outcomes.find((item) => item.key === key);
      if (outcome && mode.phase === "after") { event.preventDefault(); choose(outcome.code); }
    }
  });
  $("start-calling").addEventListener("click", begin);
  $("calling-exit").addEventListener("click", exit);
  $("calling-call").addEventListener("click", () => void pressCall());
  $("calling-next").addEventListener("click", next);
  $("calling-skip").addEventListener("click", skip);
  $("calling-copy-drafts").addEventListener("click", () => void copyDrafts());
  $("calling-date").addEventListener("change", (event) => { mode.date = event.target.value; });
  $("coach-next").addEventListener("click", () => coach(mode.coach + 1));
  $("coach-skip").addEventListener("click", () => coach(coachSteps.length));
  $("test-cue").addEventListener("click", () => void testCue());
  $("calling-dial-now")?.addEventListener("click", () => void dialNow());

  return {
    /** Called after each refresh of the sheet data. */
    update() {
      const { ready, skipped } = state.data ? callQueue(state.data, state.caller, new Set([...mode.done])) : { ready: [], skipped: [] };
      $("start-calling").disabled = !state.data || state.stale;
      $("test-cue").hidden = phoneOnly();
      $("start-calling").textContent = ready.length ? `Start calling (${ready.length})` : "Start calling";
      $("start-calling").title = skipped.length ? `${skipped.length} off-limits or without a usable phone are skipped` : "";
      if (mode.active && mode.phase === "ready") {
        if (!lead() || skipReason(lead())) advance();
      }
    },
    reset() {
      stopPolling();
      mode.active = false;
      mode.drafts = [];
      mode.copied = 0;
      mode.done = new Set();
      mode.passed = new Set();
      mode.phase = "ready";
      mode.cardId = null;
      show("calling", false);
      show("coach", false);
      document.querySelector(".desk").hidden = false;
    },
    /** The Google session ended: hide Calling mode but keep the outcomes held in this tab. */
    suspend() {
      stopPolling();
      if (mode.cardId) void link.clear(mode.cardId);
      mode.active = false;
      mode.phase = "ready";
      mode.cardId = null;
      mode.chosen = null;
      mode.armed = null;
      mode.suggestion = null;
      show("calling", false);
      show("coach", false);
      document.querySelector(".desk").hidden = false;
    },
    /** After a sign-in: held outcomes stay only for the same Google account and sheet. */
    signedIn(identity) {
      if (mode.drafts.length && mode.owner && identity !== mode.owner) {
        const lost = uncopied();
        this.reset();
        if (lost) toast(`Signed in as someone else: ${lost} held outcome${lost === 1 ? " was" : "s were"} cleared.`);
      }
      else if (!mode.drafts.length) this.reset();
    },
    uncopied,
    hasDrafts: () => uncopied() > 0,
  };
}
