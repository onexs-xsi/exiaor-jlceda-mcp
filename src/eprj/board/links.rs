use super::{
    BTreeMap, BTreeSet, NetIndex, Project, Record, Report, Value, View, json, key, kind, label,
    number, observe, pad_number, source,
};

pub(super) struct Library<'a> {
    project: &'a Project,
    objects: BTreeMap<(&'a str, &'a str), Option<&'a Record>>,
    devices: BTreeMap<&'a str, Option<&'a Record>>,
}
impl<'a> Library<'a> {
    pub fn new(project: &'a Project, models: bool) -> Self {
        let mut objects = BTreeMap::new();
        let mut devices = BTreeMap::new();
        for r in project.log.effective() {
            if models && r.doc_type == "DEVICE" && kind(r) == "META" {
                devices
                    .entry(r.document_id.as_str())
                    .and_modify(|v| *v = None)
                    .or_insert(Some(r));
            } else if r.doc_type == "FOOTPRINT"
                && let Some(id) = label(&r.header["id"])
            {
                objects
                    .entry((r.document_id.as_str(), id))
                    .and_modify(|v| *v = None)
                    .or_insert(Some(r));
            }
        }
        Self {
            project,
            objects,
            devices,
        }
    }
    fn resolves(&self, id: Option<&str>, ty: &str) -> bool {
        id.and_then(|id| self.project.log.docs.get(id))
            .is_some_and(|d| d.doc_type == ty && d.deleted == Some(false) && d.conflicts == 0)
    }

    fn device_meta(&self, id: &str) -> Result<&Record, &'static str> {
        let doc = self.project.log.docs.get(id).ok_or("missing_document")?;
        if doc.doc_type != "DEVICE" {
            return Err("wrong_type");
        }
        if doc.deleted == Some(true) {
            return Err("deleted");
        }
        if doc.deleted.is_none() || doc.conflicts != 0 {
            return Err("conflict");
        }
        self.devices
            .get(id)
            .copied()
            .ok_or("missing_metadata")?
            .ok_or("ambiguous_metadata")
    }
}

fn transform_format(value: &Value) -> &'static str {
    match value {
        Value::Null => "absent",
        Value::String(s) if s.len() > 512 => "value_omitted",
        Value::String(s) if s.trim().is_empty() => "absent",
        Value::String(s) if s.starts_with("v2:") => "unsupported_matrix",
        Value::String(s) => {
            let mut parts = s.split(',');
            if parts.clone().count() == 9
                && parts.all(|n| n.trim().parse::<f64>().is_ok_and(f64::is_finite))
            {
                "nine_numbers"
            } else {
                "invalid"
            }
        }
        _ => "unknown_format",
    }
}

fn declaration(record: Result<&Record, &'static str>, field: &str) -> Value {
    let mut row = json!({"source":null,"model_id":null,"model_status":"unavailable","transform_format":"unavailable"});
    let record = match record {
        Ok(r) => r,
        Err(reason) => {
            row["status"] = json!(reason);
            return row;
        }
    };
    row["source"] = json!({"document_id":record.document_id,"file":record.file,"line":record.line,"field":field});
    let attrs = &record.data[field];
    if !attrs.is_object() {
        row["status"] = json!(if attrs.is_null() {
            "missing_attributes"
        } else {
            "invalid_attributes"
        });
        return row;
    }
    row["status"] = json!("present");
    // Only expose bounded identifier tokens. Omit paths, URLs, model titles,
    // payloads and transform parameters from the placement list.
    let (status, id) = match &attrs["3D Model"] {
        Value::Null => ("absent", None),
        Value::String(s) if s.len() > 64 => ("value_omitted", None),
        Value::String(s) if s.trim().is_empty() => ("absent", None),
        Value::String(s)
            if s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_') =>
        {
            ("declared", Some(s))
        }
        Value::String(_) => ("value_omitted", None),
        _ => ("invalid", None),
    };
    row["model_id"] = json!(id);
    row["model_status"] = json!(status);
    row["transform_format"] = json!(transform_format(&attrs["3D Model Transform"]));
    row
}

#[derive(Default)]
pub(super) struct Index<'a> {
    components: BTreeSet<&'a str>,
    attrs: BTreeMap<(&'a str, &'a str), Option<&'a str>>,
    mapped: BTreeSet<String>,
    separate_model_attrs: BTreeSet<&'a str>,
}

impl<'a> Index<'a> {
    pub fn build(rows: &[&'a Record], out: &mut Report) -> Self {
        let mut index = Self::default();
        for &r in rows {
            match kind(r) {
                "COMPONENT" => {
                    if let Some(id) = label(&r.header["id"]) {
                        index.components.insert(id);
                    }
                }
                "PAD_NET" => {
                    if let Some(k) = key(r, 4)
                        && let Some(id) = label(&k[1])
                    {
                        index.mapped.insert(id.to_owned());
                    }
                }
                _ => (),
            }
        }
        for &r in rows.iter().filter(|r| kind(r) == "ATTR") {
            let d = &r.data;
            let Some(parent) = label(&d["parentId"]).filter(|id| index.components.contains(id))
            else {
                out.issue(r, "unresolved_attribute_parent");
                continue;
            };
            let Some(name) = label(&d["key"]) else {
                out.issue(r, "missing_attribute_key");
                continue;
            };
            if matches!(name, "3D Model" | "3D Model Transform") {
                index.separate_model_attrs.insert(parent);
            }
            if matches!(
                name,
                "Footprint" | "Device" | "Designator" | "Value" | "Name"
            ) && index
                .attrs
                .insert((parent, name), label(&d["value"]))
                .is_some()
            {
                index.attrs.insert((parent, name), None);
                out.issue(r, "duplicate_component_attribute");
            }
        }
        index
    }
    fn attr(&self, id: &str, name: &str) -> Option<&str> {
        self.attrs.get(&(id, name)).copied().flatten()
    }

    fn model_evidence(&self, r: &Record, library: &Library) -> Value {
        let id = label(&r.header["id"]);
        // There is no inferred priority between independent attribute sources.
        let instance = declaration(
            if id.is_some_and(|id| self.separate_model_attrs.contains(id)) {
                Err("separate_model_attributes")
            } else {
                Ok(r)
            },
            "attrs",
        );
        let meta = match id.and_then(|id| self.attrs.get(&(id, "Device"))) {
            _ if r.data["attrs"].get("Device").is_some() => Err("unsupported_device_attribute"),
            None => Err("missing_device_reference"),
            Some(None) => Err("ambiguous_or_invalid_device_reference"),
            Some(Some(device)) => library.device_meta(device),
        };
        let device = declaration(meta, "attributes");
        let comparison = match (instance["model_id"].as_str(), device["model_id"].as_str()) {
            (Some(a), Some(b)) if a == b => "same_id",
            (Some(_), Some(_)) => "different_id",
            _ => "unavailable",
        };
        json!({"instance":instance,"device":device,"reference_comparison":comparison,
            "model_loaded":false,"geometry_checked":false,"assembly_checked":false})
    }

    pub fn component(&self, r: &Record, library: &Library, out: &mut Report) {
        let d = &r.data;
        let mut row = source(r);
        row["x"] = json!(number(&d["x"]));
        row["y"] = json!(number(&d["y"]));
        row["angle"] = json!(number(&d["angle"]));
        row["layer_id"] = json!(d["layerId"].as_i64());
        if row["x"].is_null()
            || row["y"].is_null()
            || row["angle"].is_null()
            || row["layer_id"].is_null()
        {
            out.issue(r, "incomplete_component_placement");
        }
        if let Some(id) = label(&r.header["id"]) {
            let device = self.attr(id, "Device");
            let fp = self.attr(id, "Footprint");
            row["designator"] = json!(self.attr(id, "Designator"));
            row["value"] = json!(self.attr(id, "Value"));
            row["name"] = json!(self.attr(id, "Name"));
            row["device_id"] = json!(device);
            row["footprint_id"] = json!(fp);
            row["device_resolved"] = json!(library.resolves(device, "DEVICE"));
            row["footprint_resolved"] = json!(library.resolves(fp, "FOOTPRINT"));
            row["has_pad_net_key"] = json!(self.mapped.contains(id));
            for (field, reason) in [
                ("device_resolved", "unresolved_device"),
                ("footprint_resolved", "unresolved_footprint"),
                ("has_pad_net_key", "no_pad_net_key"),
            ] {
                if row[field] == false {
                    out.issue(r, reason);
                }
            }
            if row["designator"].is_null() {
                out.issue(r, "missing_or_ambiguous_designator");
            }
        } else {
            out.issue(r, "unsupported_component_id");
        }
        out.push_with(View::Components, row, |row| {
            row["model_evidence"] = self.model_evidence(r, library);
        });
    }

    pub fn mapping(&self, r: &Record, library: &Library, out: &mut Report, nets: &mut NetIndex) {
        let pad = kind(r) == "PAD_NET";
        let name = &r.data[if pad { "padNet" } else { "net" }];
        let mut row = source(r);
        row["net"] = json!(label(name));
        if label(name).is_none() && name != "" {
            out.issue(r, "unsupported_mapping_net_name");
        }
        observe(nets, label(name), View::Mappings, r);
        let size = if pad { 4 } else { 3 };
        let parts = key(r, size);
        let part = |n: usize| parts.as_ref().and_then(|v| label(&v[n]));
        let component = part(1);
        let number = if pad {
            parts.as_ref().and_then(|v| pad_number(&v[2]))
        } else {
            None
        };
        let local = part(size - 1);
        let fp = component.and_then(|id| self.attr(id, "Footprint"));
        row["component_id"] = json!(component);
        row["footprint_id"] = json!(fp);
        row["local_id"] = json!(local);
        row["pad_number"] = json!(number);
        let target = fp
            .zip(local)
            .and_then(|pair| library.objects.get(&pair))
            .copied()
            .flatten();
        let status = if component.is_none() || pad && number.is_none() {
            "invalid_mapping_key"
        } else if component.is_none_or(|id| !self.components.contains(id)) {
            "unresolved_mapping_component"
        } else if !library.resolves(fp, "FOOTPRINT") {
            "unresolved_mapping_footprint"
        } else if local.is_none() {
            "missing_local_id"
        } else if let Some(t) = target {
            if pad && (kind(t) != "PAD" || pad_number(&t.data["num"]) != number) {
                "pad_identity_mismatch"
            } else {
                row["local_source"] = source(t);
                "local_id_match"
            }
        } else {
            "missing_or_ambiguous_local_primitive"
        };
        if status != "local_id_match" {
            out.issue(r, status);
        }
        row["status"] = json!(status);
        out.push(View::Mappings, row);
    }
}
