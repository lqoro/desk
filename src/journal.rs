use crate::{is_no_contact, iso_date, records::Business};
use chrono::DateTime;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

const HEADER: [&str; 9] = [
    "Save ID",
    "Business ID",
    "Logged at",
    "Caller",
    "Previous outcome",
    "Call outcome",
    "Note",
    "Previous follow-up",
    "Next follow-up date",
];

#[derive(Serialize)]
pub struct Calls {
    last_call: String,
    result: String,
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
    id: String,
    saved_at: String,
    actor: String,
    note: String,
    result: Option<(String, String)>,
    follow_up: Option<(String, String)>,
}

pub fn journal_rows(rows: &[Vec<String>]) -> Result<BTreeMap<String, Vec<Event>>, String> {
    if !rows
        .first()
        .is_some_and(|row| row.iter().map(String::as_str).eq(HEADER))
    {
        return Err("The Call Desk Log tab is missing its expected headers.".into());
    }
    let mut by_business = BTreeMap::<String, Vec<Event>>::new();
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
        by_business.entry(cell(1).into()).or_default().push(Event {
            id: cell(0).into(),
            saved_at: cell(2).into(),
            actor: cell(3).into(),
            note: cell(6).into(),
            result: previous(4)?,
            follow_up,
        });
    }
    Ok(by_business)
}

fn parse_change(before: &str, after: &str) -> Result<Option<(String, String)>, String> {
    if before.is_empty() && after.is_empty() {
        return Ok(None);
    }
    let [before]: [String; 1] = serde_json::from_str(before)
        .map_err(|_| "The Call Desk Log contains a malformed edit.".to_string())?;
    Ok(Some((before, after.into())))
}

pub fn apply(lead: &Business, events: Vec<Event>) -> Ledger {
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
        if let Some((previous, next)) = event.result {
            ledger.do_not_call |= is_no_contact(&next);
            apply_change(
                &mut ledger.calls.result,
                &mut ledger.conflicts,
                "result",
                previous,
                next,
                &mut changes,
            );
        }
        if let Some((previous, next)) = event.follow_up {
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
            id: event.id,
            saved_at: event.saved_at,
            actor: event.actor,
            note: event.note,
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
