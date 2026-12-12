use chrono::{SecondsFormat, Utc};
use chrono_tz::America::Chicago;
use ladder_desk::writer::{HEADER, JournalTabs, Refusal, Save, authorize_actor, plan};
use reqwest::blocking::Client;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{env, fs, path::Path, time::Duration};
use tiny_http::{Header, Method, Request, Response, Server};

mod admin;

pub(crate) const SHEETS: &str = "https://sheets.googleapis.com/v4/spreadsheets";
pub(crate) const READ_SCOPE: &str = "https://www.googleapis.com/auth/spreadsheets.readonly";
pub(crate) const WRITE_SCOPE: &str = "https://www.googleapis.com/auth/drive.file";
const EMAIL_SCOPE: &str = "https://www.googleapis.com/auth/userinfo.email";
const ENDPOINT: &str = "/call-desk-writer";
const BODY_LIMIT: u64 = 32_768;

type Fault = (u16, &'static str);
const BAD: Fault = (400, "Invalid save. Use the opt-out checkbox for a confirmed stop.");
const UNAUTHENTICATED: Fault = (401, "Sign in again to recover this draft.");
const DENIED: Fault = (403, "This account or request is outside the configured desk.");
const CONFLICT: Fault = (409, "The business changed. Refresh it before saving.");
const UNAVAILABLE: Fault = (503, "The restricted writer or its Google access is unavailable.");

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    origin: String,
    port: u16,
    read_client_id: String,
    write_client_id: String,
    owner_email: String,
    tito_email: String,
    master_id: String,
    tito_id: String,
    journal_id: String,
    private_dir: String,
}

impl Config {
    fn valid(&self) -> bool {
        let origin = reqwest::Url::parse(&self.origin);
        origin.is_ok_and(|u| {
            u.origin().ascii_serialization() == self.origin
                && (u.scheme() == "https" || matches!(u.host_str(), Some("127.0.0.1" | "localhost")))
        }) && self.owner_email.contains('@')
            && self.tito_email.contains('@')
            && !self.owner_email.eq_ignore_ascii_case(&self.tito_email)
            && self.read_client_id != self.write_client_id
            && self.port != 0
            && [self.master_id.as_str(), &self.tito_id, &self.journal_id]
                .iter().all(|id| id.len() >= 20 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b)))
            && self.master_id != self.tito_id
            && self.master_id != self.journal_id
            && self.tito_id != self.journal_id
    }
}

fn main() {
    match env::args().nth(1).as_deref() {
        None | Some("serve") => serve(),
        Some("authorize") => admin::authorize(),
        Some("token") => admin::token(),
        Some("init-journal") => admin::init_journal(),
        _ => {
            eprintln!("Usage: desk-writer [serve | authorize <read|write> | token <read|write> | init-journal]");
            std::process::exit(2);
        }
    }
}

fn serve() {
    let Some(config) = env::var_os("CALL_DESK_WRITER_CONFIG")
        .and_then(|path| fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice::<Config>(&bytes).ok())
        .filter(Config::valid)
    else {
        eprintln!("Set CALL_DESK_WRITER_CONFIG to a valid private writer configuration.");
        std::process::exit(1);
    };
    let http = Client::builder().timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none()).build().expect("HTTPS client");
    let server = Server::http(("127.0.0.1", config.port)).expect("loopback writer");
    for mut request in server.incoming_requests() {
        let (status, body) = match respond(&http, &config, &mut request) {
            Ok(value) => (200, value),
            Err((status, message)) => (status, json!({ "error": message })),
        };
        let response = Response::from_string(body.to_string()).with_status_code(status)
            .with_header(header("Content-Type", "application/json"))
            .with_header(header("Cache-Control", "no-store"))
            .with_header(header("Access-Control-Allow-Origin", &config.origin))
            .with_header(header("Access-Control-Allow-Headers", "Authorization, Content-Type"))
            .with_header(header("Access-Control-Allow-Methods", "GET, POST, OPTIONS"))
            .with_header(header("Vary", "Origin"));
        let _ = request.respond(response);
    }
}

fn header(name: &str, value: &str) -> Header {
    Header::from_bytes(name, value).expect("valid response header")
}

fn respond(http: &Client, config: &Config, request: &mut Request) -> Result<Value, Fault> {
    if request.url() != ENDPOINT {
        return Err((404, "Unknown desk endpoint."));
    }
    if request.headers().iter().find(|h| h.field.equiv("Origin"))
        .is_some_and(|h| h.value.as_str() != config.origin)
    {
        return Err(DENIED);
    }
    if request.method() == &Method::Options {
        return Ok(json!({}));
    }
    let token = request.headers().iter().find(|h| h.field.equiv("Authorization"))
        .and_then(|h| h.value.as_str().strip_prefix("Bearer ")).ok_or(UNAUTHENTICATED)?.to_owned();
    let actor = actor(http, config, &token)?;
    match request.method() {
        Method::Get => Ok(json!({
            "masterId": config.master_id, "titoId": config.tito_id, "journalId": config.journal_id,
        })),
        Method::Post => {
            let mut bytes = Vec::new();
            std::io::Read::read_to_end(&mut std::io::Read::take(request.as_reader(), BODY_LIMIT + 1), &mut bytes)
                .map_err(|_| BAD)?;
            if bytes.len() as u64 > BODY_LIMIT {
                return Err((413, "Save is too large."));
            }
            let save: Save = serde_json::from_slice(&bytes).map_err(|_| BAD)?;
            save_call(http, config, &token, actor, &save)?;
            Ok(json!({ "saved": true }))
        }
        _ => Err((405, "Unsupported desk operation.")),
    }
}

/// Google reports the email permission as both its short name and its URL. Treat them as one,
/// then require exactly the allowed set: nothing missing and nothing extra.
fn scopes_match(granted: &str, allowed: &[&str]) -> bool {
    let normal = |entry: &str| if entry == "email" { EMAIL_SCOPE.to_owned() } else { entry.to_owned() };
    let granted: std::collections::BTreeSet<String> = granted.split_whitespace().map(normal).collect();
    let allowed: std::collections::BTreeSet<String> = allowed.iter().map(|entry| normal(entry)).collect();
    granted == allowed
}

fn verify_token(http: &Client, token: &str, client: &str, allowed: &[&str]) -> Result<(), Fault> {
    let response = http.get("https://www.googleapis.com/oauth2/v3/tokeninfo")
        .query(&[("access_token", token)]).send().map_err(|_| UNAVAILABLE)?;
    if !response.status().is_success() {
        return Err(if response.status().is_server_error() { UNAVAILABLE } else { UNAUTHENTICATED });
    }
    let data: Value = response.json().map_err(|_| UNAVAILABLE)?;
    let granted = data["scope"].as_str().unwrap_or("");
    if data["aud"] != client || !scopes_match(granted, allowed)
    {
        eprintln!("denied: token audience or scopes do not match (audience ok: {}, scopes: {})",
            data["aud"] == client, data["scope"].as_str().unwrap_or(""));
        return Err(DENIED);
    }
    Ok(())
}

fn actor(http: &Client, config: &Config, token: &str) -> Result<&'static str, Fault> {
    verify_token(http, token, &config.read_client_id, &["openid", EMAIL_SCOPE, READ_SCOPE])?;
    let profile = google(http.get("https://openidconnect.googleapis.com/v1/userinfo").bearer_auth(token))?;
    authorize_actor(profile["email"].as_str().unwrap_or(""), profile["email_verified"] == true,
        &config.owner_email, &config.tito_email).ok_or_else(|| {
        eprintln!("denied: account is not the owner or the allowed caller");
        DENIED
    })
}

fn google(request: reqwest::blocking::RequestBuilder) -> Result<Value, Fault> {
    let response = request.send().map_err(|_| UNAVAILABLE)?;
    match response.status().as_u16() {
        200 => response.json().map_err(|_| UNAVAILABLE),
        401 => Err(UNAUTHENTICATED),
        403 => Err(DENIED),
        _ => Err(UNAVAILABLE),
    }
}

fn read(http: &Client, workbook: &str, ranges: &[&str], token: &str) -> Result<Vec<Value>, Fault> {
    let request = ranges.iter().fold(http.get(format!("{SHEETS}/{workbook}/values:batchGet"))
        .bearer_auth(token), |req, range| req.query(&[("ranges", range)]));
    let value = google(request)?;
    let returned = value["valueRanges"].as_array().filter(|v| v.len() == ranges.len()).ok_or(UNAVAILABLE)?;
    Ok(returned.iter().map(|v| v["values"].as_array().map_or(json!([]), |rows| {
        json!(rows.iter().map(|row| row.as_array().map(|cells| cells.iter().map(|cell| {
            cell.as_str().map_or_else(|| cell.to_string(), str::to_owned)
        }).collect::<Vec<_>>()).unwrap_or_default()).collect::<Vec<_>>())
    })).collect())
}

fn combine(older: &Value, newer: &Value, header: &[&str]) -> Result<Value, Fault> {
    let old = older.as_array().ok_or(UNAVAILABLE)?;
    let new = newer.as_array().ok_or(UNAVAILABLE)?;
    let exact = json!(header);
    let legacy = json!(&header[..header.len().min(9)]);
    if (old.first() != Some(&exact) && old.first() != Some(&legacy)) || new.first() != Some(&exact) {
        return Err(UNAVAILABLE);
    }
    Ok(json!(new.iter().take(1).chain(old.iter().skip(1)).chain(new.iter().skip(1)).collect::<Vec<_>>()))
}

fn save_call(http: &Client, config: &Config, caller_token: &str, actor: &str, save: &Save) -> Result<(), Fault> {
    let master = read(http, &config.master_id, &["'Master'!A:X", "'Do not contact'!A:A", "'Call Desk Log'!A:L"], caller_token)?;
    let tito = read(http, &config.tito_id, &["'Sheet1'!A:S"], caller_token)?;
    let journal = read(http, &config.journal_id, &["'Do not contact'!A:A", "'Call Desk Log'!A:L"], caller_token)?;
    let now = chrono::DateTime::<Utc>::from(std::time::SystemTime::now());
    let input = json!({
        "today": now.with_timezone(&Chicago).format("%F").to_string(),
        "source_updated_at": "", "master": master[0], "tito": tito[0],
        "do_not_contact": combine(&master[1], &journal[0], &["Phone"])?,
        "events": combine(&master[2], &journal[1], &HEADER)?,
    });
    let token = admin::access_token(http, Path::new(&config.private_dir), "write").map_err(|_| UNAVAILABLE)?;
    let token = token.as_str();
    let tabs = writer_access(http, config, token)?;
    let timestamp = now.to_rfc3339_opts(SecondsFormat::Millis, true);
    match plan(&input, save, actor, &timestamp, &tabs) {
        Ok(Some(body)) => {
            google(http.post(format!("{SHEETS}/{}:batchUpdate", config.journal_id))
                .bearer_auth(token).json(&body)).map_err(|_| UNAVAILABLE)?;
            Ok(())
        }
        Ok(None) => Ok(()),
        Err(Refusal::BadInput) => Err(BAD),
        Err(Refusal::Conflict) => Err(CONFLICT),
        Err(Refusal::Unavailable) => Err(UNAVAILABLE),
    }
}

fn writer_access(http: &Client, config: &Config, token: &str) -> Result<JournalTabs, Fault> {
    verify_token(http, token, &config.write_client_id, &[WRITE_SCOPE]).map_err(|_| UNAVAILABLE)?;
    for source in [&config.master_id, &config.tito_id] {
        let status = http.get(format!("{SHEETS}/{source}?fields=spreadsheetId")).bearer_auth(token)
            .send().map_err(|_| UNAVAILABLE)?.status().as_u16();
        if !matches!(status, 403 | 404) {
            return Err(UNAVAILABLE);
        }
    }
    let meta = google(http.get(format!("{SHEETS}/{}?fields=sheets(properties(sheetId,title))",
        config.journal_id)).bearer_auth(token)).map_err(|_| UNAVAILABLE)?;
    let sheets = meta["sheets"].as_array().filter(|s| s.len() == 2).ok_or(UNAVAILABLE)?;
    let id = |name: &str| sheets.iter().find(|s| s["properties"]["title"] == name)
        .and_then(|s| s["properties"]["sheetId"].as_i64()).ok_or(UNAVAILABLE);
    Ok(JournalTabs { calls: id("Call Desk Log")?, suppressions: id("Do not contact")? })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn google_short_email_scope_is_accepted_but_extra_scopes_are_not() {
        let allowed = ["openid", EMAIL_SCOPE, READ_SCOPE];
        let sample = format!("email {READ_SCOPE} {EMAIL_SCOPE} openid");
        assert!(scopes_match(&sample, &allowed));
        assert!(scopes_match(&format!("openid {EMAIL_SCOPE} {READ_SCOPE}"), &allowed));
        assert!(!scopes_match(&format!("openid {EMAIL_SCOPE}"), &allowed));
        assert!(!scopes_match(&format!("{sample} https://www.googleapis.com/auth/spreadsheets"), &allowed));
        assert!(!scopes_match("https://www.googleapis.com/auth/drive.file", &allowed));
    }
}
