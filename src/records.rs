use crate::{fingerprint, is_no_contact, iso_date, normalize, phone_key};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Default, Serialize)]
pub struct Business {
    pub id: String,
    pub name: String,
    pub owner: String,
    pub phone: String,
    pub trade: String,
    pub city: String,
    pub site_problem: String,
    pub preview_url: String,
    pub video_url: String,
    pub reviewer_verdict: String,
    pub assignee: String,
    pub status: String,
    pub last_call: String,
    pub result: String,
    pub follow_up: String,
    pub notes: String,
    pub do_not_call: bool,
    pub bucket: Option<&'static str>,
}

pub fn source_rows(master: &[Vec<String>], tito: &[Vec<String>]) -> Result<Vec<Business>, String> {
    let mut primary = read(master, true)?;
    let secondary = read(tito, false)?;
    let mut matches = BTreeMap::<String, Vec<usize>>::new();
    for (index, lead) in primary.iter().enumerate() {
        if let Some(key) = matching_key(lead) {
            matches.entry(key).or_default().push(index);
        }
    }
    let mut used = BTreeSet::new();
    for lead in secondary {
        let Some(indices) = matching_key(&lead).and_then(|key| matches.get(&key)) else {
            primary.push(lead);
            continue;
        };
        if indices.len() != 1 || !used.insert(indices[0]) {
            return Err(
                "A Tito row matches more than one business. Check the business names and phones."
                    .into(),
            );
        }
        merge(&mut primary[indices[0]], lead);
    }
    Ok(primary)
}

fn matching_key(lead: &Business) -> Option<String> {
    phone_key(&lead.phone).map(|phone| fingerprint(&(normalize(&lead.name), phone)))
}

fn merge(primary: &mut Business, secondary: Business) {
    if primary.assignee.is_empty() {
        primary.assignee = "Tito".into();
    }
    if primary.result.is_empty() {
        primary.result = secondary.result;
    }
    if primary.last_call.is_empty() {
        primary.last_call = secondary.last_call;
    }
    if primary.follow_up.is_empty() {
        primary.follow_up = secondary.follow_up;
    }
    if primary.preview_url.is_empty() {
        primary.preview_url = secondary.preview_url;
    }
    if primary.video_url.is_empty() {
        primary.video_url = secondary.video_url;
    }
    if !secondary.notes.is_empty() && primary.notes != secondary.notes {
        if !primary.notes.is_empty() {
            primary.notes.push_str("\n\n");
        }
        primary.notes.push_str(&secondary.notes);
    }
    primary.do_not_call |= secondary.do_not_call;
}

fn read(rows: &[Vec<String>], master: bool) -> Result<Vec<Business>, String> {
    let headers = rows
        .first()
        .ok_or("A business tab is missing its header row.")?;
    let columns: BTreeMap<_, _> = headers
        .iter()
        .enumerate()
        .map(|(i, name)| (normalize(name), i))
        .collect();
    let required = if master {
        &["id", "business", "phone"][..]
    } else {
        &["business", "phone"][..]
    };
    if required.iter().any(|column| !columns.contains_key(*column)) {
        return Err("A business tab is missing its ID, Business or Phone column.".into());
    }
    let mut used = BTreeSet::new();
    let mut leads = Vec::new();
    for row in rows.iter().skip(1) {
        let lead = parse_row(row, &columns, master);
        if lead.name.is_empty() && row.iter().all(|cell| cell.trim().is_empty()) {
            continue;
        }
        if lead.name.is_empty() || lead.id.is_empty() || !used.insert(lead.id.clone()) {
            return Err(
                "A business row is missing its name or stable ID, or has a duplicate ID.".into(),
            );
        }
        leads.push(lead);
    }
    Ok(leads)
}

fn parse_row(row: &[String], columns: &BTreeMap<String, usize>, master: bool) -> Business {
    let get = |names: &[&str]| {
        names
            .iter()
            .filter_map(|name| columns.get(*name))
            .filter_map(|index| row.get(*index))
            .map(|value| value.trim())
            .find(|value| !value.is_empty())
            .unwrap_or("")
            .to_string()
    };
    let name = get(&["business"]);
    let phone = get(&["phone"]);
    let status = get(&["status"]);
    let result = get(&["result", "call outcome"]);
    let do_not_call = [&status, &result]
        .into_iter()
        .any(|value| is_no_contact(value));
    let id = if master {
        get(&["id"])
    } else {
        format!(
            "tito-{}",
            fingerprint(&(normalize(&name), phone_key(&phone)))
        )
    };
    let assignee = if master {
        normalize_assignee(get(&["handed to"]))
    } else {
        "Tito".into()
    };
    Business {
        id,
        name,
        phone,
        status,
        result,
        do_not_call,
        assignee,
        owner: get(&["owner first name", "ask for"]),
        trade: get(&["trade", "niche"]),
        city: get(&["city"]),
        site_problem: get(&["site problem", "one site problem"]),
        preview_url: get(&["preview page url", "preview page"]),
        video_url: get(&["video (drive link)", "video file"]),
        reviewer_verdict: get(&["reviewer verdict"]),
        last_call: iso_date(&get(&["last call date"])),
        follow_up: iso_date(&get(&["next follow-up date"])),
        notes: get(&["notes"]),
        bucket: None,
    }
}

fn normalize_assignee(value: String) -> String {
    match normalize(&value).as_str() {
        "you" | "owner" | "user" => "User".into(),
        "tito" => "Tito".into(),
        _ => value,
    }
}
