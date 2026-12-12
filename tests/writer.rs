//! Fictional data only. The writer plan is the only thing allowed to touch the journal workbook.
use ladder_desk::{project, writer::{HEADER, JournalTabs, Refusal, Save, authorize_actor, plan}};
use serde_json::{Value, json};

const OWNER: &str = "owner@example.test";
const CALLER: &str = "caller@example.test";
const TABS: JournalTabs = JournalTabs { calls: 11, suppressions: 22 };

fn snapshot(events: Vec<Value>, dnc: Vec<&str>) -> Value {
    let mut log = vec![json!(HEADER)];
    log.extend(events);
    let mut stops = vec![json!(["Phone"])];
    stops.extend(dnc.iter().map(|p| json!([p])));
    json!({
        "today": "2026-12-11", "source_updated_at": "",
        "master": [["ID", "Business", "Phone", "Status", "Next follow-up date"],
            ["m1", "Example Roofing", "(202) 555-0101", "Open", "2026-12-10"],
            ["m2", "Screened Co", "(202) 555-0102", "Do not return", ""]],
        "tito": [["Business", "Phone"], ["Example Fencing", "(202) 555-0103"]],
        "do_not_contact": stops, "events": log,
    })
}

fn revision(snapshot: &Value, id: &str) -> String {
    let out: Value = serde_json::from_str(&project(&snapshot.to_string()).unwrap()).unwrap();
    out["details"][id]["state"]["revision"].as_str().unwrap_or("").to_string()
}

fn save(snapshot: &Value, id: &str, extra: Value) -> Save {
    let mut body = json!({
        "request_id": "11111111-2222-4333-8444-555555555555", "business_id": id,
        "revision": revision(snapshot, id),
    });
    body.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    serde_json::from_value(body).unwrap()
}

fn appended_rows(plan: &Value) -> Vec<(i64, Vec<String>)> {
    plan["requests"].as_array().unwrap().iter().map(|r| {
        let a = &r["appendCells"];
        let cells = a["rows"][0]["values"].as_array().unwrap().iter()
            .map(|c| c["userEnteredValue"]["stringValue"].as_str().unwrap().to_string()).collect();
        (a["sheetId"].as_i64().unwrap(), cells)
    }).collect()
}

#[test]
fn a_call_save_is_one_literal_text_row_on_the_log_tab_only() {
    let snap = snapshot(vec![], vec![]);
    let s = save(&snap, "m1", json!({ "result": "Left voicemail", "note": "=HYPERLINK(\"x\")", "follow_up": "2026-12-15", "called": true }));
    let body = plan(&snap, &s, "Tito", "2026-12-11T15:00:00.000Z", &TABS).unwrap().unwrap();
    let rows = appended_rows(&body);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].0, 11);
    assert_eq!(rows[0].1[3], "Tito");
    assert_eq!(rows[0].1[6], "=HYPERLINK(\"x\")");
    assert_eq!(rows[0].1[11], "2026-12-11");
    for request in body["requests"].as_array().unwrap() {
        assert_eq!(request.as_object().unwrap().keys().collect::<Vec<_>>(), ["appendCells"]);
        assert_eq!(request["appendCells"]["fields"], "userEnteredValue");
        let text = request["appendCells"]["rows"][0]["values"].to_string();
        assert!(!text.contains("formulaValue"));
    }
}

#[test]
fn a_confirmed_opt_out_appends_the_phone_to_both_the_log_and_the_do_not_contact_tab() {
    let snap = snapshot(vec![], vec![]);
    let s = save(&snap, "m1", json!({ "opt_out": true, "note": "Said no thanks" }));
    let rows = appended_rows(&plan(&snap, &s, "User", "2026-12-11T15:00:00.000Z", &TABS).unwrap().unwrap());
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].0, 11);
    assert_eq!(rows[0].1[5], "Do not contact");
    assert_eq!(rows[0].1[9], "2025550101");
    assert_eq!(rows[0].1[10], "Yes");
    assert_eq!((rows[1].0, rows[1].1.clone()), (22, vec!["2025550101".to_string()]));
}

#[test]
fn a_retried_save_is_recognised_and_a_reused_id_with_other_content_is_refused() {
    let first = snapshot(vec![], vec![]);
    let s = save(&first, "m1", json!({ "result": "No answer" }));
    let row = appended_rows(&plan(&first, &s, "User", "2026-12-11T15:00:00.000Z", &TABS).unwrap().unwrap()).remove(0).1;
    let after = snapshot(vec![json!(row)], vec![]);
    let retry = save(&first, "m1", json!({ "result": "No answer" }));
    assert!(plan(&after, &retry, "User", "2026-12-11T15:00:30.000Z", &TABS).unwrap().is_none());
    let reused = save(&first, "m1", json!({ "result": "Booked" }));
    assert_eq!(plan(&after, &reused, "User", "2026-12-11T15:00:30.000Z", &TABS), Err(Refusal::Conflict));
}

#[test]
fn stale_blocked_and_unknown_leads_are_refused() {
    let snap = snapshot(vec![], vec![]);
    let mut stale = save(&snap, "m1", json!({ "result": "No answer" }));
    let stopped = snapshot(vec![], vec!["2025550101"]);
    assert_eq!(plan(&stopped, &stale, "User", "t", &TABS), Err(Refusal::Conflict), "stop added by the other caller");
    let screened = save(&snap, "m2", json!({ "result": "No answer" }));
    assert_eq!(plan(&snap, &screened, "User", "t", &TABS), Err(Refusal::Conflict), "screened lead");
    stale = save(&snap, "missing", json!({ "result": "No answer" }));
    assert_eq!(plan(&snap, &stale, "User", "t", &TABS), Err(Refusal::Conflict), "unknown lead");
}

#[test]
fn a_typed_refusal_needs_the_explicit_opt_out_box() {
    let snap = snapshot(vec![], vec![]);
    let s = save(&snap, "m1", json!({ "result": "Do not contact" }));
    assert_eq!(plan(&snap, &s, "User", "t", &TABS), Err(Refusal::BadInput));
    let empty = save(&snap, "m1", json!({}));
    assert_eq!(plan(&snap, &empty, "User", "t", &TABS), Err(Refusal::BadInput));
    let bad_date = save(&snap, "m1", json!({ "follow_up": "tomorrow" }));
    assert_eq!(plan(&snap, &bad_date, "User", "t", &TABS), Err(Refusal::BadInput));
}

#[test]
fn unknown_fields_cannot_choose_the_caller_or_the_destination() {
    let body = json!({ "request_id": "11111111-2222-4333-8444-555555555555", "business_id": "m1", "revision": "x",
        "note": "n", "actor": "User" });
    assert!(serde_json::from_value::<Save>(body).is_err());
}

#[test]
fn only_the_two_verified_accounts_get_a_caller_label() {
    assert_eq!(authorize_actor("Owner@Example.test", true, OWNER, CALLER), Some("User"));
    assert_eq!(authorize_actor(CALLER, true, OWNER, CALLER), Some("Tito"));
    assert_eq!(authorize_actor(CALLER, false, OWNER, CALLER), None);
    assert_eq!(authorize_actor("someone@example.test", true, OWNER, CALLER), None);
    assert_eq!(authorize_actor(OWNER, true, OWNER, OWNER), None);
}
