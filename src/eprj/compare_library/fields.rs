use super::{BTreeMap, BTreeSet, Compare, LIMIT, Problem, Value, View, json};

const MODEL_KEYS: [&str; 3] = ["3D Model", "3D Model Title", "3D Model Transform"];
const PARAMS: [&str; 9] = [
    "sizeX", "sizeY", "sizeZ", "rotZ", "rotX", "rotY", "offX", "offY", "offZ",
];

#[derive(Default)]
pub(super) struct Attributes {
    available: bool,
    fields: BTreeMap<String, Value>,
}

fn transform(v: &str) -> Value {
    if v.starts_with("v2:") {
        return json!({"status":"unsupported_matrix"});
    }
    if v.len() <= 512 {
        let mut values = v.split(',');
        let mut params = json!({});
        for field in PARAMS {
            let Some(n) = values
                .next()
                .and_then(|v| v.trim().parse::<f64>().ok())
                .filter(|n| n.is_finite())
            else {
                return json!({"status":"invalid_transform"});
            };
            params[field] = json!(n);
        }
        if values.next().is_none() {
            return json!({"status":"present","parameters":params});
        }
    }
    json!({"status":"invalid_transform"})
}

impl Attributes {
    pub(super) fn read(src: Option<&Value>, issues: &mut Vec<Value>) -> Result<Self, Problem> {
        let Some(attrs) = src.and_then(Value::as_object) else {
            return Ok(Self::default());
        };
        if attrs.len() > 10_000 {
            return Err(LIMIT);
        }
        let mut fields = BTreeMap::new();
        for (key, value) in attrs {
            if key.len() > 512 || key.trim().is_empty() {
                issues.push(json!({"kind":"attribute","reason":"unsupported_key"}));
                continue;
            }
            let item = match value.as_str() {
                None => json!({"status":"unsupported_value"}),
                Some(s) if MODEL_KEYS.contains(&key.as_str()) && s.trim().is_empty() => {
                    json!({"status":"absent"})
                }
                Some(s) if key == MODEL_KEYS[2] => transform(s),
                Some(s) if s.len() > 512 || s.trim_start().starts_with("data:") => {
                    json!({"status":"value_omitted"})
                }
                Some(s) => json!({"status":"present","value":s}),
            };
            if item["status"] != "present" && item["status"] != "absent" {
                issues.push(json!({"kind":"attribute","key":key,"reason":item["status"]}));
            }
            fields.insert(key.clone(), item);
        }
        Ok(Self {
            available: true,
            fields,
        })
    }
    fn get(&self, key: &str) -> Value {
        self.fields
            .get(key)
            .cloned()
            .unwrap_or_else(|| json!({"status":if self.available{"absent"}else{"unavailable"}}))
    }
}

pub(super) fn compare(query: &Compare, a: &Attributes, b: &Attributes) -> Value {
    let keys: BTreeSet<_> = if query.view == View::Models {
        MODEL_KEYS.into_iter().collect()
    } else {
        a.fields
            .keys()
            .chain(b.fields.keys())
            .map(String::as_str)
            .filter(|k| !MODEL_KEYS.contains(k))
            .collect()
    };
    let mut page = query.page.rows(&keys.into_iter().collect::<Vec<_>>());
    for row in page["items"].as_array_mut().expect("page") {
        let key = row.as_str().expect("attribute key");
        let old = a.get(key);
        let new = b.get(key);
        let status = match (old["status"].as_str(), new["status"].as_str()) {
            (Some("present"), Some("present")) => {
                if old == new {
                    "same_fields"
                } else {
                    "changed"
                }
            }
            (Some("absent"), Some("present")) => "after_only",
            (Some("present"), Some("absent")) => "before_only",
            (Some("absent"), Some("absent")) => "both_absent",
            _ => "uncertain",
        };
        let mut item = json!({"key":key,"before":old,"after":new,"status":status});
        if key == MODEL_KEYS[2] && old["status"] == "present" && new["status"] == "present" {
            item["changed_parameters"] = json!(
                PARAMS
                    .iter()
                    .copied()
                    .filter(|k| old["parameters"][*k] != new["parameters"][*k])
                    .collect::<Vec<_>>()
            );
        }
        *row = item;
    }
    page
}
