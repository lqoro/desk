//! Fictional data only. Phone numbers use the 202-555 test range.
use ladder_desk::project;
use serde_json::{Value, json};

const LOG: [&str; 12] = [
    "Save ID", "Business ID", "Logged at", "Caller", "Previous outcome", "Call outcome", "Note",
    "Previous follow-up", "Next follow-up date", "Phone", "Confirmed opt-out", "Call date (Central)",
];

fn run(master: Value, tito: Value, dnc: &[&str], events: Vec<Value>) -> Value {
    let mut log = vec![json!(LOG)];
    log.extend(events);
    let mut stops = vec![json!(["Phone"])];
    stops.extend(dnc.iter().map(|p| json!([p])));
    let input = json!({
        "today": "2026-12-11", "source_updated_at": "", "master": master, "tito": tito,
        "do_not_contact": stops, "events": log,
    });
    serde_json::from_str(&project(&input.to_string()).unwrap()).unwrap()
}

fn master(rows: Vec<Value>) -> Value {
    let mut all = vec![json!(["ID", "Business", "Phone", "Status", "Result", "Next follow-up date", "Notes"])];
    all.extend(rows);
    json!(all)
}

fn tito(rows: Vec<Value>) -> Value {
    let mut all = vec![json!(["Business", "Phone", "Result", "Notes"])];
    all.extend(rows);
    json!(all)
}

fn by_name<'a>(model: &'a Value, name: &str) -> &'a Value {
    model["businesses"].as_array().unwrap().iter().find(|b| b["name"] == name).unwrap()
}

fn stop_event(id: &str, business: &str, phone: &str) -> Value {
    json!([id, business, "2026-12-11T12:00:00.000Z", "User", "[\"\"]", "Do not contact", "Said no", "", "", phone, "Yes", ""])
}

#[test]
fn a_stop_recorded_for_a_tito_only_lead_survives_the_lead_getting_a_master_id() {
    let tito_id = "tito-1111";
    let before = run(
        master(vec![]),
        tito(vec![json!(["Example Fencing", "(202) 555-0111", "", ""])]),
        &[],
        vec![stop_event("a0000000-0000-4000-8000-000000000001", tito_id, "2025550111")],
    );
    // The lead is not in Master, so the desk does not list it at all.
    assert!(before["businesses"].as_array().unwrap().is_empty(), "a caller-sheet row outside Master is not listed");

    let after = run(
        master(vec![json!(["master-9", "Example Fencing", "(202) 555-0111", "Open", "", "2026-12-10", ""])]),
        tito(vec![json!(["Example Fencing", "(202) 555-0111", "", ""])]),
        &[],
        vec![stop_event("a0000000-0000-4000-8000-000000000001", tito_id, "2025550111")],
    );
    let lead = by_name(&after, "Example Fencing");
    assert_eq!(lead["do_not_call"], true);
    assert_eq!(lead["bucket"], Value::Null, "an old follow-up must not bring the lead back");
    let history = after["details"]["master-9"]["state"]["history"].as_array().unwrap();
    assert_eq!(history.len(), 1, "history follows the phone across the ID change");
}

#[test]
fn a_stop_holds_every_row_that_shares_the_phone_even_with_a_different_name() {
    let model = run(
        master(vec![
            json!(["m1", "Example Roofing", "202-555-0120", "Open", "", "2026-12-10", ""]),
            json!(["m2", "Example Roofing LLC", "(202) 555-0120", "Open", "", "2026-12-10", ""]),
            json!(["m3", "Other Co", "(202) 555-0199", "Open", "", "2026-12-10", ""]),
        ]),
        tito(vec![]),
        &["1 (202) 555-0120"],
        vec![],
    );
    assert_eq!(by_name(&model, "Example Roofing")["do_not_call"], true);
    assert_eq!(by_name(&model, "Example Roofing LLC")["do_not_call"], true);
    assert_eq!(by_name(&model, "Other Co")["do_not_call"], false);
    assert_eq!(by_name(&model, "Other Co")["bucket"], "overdue");
}

#[test]
fn a_stop_logged_while_another_caller_has_the_lead_open_changes_its_revision() {
    let rows = || master(vec![json!(["m1", "Example Roofing", "(202) 555-0130", "Open", "", "2026-12-11", ""])]);
    let open = run(rows(), tito(vec![]), &[], vec![]);
    let stopped = run(rows(), tito(vec![]), &[], vec![stop_event("b0000000-0000-4000-8000-000000000001", "m1", "2025550130")]);
    assert_ne!(open["details"]["m1"]["state"]["revision"], stopped["details"]["m1"]["state"]["revision"]);
    assert_eq!(stopped["details"]["m1"]["state"]["do_not_call"], true);
}

#[test]
fn screening_skips_leave_the_queue_without_becoming_opt_outs() {
    let model = run(
        master(vec![
            json!(["a", "Status Skip", "(202) 555-0140", "Do not return", "", "2026-12-10", ""]),
            json!(["b", "Note Skip", "(202) 555-0141", "New", "", "2026-12-10",
                "Screened out before building (2026-12-02): 1 review."]),
            json!(["c", "Builder Skip", "(202) 555-0142", "New", "", "2026-12-10",
                "Reinstated 2026-12-02 for the new review rule, then skipped by the builder: small jobs."]),
            json!(["d", "Tito Skip", "(202) 555-0143", "New", "", "2026-12-10", ""]),
            json!(["e", "Normal Lead", "(202) 555-0144", "New", "", "2026-12-10", ""]),
        ]),
        tito(vec![json!(["Tito Skip", "(202) 555-0143", "", "Don’t call: screened out before building (has a site)."])]),
        &[],
        vec![],
    );
    for name in ["Status Skip", "Note Skip", "Builder Skip", "Tito Skip"] {
        let lead = by_name(&model, name);
        assert_eq!(lead["outreach"], "screened", "{name}");
        assert_eq!(lead["bucket"], Value::Null, "{name} must be off the queue");
        assert_eq!(lead["do_not_call"], false, "{name} is a skip, not an opt-out");
    }
    assert_eq!(by_name(&model, "Normal Lead")["bucket"], "overdue");
}

#[test]
fn conditional_restrictions_are_enforced_on_both_sheets() {
    let model = run(
        master(vec![
            json!(["a", "Call First Co", "(202) 555-0150", "New", "", "2026-12-10", "Do not send unless a call confirms they are open."]),
            json!(["b", "Not Outreach Co", "(202) 555-0151", "New", "", "2026-12-10", "Not an outreach lead; not published."]),
            json!(["c", "No Send Co", "(202) 555-0152", "New", "", "2026-12-10", "Built but not for sending."]),
            json!(["d", "Max Co", "(202) 555-0153", "New", "", "2026-12-10", ""]),
            json!(["e", "Explicit Hold", "(202) 555-0154", "New", "", "2026-12-10", "Could be a fit later. | HOLD"]),
            json!(["f", "Wrong Number Co", "(202) 555-0155", "New", "Wrong number", "2026-12-10", ""]),
        ]),
        tito(vec![
            json!(["Call First Co", "(202) 555-0150", "", "Call to check they are open; if nobody answers, do not text."]),
            json!(["Max Co", "(202) 555-0153", "", "If nobody answers, don’t text."]),
        ]),
        &[],
        vec![],
    );
    assert_eq!(by_name(&model, "Call First Co")["outreach"], "call_first");
    assert_eq!(by_name(&model, "Max Co")["outreach"], "call_first");
    assert_eq!(by_name(&model, "No Send Co")["outreach"], "no_send");
    assert_eq!(by_name(&model, "Not Outreach Co")["outreach"], "hold");
    assert_eq!(by_name(&model, "Explicit Hold")["outreach"], "hold");
    assert_eq!(by_name(&model, "Wrong Number Co")["outreach"], "wrong_number");
    for name in ["Call First Co", "Max Co", "No Send Co", "Not Outreach Co", "Explicit Hold", "Wrong Number Co"] {
        let business = by_name(&model, name);
        assert_eq!(business["bucket"], Value::Null, "{name} must be off the active queue");
        assert_eq!(business["do_not_call"], false, "{name} is a restriction, not an opt-out");
    }
}

#[test]
fn the_desk_lists_exactly_the_master_rows_however_many_caller_rows_there_are() {
    let model = run(
        master(vec![
            json!(["m1", "Kept One", "(202) 555-0160", "Open", "", "2026-12-10", ""]),
            json!(["m2", "Kept Two", "(202) 555-0161", "Open", "", "2026-12-10", ""]),
        ]),
        tito(vec![
            json!(["Kept One", "(202) 555-0160", "Called", ""]),
            json!(["Moved Out Co", "(202) 555-0162", "", ""]),
            json!(["Another Moved Out", "(202) 555-0163", "", ""]),
        ]),
        &[],
        vec![],
    );
    let names: Vec<_> = model["businesses"].as_array().unwrap().iter().map(|b| b["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["Kept One", "Kept Two"]);
    assert_eq!(by_name(&model, "Kept One")["assignee"], "Tito", "matched rows still pick up the caller sheet");
}

#[test]
fn a_do_not_contact_on_an_unlisted_caller_row_still_blocks_a_master_row_with_the_same_phone() {
    let model = run(
        master(vec![json!(["m1", "Example Roofing", "(202) 555-0101", "Open", "", "2026-12-10", ""])]),
        json!([["Business", "Phone", "Result", "Notes"], ["Example Roofing LLC", "(202) 555-0101", "Do not contact", ""]]),
        &[],
        vec![],
    );
    let lead = by_name(&model, "Example Roofing");
    assert_eq!(lead["do_not_call"], true);
    assert_eq!(lead["bucket"], Value::Null);
    assert_eq!(model["businesses"].as_array().unwrap().len(), 1, "the caller row itself is still not listed");
}
