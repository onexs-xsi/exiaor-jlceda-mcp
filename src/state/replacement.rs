//! Post-interruption observations for native replacement. The host can rebuild
//! both the placed object and its local pin IDs. A part number alone is never
//! an address, and a matching observation is not a new execution receipt.
use serde_json::{Value, json};

use super::observations::Page;
use crate::{
    editor::{self, Info, Target},
    outputs::sha256,
};

const OBSERVE: &str = concat!(
    include_str!("../editor/desktop.js"),
    "\n",
    include_str!("../editor/page.js"),
    "\n",
    include_str!("../editor/source_guard.js"),
    "\n",
    include_str!("../editor/drawing.js"),
    "\n",
    include_str!("../editor/connected.js"),
    "\n",
    include_str!("../editor/replace_part.js"),
    "\n",
    include_str!("../editor/recheck_part.js")
);

const HASHES: [&str; 11] = [
    "uid",
    "designator",
    "before_part",
    "target_part",
    "before_device",
    "before_unit",
    "target_fields",
    "placement",
    "pins",
    "contacts",
    "routes",
];
const OPTIONAL: [&str; 3] = ["manufacturer", "model", "unit"];
const PLACEMENT_FIELDS: [&str; 7] = ["x", "y", "rotation", "mirror", "bom", "pcb", "footprint"];

fn text(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| !s.trim().is_empty())
}

fn primitive(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 512
        && !matches!(s, "." | "..")
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
}

pub(super) fn valid(m: &Value) -> bool {
    let details = m.get("placement_fields");
    m.as_object()
        .is_some_and(|o| o.len() == HASHES.len() + 3 + usize::from(details.is_some()))
        && details.is_none_or(|fields| {
            fields.as_array().is_some_and(|fields| {
                fields.len() == PLACEMENT_FIELDS.len()
                    && fields.iter().all(|f| {
                        f.as_str().is_some_and(|s| {
                            s.len() == 64
                                && s.bytes()
                                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
                        })
                    })
            })
        })
        && m["version"] == 1
        && text(&m["id"]).is_some_and(primitive)
        && m["optional"]
            .as_array()
            .is_some_and(|v| v.len() == OPTIONAL.len() && v.iter().all(Value::is_boolean))
        && m["before_part"] != m["target_part"]
        && HASHES.iter().all(|k| {
            m[*k].as_str().is_some_and(|s| {
                s.len() == 64
                    && s.bytes()
                        .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            })
        })
}

fn hash(key: &str, value: &Value) -> String {
    sha256(json!([key, value]).to_string().as_bytes())
}

fn catalog(v: &Value, optional: &Value) -> Option<Value> {
    let mut labels = vec![
        text(&v["library_id"])?,
        text(&v["name"])?,
        text(&v["symbol"])?,
    ];
    for (i, key) in OPTIONAL.iter().enumerate() {
        if optional[i].as_bool()? {
            labels.push(text(&v[*key])?);
        }
    }
    Some(json!(labels))
}

fn placement(v: &Value) -> Option<Value> {
    Some(json!([
        v["x"].as_f64()?,
        v["y"].as_f64()?,
        v["rotation"].as_f64()?,
        v["mirror"].as_bool()?,
        v["bom"].as_bool()?,
        v["pcb"].as_bool()?,
        text(&v["footprint"])?
    ]))
}

fn placement_fields(uid: &str, values: &Value) -> Vec<String> {
    PLACEMENT_FIELDS
        .iter()
        .enumerate()
        .map(|(i, k)| hash(uid, &json!([k, values[i]])))
        .collect()
}

// Keep remote terminals, markers and every segment. Ignore only the local
// pin IDs which may be regenerated, preserving numbers and page coordinates.
fn routes(v: &Value, id: &str) -> Option<Value> {
    let mut list = v.as_array()?.clone();
    for route in &mut list {
        let pins = route["pins"].as_array_mut()?;
        for pin in &mut *pins {
            if pin["component_id"] == id {
                *pin = json!([
                    text(&pin["number"])?,
                    pin["x"].as_f64()?,
                    pin["y"].as_f64()?
                ]);
            }
        }
        pins.sort_by_cached_key(Value::to_string);
    }
    Some(Value::Array(list))
}

pub(crate) fn manifest(change: &Value, before: &Value) -> Option<Value> {
    let old = &before["instance"];
    let new = &before["candidate"];
    let id = text(&old["id"])?;
    let uid = text(&old["unique_id"])?;
    if change["kind"] != "replace_part"
        || change["id"] != id
        || change["device_id"] != text(&new["device_id"])?
        || change["current_part"] != text(&old["part"])?
        || change["expected_part"] != text(&new["part"])?
        || !crate::parts::part(text(&old["part"])?)
        || !crate::parts::part(text(&new["part"])?)
        || old["footprint"] != new["footprint"]
        || old["pins"].as_array()?.is_empty()
        || before["contacts"].as_array()?.is_empty() != before["routes"].as_array()?.is_empty()
    {
        return None;
    }
    let optional = json!(OPTIONAL.map(|k| text(&new[k]).is_some()));
    let m = json!({
        "version":1,"id":id,"uid":hash(id,&old["unique_id"]),
        "designator":hash(uid,&json!(text(&old["designator"])?)),
        "before_part":hash(uid,&old["part"]),"target_part":hash(uid,&new["part"]),
        "before_device":hash(uid,&json!(text(&old["device_id"])?)),
        "before_unit":hash(uid,&old["unit"]),
        "optional":optional,"target_fields":hash(uid,&catalog(new,&optional)?),
        "placement":hash(uid,&placement(old)?),"placement_fields":placement_fields(uid,&placement(old)?),
        "pins":hash(uid,&old["pins"]),
        "contacts":hash(uid,&before["contacts"]),"routes":hash(uid,&routes(&before["routes"],id)?)
    });
    valid(&m).then_some(m)
}

// Search by the original UID on this page only. A second matching attribute,
// an independent designator collision or a recycled original ID is ambiguous.
fn locate(m: &Value, result: &Value, source: &str) -> Result<String, &'static str> {
    let page = Page::parse(source).ok_or("source_unavailable")?;
    let old = text(&m["id"]).ok_or("identity_missing")?;
    let mut found = page.rows.values().filter(|(kind, d)| {
        kind == "ATTR"
            && d["key"] == "Unique ID"
            && text(&d["value"]).is_some()
            && hash(old, &d["value"]) == m["uid"]
    });
    let (_, row) = found.next().ok_or("identity_missing")?;
    let id = text(&row["parentId"])
        .filter(|s| primitive(s))
        .ok_or("identity_missing")?;
    if found.next().is_some()
        || page.attr(id, "Unique ID").is_none()
        || page
            .rows
            .get(id)
            .is_none_or(|(kind, _)| kind != "COMPONENT")
    {
        return Err("identity_ambiguous");
    }
    let uid = text(&row["value"]).ok_or("identity_missing")?;
    let (_, attr) = page.attr(id, "Designator").ok_or("designator_unresolved")?;
    if hash(uid, &attr["value"]) != m["designator"]
        || page
            .rows
            .values()
            .filter(|(kind, d)| {
                kind == "ATTR" && d["key"] == "Designator" && d["value"] == attr["value"]
            })
            .count()
            != 1
    {
        return Err("designator_unresolved");
    }
    if id != old && page.rows.contains_key(old)
        || !result["previous_primitive_id"].is_null() && result["previous_primitive_id"] != old
        || !result["primitive_id"].is_null()
            && !text(&result["primitive_id"]).is_some_and(primitive)
        || text(&result["primitive_id"])
            .is_some_and(|other| other != id && (id != old || page.rows.contains_key(other)))
    {
        return Err("id_conflict");
    }
    Ok(id.to_owned())
}

fn unknown(reason: &str) -> Value {
    json!({"relation":"unknown","reason":reason})
}

fn compare(m: &Value, result: &Value, id: &str, live: &Value) -> Option<Value> {
    let row = &live["instance"];
    let uid = text(&row["unique_id"])?;
    if row["id"] != id
        || hash(text(&m["id"])?, &row["unique_id"]) != m["uid"]
        || hash(uid, &row["designator"]) != m["designator"]
    {
        return None;
    }
    let part = text(&row["part"]).filter(|s| crate::parts::part(s))?;
    let code = hash(uid, &json!(part));
    let target = code == m["target_part"];
    let original = code == m["before_part"];
    let same_device = hash(uid, &json!(text(&row["device_id"])?)) == m["before_device"];
    let same_unit = hash(uid, &row["unit"]) == m["before_unit"];
    let fields = placement(row)?;
    let placed = hash(uid, &fields) == m["placement"];
    let changed = m.get("placement_fields").map(|old| {
        placement_fields(uid, &fields)
            .iter()
            .enumerate()
            .filter_map(|(i, value)| (old[i] != *value).then_some(PLACEMENT_FIELDS[i]))
            .collect::<Vec<_>>()
    });
    if changed
        .as_ref()
        .is_some_and(|list| list.is_empty() != placed)
    {
        return None;
    }
    let pins = row["pins"].as_array()?;
    let same_pins = hash(uid, &row["pins"]) == m["pins"];
    let contacts = live["contacts"].as_array();
    let same_contacts = contacts.map(|_| hash(uid, &live["contacts"]) == m["contacts"]);
    let same_routes = routes(&live["routes"], id).map(|r| hash(uid, &r) == m["routes"]);
    let target_fields =
        catalog(&live["catalog"], &m["optional"]).map(|v| hash(uid, &v) == m["target_fields"]);
    let recorded = text(&result["primitive_id"]).map(|s| s == id);
    let relation =
        if same_contacts.is_none() || same_routes.is_none() || target && target_fields.is_none() {
            "unknown"
        } else if !placed || !same_pins || same_contacts != Some(true) || same_routes != Some(true)
        {
            "other"
        } else if original && m["id"] == id && same_device && same_unit {
            "matches_before"
        } else if target && !same_device && target_fields == Some(true) && recorded != Some(false) {
            "matches_target"
        } else {
            "other"
        };
    Some(json!({
        "relation":relation,"primitive_id":id,"recorded_id_matches":recorded,
        "part_relation":if target {"matches_target"} else if original {"matches_before"} else {"other"},
        "original_device_matches":same_device,"target_fields_match":target_fields,
        "placement_matches":placed,"changed_placement_fields":changed,"pin_count":pins.len(),"pins_match":same_pins,
        "contact_count":contacts.map(Vec::len),"contacts_match":same_contacts,"routes_match":same_routes,
        "system_device_id_verified":false
    }))
}

pub(super) async fn recheck(
    local: &Value,
    target: &Target,
    info: &Info,
    document: &Value,
    source: &str,
    revision: &str,
) -> Value {
    let intent = &local["intent"];
    let Some(m) = intent.get("replacement_manifest") else {
        return Value::Null;
    };
    if intent["operation"] != "replace_part" || !valid(m) {
        return Value::Null;
    }
    let result = &local["result"];
    let id = match locate(m, result, source) {
        Ok(id) => id,
        Err(reason) => return unknown(reason),
    };
    let input = json!({"page_id":document["id"],"tab_id":document["tab_id"],"id":id,"include_revision":true});
    let Ok((_, mut live)) = editor::invoke_bound(target, OBSERVE, input, Some(info)).await else {
        return unknown("observation_unavailable");
    };
    if live["issue"] == "instance_unavailable" {
        return unknown("instance_unavailable");
    }
    if editor::read_revision(&mut live, true, "page", "SCH_PAGE").is_err()
        || !live["issue"].is_null()
        || live["page"]["id"] != document["id"]
        || live["tab_id"] != document["tab_id"]
        || live["revision"] != revision
    {
        return unknown("observation_changed");
    }
    compare(m, result, &id, &live).unwrap_or_else(|| unknown("instance_unavailable"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> (Value, Value) {
        let change = json!({"kind":"replace_part","id":"old","device_id":"catalog-device",
            "current_part":"C123","expected_part":"C456"});
        let preview = json!({
            "instance":{"id":"old","unique_id":"secret-uid","designator":"R321","part":"C123",
                "device_id":"first-local","unit":"A","footprint":"0603","bom":true,"pcb":true,
                "x":0,"y":20,"mirror":false,"rotation":0,"pins":[["01",10,20]]},
            "candidate":{"device_id":"catalog-device","name":"example","part":"C456",
                "library_id":"system","symbol":"sym","footprint":"0603","model":"sensitive-model","unit":"B"},
            "contacts":[["01","w","signal",10,20,30,20]],
            "routes":[{"wire_id":"w","net":"signal","segments":[[10,20,30,20]],
                "pins":[{"component_id":"old","pin_id":"p1","number":"01","x":10,"y":20},
                        {"component_id":"neighbor","pin_id":"p1","number":"2","x":30,"y":20}]}]
        });
        let m = manifest(&change, &preview).unwrap();
        (m, preview)
    }

    #[test]
    fn rebuilt_ids_preserve_only_local_numbered_contacts() {
        let (m, mut live) = sample();
        let check = |row: &Value| {
            compare(
                &m,
                &Value::Null,
                row["instance"]["id"].as_str().unwrap(),
                row,
            )
            .unwrap()
        };
        assert_eq!(check(&live)["relation"], "matches_before");
        live["catalog"] = live["candidate"].clone();
        let instance = &mut live["instance"];
        instance["id"] = json!("new");
        instance["device_id"] = json!("second-local");
        instance["part"] = json!("C456");
        instance["unit"] = json!("B");
        let pins = live["routes"][0]["pins"].as_array_mut().unwrap();
        pins[0]["component_id"] = json!("new");
        pins[0]["pin_id"] = json!("regenerated");
        pins.reverse();
        let summary = check(&live);
        assert_eq!(summary["relation"], "matches_target");
        live["instance"]["bom"] = json!(false);
        live["instance"]["footprint"] = json!("0805");
        let drift = check(&live);
        assert_eq!(drift["relation"], "other");
        assert_eq!(
            drift["changed_placement_fields"],
            json!(["bom", "footprint"])
        );
        live["instance"]["bom"] = json!(true);
        live["instance"]["footprint"] = json!("0603");
        assert!(summary["recorded_id_matches"].is_null());
        for field in [
            "secret-uid",
            "R321",
            "sensitive-model",
            "C123",
            "C456",
            "signal",
        ] {
            assert!(!m.to_string().contains(field));
            assert!(!summary.to_string().contains(field));
        }
        live["instance"]["pins"][0][1] = json!(11);
        assert_eq!(check(&live)["pins_match"], false);
        assert_eq!(check(&live)["relation"], "other");
        live["instance"]["pins"][0][1] = json!(10);
        live["contacts"][0][2] = json!("different");
        assert_eq!(check(&live)["contacts_match"], false);
        assert_eq!(check(&live)["relation"], "other");
        live["contacts"][0][2] = json!("signal");
        live["routes"][0]["pins"][0]["pin_id"] = json!("other");
        assert_eq!(check(&live)["routes_match"], false);
        assert_eq!(check(&live)["relation"], "other");
        live["contacts"] = Value::Null;
        live["routes"] = Value::Null;
        assert_eq!(check(&live)["relation"], "unknown");
        assert!(check(&live)["contacts_match"].is_null());
    }

    #[test]
    fn identity_must_be_unique_and_agree_with_recorded_ids() {
        let (mut m, _) = sample();
        let source = concat!(
            "{\"type\":\"DOCHEAD\"}||{\"docType\":\"SCH_PAGE\",\"uuid\":\"page\"}|\n",
            "{\"type\":\"COMPONENT\",\"id\":\"new\"}||{}|\n",
            "{\"type\":\"ATTR\",\"id\":\"a\"}||{\"parentId\":\"new\",\"key\":\"Unique ID\",\"value\":\"secret-uid\"}|\n",
            "{\"type\":\"ATTR\",\"id\":\"b\"}||{\"parentId\":\"new\",\"key\":\"Designator\",\"value\":\"R321\"}|\n"
        );
        let result = json!({"previous_primitive_id":"old","primitive_id":"new"});
        assert_eq!(locate(&m, &result, source).unwrap(), "new");
        assert_eq!(
            locate(&m, &json!({"primitive_id":"other"}), source),
            Err("id_conflict")
        );
        assert_eq!(
            locate(&m, &result, &source.replace("R321", "R9")),
            Err("designator_unresolved")
        );
        let mut duplicate = source.to_owned();
        duplicate.push_str("{\"type\":\"ATTR\",\"id\":\"c\"}||{\"parentId\":\"other\",\"key\":\"Unique ID\",\"value\":\"secret-uid\"}|\n");
        assert_eq!(locate(&m, &result, &duplicate), Err("identity_ambiguous"));
        assert_eq!(
            locate(&m, &result, &source.replace("\"a\"", "\"a\",\"id\":\"a\"")),
            Err("source_unavailable")
        );
        m["attributes"] = json!({"value":"private"});
        assert!(!valid(&m));
    }
}
