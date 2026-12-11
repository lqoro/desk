import initialize, { project } from "./ladder_desk.js";

export const tabs = { master: "Master", tito: "Sheet1", access: "Desk access", dnc: "Do not contact", log: "Call Desk Log" };
const columns = { master: "A:X", tito: "A:AA", access: "A1:B5", dnc: "A:A", log: "A:I" };
const ranges = Object.fromEntries(Object.entries(tabs).map(([key, tab]) => [key, "'" + tab + "'!" + columns[key]]));
const sheetsOrigin = "https://sheets.googleapis.com/v4/spreadsheets";
const userInfo = "https://openidconnect.googleapis.com/v1/userinfo";
const callFields = ["result", "follow_up"];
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

function makeEvent(id, request, before, actor) {
  const validDate = request.follow_up === "" || /^\d{4}-\d{2}-\d{2}$/.test(request.follow_up ?? "");
  if (!/^[0-9a-f-]{36}$/.test(request.request_id ?? "") ||
      !Number.isFinite(Date.parse(request.saved_at)) ||
      request.result?.length > 500 || request.note?.length > 4000 ||
      ("follow_up" in request && !validDate) || ![...callFields, "note"].some((key) => key in request)) {
    throw problem(400, "Enter a valid call outcome, note or follow-up date.");
  }
  const previous = (field) => field in request ? JSON.stringify([before[field]]) : "";
  return [request.request_id, id, request.saved_at, actor, previous("result"),
    request.result ?? "", request.note ?? "", previous("follow_up"), request.follow_up ?? ""];
}

export function appendCall(sheetId, row) {
  return {
    requests: [{ appendCells: {
      sheetId, fields: "userEnteredValue",
      rows: [{ values: row.map((stringValue) => ({ userEnteredValue: { stringValue } })) }],
    } }],
  };
}

export function createDeskClient(fetcher, getAccessToken, canWrite = false) {
  let session;
  let last;
  const load = async (current) => {
    const { masterId, titoId, token } = current;
    const [[master, do_not_contact, events], [tito]] = await Promise.all([
      values(fetcher, masterId, ["master", "dnc", "log"], token),
      values(fetcher, titoId, ["tito"], token),
    ]);
    engine ??= initialize();
    await engine;
    if (session !== current) throw problem(401, "Your Google session ended. Sign in again.");
    try {
      last = JSON.parse(project(JSON.stringify({
        master, tito, do_not_contact, events, today: chicagoDate(), source_updated_at: new Date().toISOString(),
      })));
      return last;
    } catch (error) {
      throw problem(422, typeof error === "string" ? error : "Couldn’t read the spreadsheet data.");
    }
  };

  const save = async (current, id, request) => {
    if (!canWrite) throw problem(403, "This deployment is read-only.");
    const before = getDetail(await load(current), id);
    if (before.state.history.some((item) => item.id === request.request_id)) return before;
    if (before.state.do_not_call) throw problem(409, "This business is on the do-not-contact list.");
    if (request.revision !== before.state.revision) throw problem(409, "This business has a newer update.", before);
    const row = makeEvent(id, request, before.state.calls, current.actor);
    const base = sheetsOrigin + "/" + current.masterId;
    const info = await json(fetcher, base + "?fields=sheets(properties(sheetId,title))", current.token);
    const log = info.sheets?.find((sheet) => sheet.properties?.title === tabs.log)?.properties;
    if (!Number.isInteger(log?.sheetId) || session !== current) throw problem(409, "The call log is unavailable.");
    try {
      await json(fetcher, base + ":batchUpdate", current.token, appendCall(log.sheetId, row));
    } catch (error) {
      if (error.status < 500) throw error;
      const checked = await load(current).catch(() => null);
      if (checked?.details?.[id]?.state.history.some((item) => item.id === request.request_id)) return checked.details[id];
      throw problem(503, "Couldn’t confirm the save. Keep this form open and retry to check the same update.");
    }
    return getDetail(await load(current), id);
  };

  return {
    async signIn(link) {
      const masterId = spreadsheetId(link);
      const token = await getAccessToken();
      const profile = await json(fetcher, userInfo, token);
      const [access] = await values(fetcher, masterId, ["access"], token);
      const user = account(profile, access);
      session = { ...user, masterId, token };
      return { actor: user.actor, display_name: user.display_name, can_write: canWrite };
    },
    clear() {
      const token = session?.token;
      session = undefined;
      last = undefined;
      return token;
    },
    async request(path, options) {
      const current = session;
      if (!current) throw problem(401, "Sign in with Google to open the call desk.");
      if (path === "/api/businesses") {
        const { businesses, today, source_updated_at } = await load(current);
        return { businesses, today, source_updated_at };
      }
      const id = decodeURIComponent(path.slice("/api/businesses/".length));
      if (options?.method === "PUT") return save(current, id, JSON.parse(options.body));
      return getDetail(last ?? await load(current), id);
    },
  };
}

function getDetail(snapshot, id) {
  if (!Object.hasOwn(snapshot.details, id)) throw problem(404, "This business is no longer on the sheet.");
  return snapshot.details[id];
}
