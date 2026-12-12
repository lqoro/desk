// Offline check: run the real desk engine over saved CSV copies of the sheets and print what the desk will show.
// Usage: node tools/count-expected.mjs <master.csv> [caller.csv] [do-not-contact.csv]
// Reads the files locally and prints counts only. Never writes, never uploads, keep the CSVs outside the repo.
import { readFileSync } from "node:fs";
import { initSync, project } from "../docs/ladder_desk.js";
import { notNeeded } from "../docs/contact.js";
import { callQueue } from "../docs/calling.js";

function csv(path) {
  if (!path) return [];
  const text = readFileSync(path, "utf8").replace(/^﻿/, "");
  const rows = []; let row = []; let cell = ""; let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim()));
}

const [master, caller, dnc] = process.argv.slice(2);
if (!master) { console.error("usage: node tools/count-expected.mjs <master.csv> [caller.csv] [do-not-contact.csv]"); process.exit(2); }
initSync({ module: readFileSync(new URL("../docs/ladder_desk_bg.wasm", import.meta.url)) });
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
const header = ["Save ID", "Business ID", "Logged at", "Caller", "Previous outcome", "Call outcome", "Note", "Previous follow-up", "Next follow-up date"];
const desk = JSON.parse(project(JSON.stringify({
  master: csv(master), tito: caller ? csv(caller) : [["Business", "Phone"]], do_not_contact: dnc ? csv(dnc) : [["Phone"]],
  events: [header], today, source_updated_at: "",
})));
const all = desk.businesses;
const parked = all.filter(notNeeded);
const listed = all.filter((lead) => !notNeeded(lead));
const due = (list) => list.filter((lead) => ["overdue", "today"].includes(lead.bucket) && !notNeeded(lead));
console.log(JSON.stringify({
  today, masterRows: csv(master).length - 1, businessesFromEngine: all.length,
  businessesList: listed.length, notNeededSection: parked.length,
  followUpsDueNow: due(all).length, upcoming: all.filter((l) => l.bucket === "upcoming" && !notNeeded(l)).length,
  startCalling: callQueue(desk, "all", new Set()).ready.length,
  startCallingTitoOnly: callQueue(desk, "tito", new Set()).ready.length,
}, null, 2));
