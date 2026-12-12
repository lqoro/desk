//! One-time owner setup for the restricted writer. Nothing here runs while serving.
//!
//! Tokens live only in the private directory (mode 0600), never in this repository:
//!   oauth-client.json  the Desktop OAuth client JSON downloaded from Google Cloud
//!   write-token.json   refresh token for the `drive.file` scope (journal workbook only)
//!   read-token.json    refresh token for `spreadsheets.readonly` (owner checks from the shell)
use super::{READ_SCOPE, SHEETS, WRITE_SCOPE};
use reqwest::blocking::Client;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{env, fs, io::Read, os::unix::fs::PermissionsExt, path::{Path, PathBuf}, time::Duration};
use tiny_http::{Response, Server};

const AUTH: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN: &str = "https://oauth2.googleapis.com/token";

#[derive(Deserialize)]
struct Installed {
    client_id: String,
    client_secret: String,
}

fn private_dir() -> PathBuf {
    env::var_os("CALL_DESK_PRIVATE_DIR").map(PathBuf::from).unwrap_or_else(|| {
        PathBuf::from(env::var_os("HOME").expect("HOME")).join(".config/ladder-desk")
    })
}

fn fail(message: &str) -> ! {
    eprintln!("{message}");
    std::process::exit(1);
}

fn kind_scope(kind: Option<String>) -> (&'static str, &'static str) {
    match kind.as_deref() {
        Some("read") => ("read", READ_SCOPE),
        Some("write") => ("write", WRITE_SCOPE),
        _ => fail("Choose read or write."),
    }
}

fn client(dir: &Path) -> Installed {
    #[derive(Deserialize)]
    struct File {
        installed: Installed,
    }
    fs::read(dir.join("oauth-client.json")).ok()
        .and_then(|bytes| serde_json::from_slice::<File>(&bytes).ok())
        .map(|file| file.installed)
        .unwrap_or_else(|| fail("Put the Desktop OAuth client JSON at oauth-client.json in the private directory."))
}

fn http() -> Client {
    Client::builder().timeout(Duration::from_secs(20)).redirect(reqwest::redirect::Policy::none())
        .build().expect("HTTPS client")
}

fn base64url(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | (*b as u32) << (16 - 8 * i));
        for i in 0..=chunk.len() {
            out.push(ALPHABET[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
    out
}

fn random() -> String {
    let mut bytes = [0u8; 32];
    fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut bytes)).expect("system randomness");
    base64url(&bytes)
}

fn save_private(path: &Path, value: &Value) {
    fs::write(path, value.to_string()).expect("write private file");
    fs::set_permissions(path, fs::Permissions::from_mode(0o600)).expect("restrict private file");
}

pub fn authorize() {
    let (kind, scope) = kind_scope(env::args().nth(2));
    let dir = private_dir();
    let oauth = client(&dir);
    let server = Server::http("127.0.0.1:0").expect("loopback listener");
    let port = server.server_addr().to_ip().expect("ip listener").port();
    let redirect = format!("http://127.0.0.1:{port}");
    let (verifier, state) = (random(), random());
    let challenge = base64url(&Sha256::digest(verifier.as_bytes()));
    let url = reqwest::Url::parse_with_params(AUTH, &[
        ("client_id", oauth.client_id.as_str()), ("redirect_uri", &redirect), ("response_type", "code"),
        ("scope", scope), ("code_challenge", &challenge), ("code_challenge_method", "S256"),
        ("access_type", "offline"), ("prompt", "consent"), ("state", &state),
    ]).expect("authorization URL");
    println!("Open this address and approve access for the {kind} token:\n{url}");
    let request = server.recv_timeout(Duration::from_secs(600)).ok().flatten()
        .unwrap_or_else(|| fail("Timed out waiting for Google."));
    let callback = reqwest::Url::parse(&format!("{redirect}{}", request.url())).expect("callback URL");
    let query = |name: &str| callback.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned());
    let _ = request.respond(Response::from_string("Done. You can close this tab."));
    if query("state").as_deref() != Some(state.as_str()) {
        fail("Google returned an unexpected state. Nothing was saved.");
    }
    let Some(code) = query("code") else { fail("Google did not approve the request. Nothing was saved.") };
    let tokens: Value = http().post(TOKEN).form(&[
        ("client_id", oauth.client_id.as_str()), ("client_secret", &oauth.client_secret), ("code", &code),
        ("code_verifier", &verifier), ("redirect_uri", &redirect), ("grant_type", "authorization_code"),
    ]).send().and_then(|r| r.json()).unwrap_or_else(|_| fail("Google token exchange failed."));
    let granted = tokens["scope"].as_str().unwrap_or("");
    if !granted.split_whitespace().any(|s| s == scope) || tokens["refresh_token"].as_str().is_none() {
        fail("Google did not grant the requested scope or a refresh token. Nothing was saved.");
    }
    save_private(&dir.join(format!("{kind}-token.json")), &json!({ "refresh_token": tokens["refresh_token"], "scope": scope }));
    println!("Saved the {kind} token with scope: {granted}");
}

pub fn access_token(http: &Client, dir: &Path, kind: &str) -> Result<String, String> {
    let oauth = client(dir);
    let stored: Value = fs::read(dir.join(format!("{kind}-token.json"))).ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok()).ok_or("No saved token. Run authorize first.")?;
    let refresh = stored["refresh_token"].as_str().ok_or("Saved token is incomplete.")?;
    let tokens: Value = http.post(TOKEN).form(&[
        ("client_id", oauth.client_id.as_str()), ("client_secret", &oauth.client_secret),
        ("refresh_token", refresh), ("grant_type", "refresh_token"),
    ]).send().map_err(|_| "Couldn’t reach Google.")?.json().map_err(|_| "Google returned an unreadable answer.")?;
    tokens["access_token"].as_str().map(str::to_owned)
        .ok_or_else(|| "Google refused the saved token. Run authorize again (Testing mode tokens expire after 7 days).".into())
}

/// Prints a short-lived access token for use inside `$(...)`. Never log or paste it.
pub fn token() {
    let (kind, _) = kind_scope(env::args().nth(2));
    match access_token(&http(), &private_dir(), kind) {
        Ok(token) => print!("{token}"),
        Err(message) => fail(&message),
    }
}

/// Creates the journal workbook with only the two tabs the desk may write. Prints its (non-secret) IDs.
pub fn init_journal() {
    let title = env::args().nth(2).unwrap_or_else(|| "Call Desk Journal".into());
    let http = http();
    let token = access_token(&http, &private_dir(), "write").unwrap_or_else(|m| fail(&m));
    let created: Value = http.post(SHEETS).bearer_auth(&token).json(&json!({
        "properties": { "title": title },
        "sheets": [{ "properties": { "title": "Call Desk Log" } }, { "properties": { "title": "Do not contact" } }],
    })).send().and_then(|r| r.json()).unwrap_or_else(|_| fail("Couldn’t create the journal."));
    let Some(id) = created["spreadsheetId"].as_str() else { fail(&format!("Google refused: {}", created["error"]["message"])) };
    let headers = [("'Call Desk Log'!A1", json!([ladder_desk::writer::HEADER])), ("'Do not contact'!A1", json!([["Phone"]]))];
    for (range, values) in headers {
        let url = format!("{SHEETS}/{id}/values/{}?valueInputOption=RAW", range.replace(' ', "%20").replace('\'', "%27"));
        let status = http.put(url).bearer_auth(&token).json(&json!({ "range": range, "values": values }))
            .send().map(|r| r.status().as_u16()).unwrap_or(0);
        if status != 200 {
            fail(&format!("Created {id} but couldn’t write headers ({status})."));
        }
    }
    println!("journal_id={id}");
    for sheet in created["sheets"].as_array().into_iter().flatten() {
        println!("tab {} sheetId={}", sheet["properties"]["title"], sheet["properties"]["sheetId"]);
    }
}

#[cfg(test)]
mod tests {
    use super::base64url;

    #[test]
    fn base64url_matches_rfc_4648_without_padding() {
        assert_eq!(base64url(b"Man"), "TWFu");
        assert_eq!(base64url(b"Ma"), "TWE");
        assert_eq!(base64url(b"M"), "TQ");
        assert_eq!(base64url(&[0xfb, 0xff]), "-_8");
    }
}
