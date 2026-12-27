use super::{Archive, Compare, Row, Status};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

/// Membership and rule are compared across runs. Native sequence numbers, geometry,
/// explanations and group order cannot identify a finding across runs.
#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct Key<'a> {
    rule: &'a str,
    kind: &'a str,
    objects: Vec<(Option<&'a str>, &'a str, Option<&'a str>)>,
}
fn identity(row: &Row) -> Option<Key<'_>> {
    if !row.objects_complete || row.objects.is_empty() {
        return None;
    }
    let mut objects: Vec<_> = row
        .objects
        .iter()
        .map(|o| (o.sheet.as_deref(), o.id.as_str(), o.object_type.as_deref()))
        .collect();
    objects.sort_unstable();
    if objects.windows(2).any(|pair| pair[0] == pair[1]) {
        return None;
    }
    Some(Key {
        rule: row.rule.as_deref()?,
        kind: row.native_type.as_deref()?,
        objects,
    })
}
impl Status {
    fn name(&self) -> &'static str {
        match self {
            Self::Observed => "observed",
            Self::Appeared => "appeared",
            Self::Persisted => "persisted",
            Self::Disappeared => "disappeared",
            Self::Unknown => "unknown",
        }
    }
}
fn matches(row: &Row, q: &Compare) -> bool {
    q.rule.as_ref().is_none_or(|s| row.rule.as_ref() == Some(s))
        && q.object_id
            .as_ref()
            .is_none_or(|s| row.objects.iter().any(|o| &o.id == s))
        && q.net.as_ref().is_none_or(|s| {
            row.net.as_ref() == Some(s)
                || row.objects.iter().any(|o| {
                    o.net.as_ref() == Some(s) && q.object_id.as_ref().is_none_or(|id| id == &o.id)
                })
        })
}
struct Page<'a> {
    q: &'a Compare,
    counts: BTreeMap<&'static str, usize>,
    total: usize,
    rows: Vec<Value>,
    bytes: usize,
    page_full: bool,
}
impl Page<'_> {
    fn add(
        &mut self,
        status: &'static str,
        reason: &'static str,
        previous: Option<&[&Row]>,
        current: Option<&[&Row]>,
    ) {
        *self.counts.entry(status).or_default() += 1;
        let q = self.q;
        if q.status.as_ref().is_some_and(|s| s.name() != status) {
            return;
        }
        let sample =
            |rows: Option<&[&Row]>| rows.unwrap_or_default().iter().position(|r| matches(r, q));
        let pi = sample(previous);
        let ci = sample(current);
        if (q.rule.is_some() || q.object_id.is_some() || q.net.is_some())
            && pi.is_none()
            && ci.is_none()
        {
            return;
        }
        let index = self.total;
        self.total += 1;
        if index < q.page.offset as usize
            || self.page_full
            || self.rows.len() >= q.page.limit as usize
        {
            return;
        }
        let p = previous.and_then(|rs| rs.get(pi.unwrap_or(0))).copied();
        let c = current.and_then(|rs| rs.get(ci.unwrap_or(0))).copied();
        let result = json!({"status":status,"reason":reason,"previous_count":previous.map(|a|a.len()),
            "current_count":current.map(|a|a.len()),"previous":p,"current":c});
        self.bytes += result.to_string().len();
        if self.bytes > 512 * 1024 && !self.rows.is_empty() {
            self.page_full = true;
            return;
        }
        self.rows.push(result);
    }
}
pub(super) fn report<'a>(
    current: &'a Archive,
    previous: Option<&'a Archive>,
    q: &Compare,
) -> Value {
    #[derive(Default)]
    struct Pair<'a> {
        previous: Vec<&'a Row>,
        current: Vec<&'a Row>,
    }
    let mut keyed: BTreeMap<Key<'a>, Pair<'a>> = BTreeMap::new();
    let mut unresolved = Vec::new();
    let mut uncertain = BTreeSet::new();
    for (is_previous, archive) in previous
        .into_iter()
        .map(|p| (true, p))
        .chain([(false, current)])
    {
        for row in &archive.rows {
            if let Some(k) = identity(row) {
                let pair = keyed.entry(k).or_default();
                if is_previous {
                    pair.previous.push(row);
                } else {
                    pair.current.push(row);
                }
            } else {
                uncertain.insert((row.rule.as_deref(), row.native_type.as_deref()));
                unresolved.push((is_previous, row));
            }
        }
    }
    let complete = current.complete() && previous.is_none_or(Archive::complete);
    let mut page = Page {
        q,
        counts: [
            "observed",
            "appeared",
            "persisted",
            "disappeared",
            "unknown",
        ]
        .into_iter()
        .map(|s| (s, 0))
        .collect(),
        total: 0,
        rows: Vec::new(),
        bytes: 0,
        page_full: false,
    };
    for (k, b) in keyed {
        let ambiguous = [
            (None, None),
            (Some(k.rule), None),
            (None, Some(k.kind)),
            (Some(k.rule), Some(k.kind)),
        ]
        .iter()
        .any(|pair| uncertain.contains(pair));
        let (status, reason) = if !complete {
            ("unknown", "native_check_incomplete")
        } else if b.previous.len() > 1 || b.current.len() > 1 {
            ("unknown", "duplicate_identity")
        } else if ambiguous {
            ("unknown", "unresolved_matching_rule")
        } else if previous.is_none() {
            ("observed", "single_observation")
        } else if b.previous.is_empty() {
            ("appeared", "only_in_current_observation")
        } else if b.current.is_empty() {
            ("disappeared", "only_in_previous_observation")
        } else {
            ("persisted", "same_rule_and_object_set")
        };
        // Absence of an exact signature in a partial report is not a measured zero.
        let p = previous
            .filter(|_| status != "unknown" || !b.previous.is_empty())
            .map(|_| b.previous.as_slice());
        let c = (status != "unknown" || !b.current.is_empty()).then_some(b.current.as_slice());
        page.add(status, reason, p, c);
    }
    for (is_previous, row) in unresolved {
        let one = [row];
        page.add(
            "unknown",
            if complete {
                "identity_unavailable"
            } else {
                "native_check_incomplete"
            },
            is_previous.then_some(&one[..]),
            (!is_previous).then_some(&one[..]),
        );
    }
    if !complete && page.counts["unknown"] == 0 {
        page.add("unknown", "native_check_incomplete", None, None);
    }
    let next = q.page.offset as usize + page.rows.len();
    json!({"summary":page.counts,"total":page.total,"offset":q.page.offset,"next_offset":(next<page.total).then_some(next),"items":page.rows})
}
