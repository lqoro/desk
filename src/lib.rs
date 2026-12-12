use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use wasm_bindgen::prelude::*;

mod journal;
mod records;
#[cfg(not(target_arch = "wasm32"))]
pub mod writer;

use journal::{Ledger, apply, journal_rows};
use records::{Business, Outreach, is_wrong_number, source_rows};

#[derive(Deserialize)]
struct Input {
    today: String,
    source_updated_at: String,
    master: Vec<Vec<String>>,
    tito: Vec<Vec<String>>,
    do_not_contact: Vec<Vec<String>>,
    events: Vec<Vec<String>>,
}

#[derive(Serialize)]
struct Desk {
    today: String,
    source_updated_at: String,
    businesses: Vec<Business>,
    details: BTreeMap<String, Detail>,
}

#[derive(Serialize)]
struct Detail {
    business: Business,
    state: Ledger,
}

#[wasm_bindgen]
pub fn project(raw: &str) -> Result<String, String> {
    let input: Input = serde_json::from_str(raw).map_err(|_| "Invalid Sheets response.")?;
    let today = date(&input.today).ok_or("Couldn’t determine today’s date.")?;
    let (mut businesses, caller_stops) = source_rows(&input.master, &input.tito)?;
    let mut blocked = blocked_phones(&input.do_not_contact)?;
    blocked.extend(caller_stops);
    let events = journal_rows(&input.events)?;
    let active_ids: BTreeSet<_> = businesses.iter()
        .flat_map(|business| std::iter::once(&business.id).chain(&business.former_ids))
        .collect();
    let mut phone_counts = BTreeMap::new();
    for business in &businesses {
        if let Some(phone) = phone_key(&business.phone) {
            *phone_counts.entry(phone).or_insert(0) += 1;
        }
    }
    blocked.extend(events.iter().filter(|event| event.opt_out).filter_map(|event| event.phone.clone()));
    let mut details = BTreeMap::new();

    for business in &businesses {
        let phone = phone_key(&business.phone);
        let history = events.iter().filter(|event| {
            let same_id = event.business_id == business.id || business.former_ids.contains(&event.business_id);
            match &event.phone {
                None => same_id,
                Some(event_phone) => phone.as_ref() == Some(event_phone)
                    && (same_id || (!active_ids.contains(&event.business_id)
                        && phone_counts.get(event_phone) == Some(&1))),
            }
        });
        let ledger = apply(business, history);
        if ledger.do_not_call
            && let Some(phone) = phone_key(&business.phone)
        {
            blocked.insert(phone);
        }
        details.insert(
            business.id.clone(),
            Detail {
                business: business.clone(),
                state: ledger,
            },
        );
    }

    for business in &mut businesses {
        let detail = details
            .get_mut(&business.id)
            .ok_or("Incomplete business record.")?;
        business.do_not_call = detail.state.do_not_call
            || phone_key(&business.phone).is_some_and(|phone| blocked.contains(&phone));
        if is_wrong_number(&detail.state.calls.result) {
            business.outreach = Outreach::WrongNumber;
        }
        detail.state.do_not_call = business.do_not_call;
        detail.state.revision = fingerprint(&(&*business, &detail.state));
        detail.business.do_not_call = business.do_not_call;
        detail.business.outreach = business.outreach;
        business.follow_up = detail.state.calls.follow_up.clone();
        business.bucket = follow_up_bucket(business, today);
    }

    serde_json::to_string(&Desk {
        today: input.today,
        source_updated_at: input.source_updated_at,
        businesses,
        details,
    })
    .map_err(|_| "Couldn’t assemble the call desk.".to_string())
}

fn blocked_phones(rows: &[Vec<String>]) -> Result<BTreeSet<String>, String> {
    if rows.first().and_then(|row| row.first()).map(String::as_str) != Some("Phone") {
        return Err("The Do not contact tab must start with a Phone column.".into());
    }
    rows.iter()
        .skip(1)
        .filter_map(|row| row.first())
        .filter(|phone| !phone.trim().is_empty())
        .map(|phone| {
            phone_key(phone).ok_or("The Do not contact tab contains an invalid phone.".into())
        })
        .collect()
}

fn follow_up_bucket(business: &Business, today: NaiveDate) -> Option<&'static str> {
    if business.do_not_call
        || business.outreach.off_queue()
        || matches!(
            normalize(&business.status).as_str(),
            "won" | "lost" | "closed" | "bad fit"
        )
    {
        return None;
    }
    date(&business.follow_up).map(|d| match d.cmp(&today) {
        std::cmp::Ordering::Less => "overdue",
        std::cmp::Ordering::Equal => "today",
        std::cmp::Ordering::Greater => "upcoming",
    })
}

fn date(value: &str) -> Option<NaiveDate> {
    ["%Y-%m-%d", "%m/%d/%Y", "%m/%d/%y"]
        .iter()
        .find_map(|format| NaiveDate::parse_from_str(value.trim(), format).ok())
}

fn iso_date(value: &str) -> String {
    date(value)
        .map(|date| date.format("%Y-%m-%d").to_string())
        .unwrap_or_default()
}

fn normalize(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn is_no_contact(value: &str) -> bool {
    matches!(
        normalize(value).trim_end_matches(['.', '!']),
        "do not contact"
            | "do not call"
            | "don't call"
            | "stop"
            | "not interested"
            | "dnc"
            | "opted out"
            | "opt-out"
            | "opt out"
            | "unsubscribe"
            | "asked to stop"
    )
}

fn phone_key(value: &str) -> Option<String> {
    let digits: String = value.chars().filter(char::is_ascii_digit).collect();
    match digits.len() {
        10 => Some(digits),
        11 if digits.starts_with('1') => Some(digits[1..].into()),
        _ => None,
    }
}

fn fingerprint(value: &impl Serialize) -> String {
    let bytes = serde_json::to_vec(value).expect("the model contains only serializable values");
    format!("{:x}", Sha256::digest(bytes))
}
