use ladder_desk::project;
use serde_json::{Value, json};

fn snapshot(master: Value, tito: Value, dnc: Value, events: Value) -> Value {
    let input = json!({
        "today": "2026-12-11", "source_updated_at": "2026-12-11T12:00:00Z",
        "master": master, "tito": tito, "do_not_contact": dnc, "events": events
    });
    serde_json::from_str(&project(&input.to_string()).unwrap()).unwrap()
}

fn test_phone(suffix: u16) -> String {
    format!("{0}-{1}-{suffix:04}", 202, 555)
}

fn master() -> Value {
    json!([
        [
            "ID",
            "Business",
            "Phone",
            "Status",
            "Next follow-up date",
            "Result",
            "Handed to"
        ],
        [
            "lead-a",
            "Example Roofing",
            test_phone(101),
            "Open",
            "12/10/2026",
            "Open",
            ""
        ],
        [
            "lead-b",
            "Example Fencing",
            test_phone(102),
            "Open",
            "2026-12-11",
            "",
            ""
        ]
    ])
}

fn tito() -> Value {
    json!([
        ["Business", "Phone", "Result", "Called? (Y/N)"],
        ["Example Roofing", test_phone(101), "Call attempted", "Y"],
        ["Example HVAC", test_phone(103), "", ""]
    ])
}

fn journal() -> Value {
    json!([[
        "Save ID",
        "Business ID",
        "Logged at",
        "Caller",
        "Previous outcome",
        "Call outcome",
        "Note",
        "Previous follow-up",
        "Next follow-up date"
    ]])
}

#[test]
fn matches_caller_rows_and_hides_opted_out_follow_ups() {
    let model = snapshot(
        master(),
        tito(),
        json!([["Phone"], [test_phone(102)]]),
        journal(),
    );
    let records = model["businesses"].as_array().unwrap();
    assert_eq!(records.len(), 2, "the unmatched caller row (Example HVAC) is not listed");
    assert_eq!(records[0]["assignee"], "Tito");
    assert_eq!(records[0]["bucket"], "overdue");
    assert_eq!(records[1]["do_not_call"], true);
    assert_eq!(records[1]["bucket"], Value::Null);
}

#[test]
fn two_concurrent_saves_keep_both_notes_and_flag_the_overlapping_field() {
    let mut events = journal();
    events.as_array_mut().unwrap().extend([
        json!([
            "one",
            "lead-a",
            "2026-12-11T12:00:00Z",
            "User",
            "[\"Open\"]",
            "Left voicemail",
            "First note",
            "",
            ""
        ]),
        json!([
            "two",
            "lead-a",
            "2026-12-11T12:00:01Z",
            "Tito",
            "[\"Open\"]",
            "Booked",
            "Second note",
            "[\"2026-12-10\"]",
            "2026-12-14"
        ]),
    ]);
    let model = snapshot(master(), tito(), json!([["Phone"]]), events);
    let state = &model["details"]["lead-a"]["state"];
    assert_eq!(state["calls"]["result"], "Left voicemail");
    assert_eq!(state["calls"]["follow_up"], "2026-12-14");
    assert_eq!(state["conflicts"], json!(["result"]));
    assert_eq!(state["history"][0]["note"], "Second note");
    assert_eq!(state["history"][1]["note"], "First note");
}

#[test]
fn opt_out_survives_later_edits_and_retried_save_id_is_deduplicated() {
    let mut events = journal();
    let stop = json!([
        "one",
        "lead-a",
        "2026-12-11T12:00:00Z",
        "User",
        "[\"Open\"]",
        "Do not contact",
        "",
        "",
        ""
    ]);
    events.as_array_mut().unwrap().extend([
        stop.clone(),
        stop,
        json!([
            "two",
            "lead-a",
            "2026-12-11T12:01:00Z",
            "Tito",
            "[\"Do not contact\"]",
            "Called",
            "",
            "",
            ""
        ]),
    ]);
    let model = snapshot(master(), tito(), json!([["Phone"]]), events);
    let state = &model["details"]["lead-a"]["state"];
    assert_eq!(state["do_not_call"], true);
    assert_eq!(state["history"].as_array().unwrap().len(), 2);
    assert_eq!(model["businesses"][0]["bucket"], Value::Null);
}

#[test]
fn a_bad_schema_or_ambiguous_master_id_stops_the_refresh() {
    for master in [
        json!([["Company"]]),
        json!([["ID", "Business", "Phone"], ["x", "A"], ["x", "B"]]),
    ] {
        let input = json!({
            "today": "2026-12-11", "source_updated_at": "", "master": master,
            "tito": tito(), "do_not_contact": [["Phone"]], "events": journal()
        });
        assert!(project(&input.to_string()).is_err());
    }
}
