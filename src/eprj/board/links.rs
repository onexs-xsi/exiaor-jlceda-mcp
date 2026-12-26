use super::{
    BTreeMap, BTreeSet, NetIndex, Project, Record, Report, View, json, key, kind, label, number,
    observe, pad_number, source,
};

pub(super) struct Library<'a> {
    project: &'a Project,
    objects: BTreeMap<(&'a str, &'a str), Option<&'a Record>>,
}
impl<'a> Library<'a> {
    pub fn new(project: &'a Project) -> Self {
        let mut objects = BTreeMap::new();
        for r in project
            .log
            .effective()
            .filter(|r| r.doc_type == "FOOTPRINT")
        {
            if let Some(id) = label(&r.header["id"]) {
                objects
                    .entry((r.document_id.as_str(), id))
                    .and_modify(|v| *v = None)
                    .or_insert(Some(r));
            }
        }
        Self { project, objects }
    }
    fn resolves(&self, id: Option<&str>, ty: &str) -> bool {
        id.and_then(|id| self.project.log.docs.get(id))
            .is_some_and(|d| d.doc_type == ty && d.deleted == Some(false) && d.conflicts == 0)
    }
}

#[derive(Default)]
pub(super) struct Index<'a> {
    components: BTreeSet<&'a str>,
    attrs: BTreeMap<(&'a str, &'a str), Option<&'a str>>,
    mapped: BTreeSet<String>,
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
        out.push(View::Components, row);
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
