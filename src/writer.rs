use crate::{is_no_contact, iso_date, phone_key, project};
use serde::Deserialize;
use serde_json::{Value, json};

pub use crate::journal::HEADER;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Save {
    pub request_id: String,
    pub business_id: String,
    revision: String,
    result: Option<String>,
    follow_up: Option<String>,
    note: Option<String>,
    #[serde(default)]
    opt_out: bool,
    #[serde(default)]
    called: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    BadInput,
    Conflict,
    Unavailable,
}

pub fn authorize_actor(
    email: &str,
    verified: bool,
    owner: &str,
    caller: &str,
) -> Option<&'static str> {
    if !verified || owner == caller {
        return None;
    }
    if email.eq_ignore_ascii_case(owner) {
        Some("User")
    } else if email.eq_ignore_ascii_case(caller) {
        Some("Tito")
    } else {
        None
    }
}

impl Save {
    fn valid(&self) -> bool {
        let id = self.request_id.split('-');
        id.clone().map(str::len).eq([8, 4, 4, 4, 12])
            && id.flat_map(str::bytes).all(|b| b.is_ascii_hexdigit())
            && self.result.as_ref().is_none_or(|v| v.len() <= 500 && (self.opt_out || !is_no_contact(v)))
            && self.note.as_ref().is_none_or(|v| v.len() <= 4000)
            && self.follow_up.as_ref().is_none_or(|v| v.is_empty() || iso_date(v) == *v)
            && (self.result.is_some() || self.follow_up.is_some() || self.note.is_some() || self.opt_out || self.called)
    }

    fn outcome(&self) -> &str {
        if self.opt_out { "Do not contact" } else { self.result.as_deref().unwrap_or("") }
    }
}

pub struct JournalTabs {
    pub calls: i64,
    pub suppressions: i64,
}

pub fn plan(
    snapshot: &Value,
    save: &Save,
    actor: &str,
    timestamp: &str,
    tabs: &JournalTabs,
) -> Result<Option<Value>, Refusal> {
    if !save.valid() {
        return Err(Refusal::BadInput);
    }
    let source_events = snapshot["events"].as_array().ok_or(Refusal::Unavailable)?;
    if let Some(prior) = source_events.iter().find(|row| row[0] == save.request_id) {
        let same_request = prior[1] == save.business_id && prior[3] == actor
            && prior[5].as_str().unwrap_or("") == save.outcome()
            && prior[6].as_str().unwrap_or("") == save.note.as_deref().unwrap_or("")
            && prior[8].as_str().unwrap_or("") == save.follow_up.as_deref().unwrap_or("")
            && (prior[11].as_str().is_some_and(|d| !d.is_empty()) == save.called)
            && (prior[10] == "Yes") == save.opt_out;
        return if same_request { Ok(None) } else { Err(Refusal::Conflict) };
    }
    let detail = current_detail(snapshot, save)?;
    let phone = phone_key(detail["business"]["phone"].as_str().unwrap_or(""));
    if save.opt_out && phone.is_none() {
        return Err(Refusal::BadInput);
    }
    let row = event_row(snapshot, save, &detail, actor, timestamp, phone.as_deref().unwrap_or(""));
    let mut requests = vec![append(tabs.calls, row)];
    if save.opt_out {
        requests.push(append(tabs.suppressions, vec![phone.expect("checked above")]));
    }
    Ok(Some(json!({ "requests": requests })))
}

fn current_detail(snapshot: &Value, save: &Save) -> Result<Value, Refusal> {
    let output = project(&snapshot.to_string()).map_err(|_| Refusal::Unavailable)?;
    let projected: Value = serde_json::from_str(&output).map_err(|_| Refusal::Unavailable)?;
    let detail = &projected["details"][&save.business_id];
    let cannot_contact = detail["state"]["do_not_call"] != false
        || matches!(detail["business"]["outreach"].as_str(), Some("screened" | "hold" | "wrong_number"));
    if cannot_contact || detail["state"]["revision"] != save.revision {
        return Err(Refusal::Conflict);
    }
    Ok(detail.clone())
}

fn event_row(snapshot: &Value, save: &Save, detail: &Value, actor: &str, timestamp: &str, phone: &str) -> Vec<String> {
    let previous = |name, changed| {
        if changed { json!([detail["state"]["calls"][name]]).to_string() } else { String::new() }
    };
    let call_date = if save.called { snapshot["today"].as_str().unwrap_or("") } else { "" };
    vec![
        save.request_id.clone(), save.business_id.clone(), timestamp.into(), actor.into(),
        previous("result", save.opt_out || save.result.is_some()), save.outcome().into(),
        save.note.clone().unwrap_or_default(), previous("follow_up", save.follow_up.is_some()),
        save.follow_up.clone().unwrap_or_default(), phone.into(),
        if save.opt_out { "Yes".into() } else { String::new() }, call_date.into(),
    ]
}

fn append(sheet_id: i64, row: Vec<String>) -> Value {
    let values: Vec<_> = row.into_iter().map(|text| json!({ "userEnteredValue": { "stringValue": text } })).collect();
    json!({ "appendCells": { "sheetId": sheet_id, "fields": "userEnteredValue", "rows": [{ "values": values }] } })
}
