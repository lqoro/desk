// Browser test page for the call desk. Fictional businesses, fake Google, no network except the local fake Cue bridge.
import { startDesk } from "./app.js";
import { createDeskClient, tabs } from "./desk.js";
import { createCueLink } from "./handoff.js";

const masterId = "FixtureMaster000000000000";
const titoId = "FixtureTito00000000000000";
const sampleDate = (delta) => new Date(Date.now() + delta * 86400000).toISOString().slice(0, 10);
const master = [
  ["ID", "Business", "Phone", "City", "Trade", "Status", "Result", "Handed to", "Next follow-up date", "Notes"],
  ["demo-1", "Alder House Roofing", "(202) 555-0101", "Example City", "Roofing", "Open", "Callback requested", "Tito", sampleDate(-2), "Fictional business for testing"],
  ["demo-2", "Bluebird Fence Co.", "(202) 555-0102", "Example City", "Fencing", "Open", "", "Tito", sampleDate(0), "Do not send unless a call confirms they are open."],
  ["demo-3", "Juniper Tile Works", "(202) 555-0103", "Example City", "Tile", "Open", "", "Tito", sampleDate(-5), ""],
  ["demo-4", "Northstar Air", "(202) 555-0104", "Example City", "HVAC", "Open", "No answer", "Tito", sampleDate(-1), ""],
  ["demo-5", "Shoreline Concrete", "(202) 555-0105", "Example City", "Concrete", "Hold", "", "Tito", sampleDate(-3), ""],
  ["demo-6", "Maple Paving", "(202) 555-0107", "Example City", "Paving", "Open", "Wrong number", "Tito", sampleDate(-4), ""],
  ["demo-7", "Cedar Gutters", "(202) 555-0108", "Example City", "Gutters", "Open", "", "Tito", sampleDate(6), ""],
  ["demo-8", "Owner Only Painting", "(202) 555-0109", "Example City", "Painting", "Open", "", "User", sampleDate(-9), ""],
  ["demo-9", "Screened Example Roofing", "(202) 555-0110", "Example City", "Roofing", "Open", "Screened out", "Tito", sampleDate(-2), ""],
  ["demo-10", "Dropped Example Fence", "(202) 555-0111", "Example City", "Fencing", "Dropped", "", "Tito", sampleDate(-1), ""],
];
const tito = [["Business", "Phone", "Trade", "City", "Result"]];
const headers = ["Save ID", "Business ID", "Logged at", "Caller", "Previous outcome", "Call outcome", "Note",
  "Previous follow-up", "Next follow-up date"];

async function fakeGoogle(url, request) {
  const target = new URL(url);
  const token = request.headers.Authorization;
  if (target.hostname === "openidconnect.googleapis.com") {
    return Response.json({ email: token.endsWith("owner") ? "owner@example.invalid" : "other@example.invalid", email_verified: true });
  }
  if (!target.pathname.endsWith("/values:batchGet")) {
    return Response.json({ sheets: [{ properties: { sheetId: 17, title: tabs.log } }] });
  }
  const tables = {
    [tabs.master]: master, [tabs.tito]: tito,
    [tabs.access]: [["Setting", "Value"], ["owner_email", "owner@example.invalid"], ["tito_email", "tito@example.invalid"], ["tito_sheet", titoId]],
    [tabs.dnc]: [["Phone"], ["(202) 555-0103"]],
    [tabs.log]: [headers],
  };
  const requested = target.searchParams.getAll("ranges");
  return Response.json({ valueRanges: requested.map((a1) => ({ values: tables[a1.split("'")[1]] })) });
}

// Saves are off (no writer URL), exactly like the live desk.
const desk = createDeskClient(fakeGoogle, async () => "owner", "");
window.__dials = [];
startDesk({ ...desk, signOut: desk.clear, setupMessage: "Fictional records · browser test" }, (number) => window.__dials.push(number), createCueLink(), { phoneOnly: () => new URLSearchParams(location.search).has("phone") });
document.querySelector("[name=master]").value = "https://docs.google.com/spreadsheets/d/" + masterId + "/edit";

// Screenshot helper: ?demo=desk|calling|coach|after|test signs in and walks to that screen. Not used by the live desk.
const demo = new URLSearchParams(location.search).get("demo");
if (demo) {
  const forced = new URLSearchParams(location.search).get("theme");
  if (forced) document.documentElement.setAttribute("data-theme", forced);
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const until = async (test) => { for (let i = 0; i < 100 && !test(); i += 1) await wait(100); };
  (async () => {
    document.querySelector("#login-form button, form button")?.click();
    const start = document.querySelector("#start-calling");
    await until(() => start && !start.disabled);
    if (demo === "desk") return;
    if (demo === "test") { document.querySelector("#test-cue").click(); return; }
    if (demo !== "coach") localStorage.setItem("desk-coach-seen", "1");
    start.click();
    await wait(600);
    if (demo === "coach" || demo === "calling") return;
    document.querySelector("#calling-call").click();
    await wait(2500);
  })();
}
