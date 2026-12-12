use crate::{is_no_contact, iso_date, phone_key, records::Business};
use chrono::DateTime;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

pub const HEADER: [&str; 12] = [
    "Save ID",
    "Business ID",
    "Logged at",
    "Caller",
    "Previous outcome",
    "Call outcome",
    "Note",
    "Previous follow-up",
    "Next follow-up date",
    "Phone",
    "Confirmed opt-out",
    "Call date (Central)",
];

#[derive(Serialize)]
pub struct Calls {
    last_call: String,
    pub result: String,
    pub follow_up: String,
}

#[derive(Serialize)]
pub struct Ledger {
    pub revision: String,
    pub do_not_call: bool,
    pub calls: Calls,
    conflicts: BTreeSet<&'static str>,
    history: Vec<History>,
}

#[derive(Serialize)]
struct History {
    id: String,
    saved_at: String,
    call_date: String,
    actor: String,
    note: String,
    changes: Vec<Change>,
}

#[derive(Serialize)]
struct Change {
    field: &'static str,
    value: String,
}

pub struct Event {
    pub business_id: String,
    pub phone: Option<String>,
    pub opt_out: bool,
    id: String,
    saved_at: String,
    actor: String,
    note: String,
    result: Option<(String, String)>,
    follow_up: Option<(String, String)>,
    call_date: String,
}

pub fn journal_rows(rows: &[Vec<String>]) -> Result<Vec<Event>, String> {
    let valid_header = |row: &Vec<String>| {
        matches!(row.len(), 9 | 12) && row.iter().map(String::as_str).eq(HEADER[..row.len()].iter().copied())
    };
    if !rows.first().is_some_and(valid_header) {
        return Err("The Call Desk Log tab is missing its expected headers.".into());
    }
    let mut events = Vec::new();
    let mut seen = BTreeMap::<String, &Vec<String>>::new();
    for row in rows.iter().skip(1) {
        if row.iter().all(|cell| cell.trim().is_empty()) {
            continue;
        }
        let cell = |i: usize| row.get(i).map(String::as_str).unwrap_or("");
        let previous = |i| parse_change(cell(i), cell(i + 1));
        if cell(0).is_empty()
            || cell(1).is_empty()
            || DateTime::parse_from_rfc3339(cell(2)).is_err()
            || !matches!(cell(3), "User" | "Tito")
        {
            return Err("The Call Desk Log contains an incomplete save.".into());
        }
        if let Some(earlier) = seen.insert(cell(0).into(), row) {
            if earlier != row {
                return Err("Two different updates used the same save ID.".into());
            }
            continue;
        }
        let follow_up = previous(7)?;
        if follow_up
            .as_ref()
            .is_some_and(|(_, next)| !next.is_empty() && iso_date(next) != *next)
        {
            return Err("The Call Desk Log contains an invalid follow-up date.".into());
        }
        let phone = phone_key(cell(9));
        let call_date = cell(11);
        if (!cell(9).is_empty() && phone.is_none())
            || !matches!(cell(10), "" | "Yes")
            || (cell(10) == "Yes" && phone.is_none())
            || (!call_date.is_empty() && iso_date(call_date) != call_date)
        {
            return Err("The Call Desk Log contains an invalid phone, opt-out or call date.".into());
        }
        events.push(Event {
            business_id: cell(1).into(),
            phone,
            opt_out: cell(10) == "Yes"
                || (row.len() <= 9 && (is_no_contact(cell(5)) || cell(5).eq_ignore_ascii_case("Do not return"))),
            id: cell(0).into(),
            saved_at: cell(2).into(),
            actor: cell(3).into(),
            note: cell(6).into(),
            result: previous(4)?,
            follow_up,
            call_date: call_date.into(),
        });
    }
    Ok(events)
}

fn parse_change(before: &str, after: &str) -> Result<Option<(String, String)>, String> {
    if before.is_empty() && after.is_empty() {
        return Ok(None);
    }
    let [before]: [String; 1] = serde_json::from_str(before)
        .map_err(|_| "The Call Desk Log contains a malformed edit.".to_string())?;
    Ok(Some((before, after.into())))
}

pub fn apply<'a>(lead: &Business, events: impl Iterator<Item = &'a Event>) -> Ledger {
    let mut ledger = Ledger {
        revision: String::new(),
        do_not_call: lead.do_not_call,
        calls: Calls {
            last_call: lead.last_call.clone(),
            result: lead.result.clone(),
            follow_up: lead.follow_up.clone(),
        },
        conflicts: BTreeSet::new(),
        history: Vec::new(),
    };
    for event in events {
        let mut changes = Vec::new();
        ledger.do_not_call |= event.opt_out;
        if event.call_date > ledger.calls.last_call {
            ledger.calls.last_call.clone_from(&event.call_date);
        }
        if let Some((previous, next)) = event.result.clone() {
            apply_change(
                &mut ledger.calls.result,
                &mut ledger.conflicts,
                "result",
                previous,
                next,
                &mut changes,
            );
        }
        if let Some((previous, next)) = event.follow_up.clone() {
            apply_change(
                &mut ledger.calls.follow_up,
                &mut ledger.conflicts,
                "follow_up",
                previous,
                next,
                &mut changes,
            );
        }
        ledger.history.push(History {
            id: event.id.clone(),
            saved_at: event.saved_at.clone(),
            call_date: event.call_date.clone(),
            actor: event.actor.clone(),
            note: event.note.clone(),
            changes,
        });
    }
    ledger.history.reverse();
    ledger
}

fn apply_change(
    current: &mut String,
    conflicts: &mut BTreeSet<&'static str>,
    field: &'static str,
    previous: String,
    next: String,
    changes: &mut Vec<Change>,
) {
    if previous == *current {
        current.clone_from(&next);
        conflicts.remove(field);
    } else if next != *current {
        conflicts.insert(field);
    }
    changes.push(Change { field, value: next });
}
