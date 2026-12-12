import initialize, { project } from "./ladder_desk.js";
import { blocked } from "./contact.js";

export const tabs = { master: "Master", tito: "Sheet1", access: "Desk access", dnc: "Do not contact", log: "Call Desk Log" };
const columns = { master: "A:X", tito: "A:S", access: "A1:B5", dnc: "A:A", log: "A:L" };
const ranges = Object.fromEntries(Object.entries(tabs).map(([key, tab]) => [key, "'" + tab + "'!" + columns[key]]));
const sheetsOrigin = "https://sheets.googleapis.com/v4/spreadsheets";
const userInfo = "https://openidconnect.googleapis.com/v1/userinfo";
let engine;

function problem(status, detail, response = {}) {
  return Object.assign(new Error(detail), { status, response });
}

export function spreadsheetId(value) {
  try {
    const url = new URL(value.trim());
    if (url.origin === "https://docs.google.com") {
      const id = url.pathname.match(/^\/spreadsheets\/d\/([\w-]{20,})(?:\/|$)/)?.[1];
      if (id) return id;
    }
  } catch {
    if (/^[\w-]{20,}$/.test(value)) return value;
  }
  throw problem(400, "Paste a Google Sheets link for the Master spreadsheet.");
}

async function json(fetcher, url, token, body) {
  let response;
  try {
    response = await fetcher(url, {
      method: body ? "POST" : "GET", cache: "no-store", credentials: "omit", redirect: "error",
      headers: { Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw problem(503, "Couldn’t reach Google Sheets. Check your connection and refresh.");
  }
  if (response.ok) return response.json();
  if (response.status === 401) throw problem(401, "Your Google session ended. Sign in again.");
  if (response.status === 403) throw problem(403, "Google refused access. Check the account and spreadsheet permissions.");
  if (response.status === 400 || response.status === 404) throw problem(response.status, "Check the spreadsheet link and required tabs.");
  throw problem(response.status, "Google Sheets couldn’t complete the request. Try again shortly.");
}

function chicagoDate() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const byName = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return [byName.year, byName.month, byName.day].join("-");
}

function valuesRange(id, keys) {
  const query = new URLSearchParams({ valueRenderOption: "FORMATTED_VALUE" });
  for (const key of keys) query.append("ranges", ranges[key]);
  return sheetsOrigin + "/" + id + "/values:batchGet?" + query;
}

async function values(fetcher, id, keys, token) {
  const response = await json(fetcher, valuesRange(id, keys), token);
  if (!Array.isArray(response.valueRanges) || response.valueRanges.length !== keys.length) {
    throw problem(503, "Google returned an incomplete sheet snapshot.");
  }
  return response.valueRanges.map((entry) => (entry.values ?? []).map((row) => row.map(String)));
}

function account(profile, rows) {
  if (rows[0]?.[0] !== "Setting" || rows[0]?.[1] !== "Value") throw problem(400, "The Desk access tab is missing its headers.");
  const config = Object.fromEntries(rows.slice(1));
  const owner = config.owner_email?.trim().toLowerCase();
  const tito = config.tito_email?.trim().toLowerCase();
  const email = profile.email?.trim().toLowerCase();
  if (!owner?.includes("@") || !tito?.includes("@") || owner === tito) {
    throw problem(400, "The Desk access tab must name two different Google accounts.");
  }
  if (profile.email_verified !== true || (email !== owner && email !== tito)) {
    throw problem(403, "This Google account is outside the Call Desk allowlist.");
  }
  return {
    actor: email === owner ? "User" : "Tito",
    display_name: email === owner ? "Owner" : "Tito",
    titoId: spreadsheetId(config.tito_sheet || ""),
  };
}

export function createDeskClient(fetcher, getAccessToken, writerUrl = "") {
  let session;
  let cache;
  const load = async (current) => {
    const { masterId, titoId, token, journalId } = current;
    const [[master, stops, baseEvents, access], [tito], [journalStops, journalEvents]] = await Promise.all([
      values(fetcher, masterId, ["master", "dnc", "log", "access"], token),
      values(fetcher, titoId, ["tito"], token),
      journalId ? values(fetcher, journalId, ["dnc", "log"], token) : [null, null],
    ]);
    engine ??= initialize();
    await engine;
    if (session !== current) throw problem(401, "Your Google session ended. Sign in again.");
    const approved = account(current.profile, access);
    if (approved.actor !== current.actor || approved.titoId !== current.titoId) {
      throw problem(403, "The Desk access settings changed. Sign out and use the approved account and spreadsheet.");
    }
    try {
      if (journalStops && journalStops[0]?.[0] !== "Phone") throw new Error("The writer’s suppression list is unavailable.");
      return JSON.parse(project(JSON.stringify({
        master, tito, do_not_contact: [...stops, ...(journalStops?.slice(1) ?? [])],
        events: journalEvents ? [journalEvents[0], ...baseEvents.slice(1), ...journalEvents.slice(1)] : baseEvents,
        today: chicagoDate(), source_updated_at: new Date().toISOString(),
      })));
    } catch (error) {
      throw problem(422, typeof error === "string" ? error : error.message || "Couldn’t read the spreadsheet data.");
    }
  };

  // One sheet snapshot serves the list and any business opened within `maxAge` ms. Saves always re-read.
  const snapshot = (current, maxAge) => {
    if (maxAge > 0 && cache?.session === current && Date.now() - cache.at <= maxAge) return cache.promise;
    const promise = load(current);
    cache = { session: current, at: Date.now(), promise };
    promise.catch(() => { if (cache?.promise === promise) cache = undefined; });
    return promise;
  };

  const save = async (current, id, request) => {
    if (!current.journalId) throw problem(403, "This deployment is read-only.");
    const before = getDetail(await snapshot(current, 0), id);
    if (before.state.history.some((item) => item.id === request.request_id)) return before;
    if (blocked(before)) {
      throw problem(409, "Outreach is blocked for this business.", before);
    }
    if (request.revision !== before.state.revision) throw problem(409, "This business has a newer update.", before);
    try {
      await json(fetcher, writerUrl, current.token, { ...request, business_id: id });
    } catch (error) {
      if (error.status === 409) {
        throw problem(409, "The call desk changed while this tab was open.", getDetail(await snapshot(current, 0), id));
      }
      if (error.status < 500) throw error;
      const checked = await snapshot(current, 0).catch(() => null);
      if (checked?.details?.[id]?.state.history.some((item) => item.id === request.request_id)) return checked.details[id];
      throw problem(503, "Couldn’t confirm the save. Keep this form open and retry to check the same update.");
    }
    return getDetail(await snapshot(current, 0), id);
  };

  return {
    async signIn(link, expectedIdentity, options = {}) {
      const masterId = spreadsheetId(link);
      const token = await getAccessToken(options);
      const profile = await json(fetcher, userInfo, token);
      const fixed = writerUrl ? await json(fetcher, writerUrl, token) : null;
      if (fixed && fixed.masterId !== masterId) throw problem(403, "Use the approved Master spreadsheet link.");
      const [access] = await values(fetcher, masterId, ["access"], token);
      const user = account(profile, access);
      const identity = JSON.stringify([profile.sub ?? profile.email, masterId, user.titoId]);
      if (expectedIdentity && expectedIdentity !== identity) {
        throw problem(403, "Sign in with the same Google account and Master spreadsheet to recover your draft.");
      }
      if (fixed && fixed.titoId !== user.titoId) throw problem(403, "The linked Tito spreadsheet has changed.");
      const journalId = fixed ? spreadsheetId(fixed.journalId) : null;
      cache = undefined;
      session = { ...user, masterId, token, journalId, profile };
      return { actor: user.actor, display_name: user.display_name, can_write: Boolean(journalId), identity };
    },
    clear() {
      const token = session?.token;
      session = undefined;
      cache = undefined;
      return token;
    },
    async request(path, options) {
      const current = session;
      if (!current) throw problem(401, "Sign in with Google to open the call desk.");
      if (path === "/api/businesses") {
        return snapshot(current, 0);
      }
      const id = decodeURIComponent(path.slice("/api/businesses/".length));
      if (options?.method === "PUT") return save(current, id, JSON.parse(options.body));
      return getDetail(await snapshot(current, 60_000), id);
    },
  };
}

function getDetail(snapshot, id) {
  if (!Object.hasOwn(snapshot.details, id)) throw problem(404, "This business is no longer on the sheet.");
  return snapshot.details[id];
}
