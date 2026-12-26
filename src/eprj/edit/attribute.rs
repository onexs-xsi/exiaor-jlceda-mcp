//! Check the proposed direct attribute in the same sheet-local views that read it.
use super::{Problem, Project, Record};
use crate::eprj::{connections, create::MAX_LABEL_BYTES, review};

const OWNER: Problem = Problem {
    code: "ambiguous_attribute_owner",
    message: "Check the ATTR parentId on this page. It must not address multiple objects. Designator needs one COMPONENT and NET needs one WIRE.",
};
const LOCKED: Problem = Problem {
    code: "locked_attribute_target",
    message: "The target attribute, owner or wire segment is locked, grouped or has an unsupported lock state.",
};
const LINK: Problem = Problem {
    code: "unsupported_library_link_edit",
    message: "Device, Symbol and Footprint are library references. A string replacement cannot verify a component substitution or pin mapping. Inspect file.review references and file.library.",
};
const LABEL: Problem = Problem {
    code: "invalid_args",
    message: "Use 1 to 512 UTF-8 bytes without outer whitespace or controls for NET or Designator. A designator cannot be a data URI.",
};
const DUPLICATE: Problem = Problem {
    code: "duplicate_designator",
    message: "Another component on this page already has the requested designator. Inspect file.review components.",
};
const NET: Problem = Problem {
    code: "uncertain_net",
    message: "The target wire must resolve to one endpoint group with the requested name. Inspect file.connections segments and issues. For a single straight wire use file.wiring_preview to review pin effects.",
};

fn unlocked(row: &Record) -> bool {
    let data = &row.data;
    data.is_object()
        && (data["locked"].is_null() || data["locked"] == false || data["locked"] == 0)
        && (data["groupId"].is_null() || data["groupId"] == "" || data["groupId"] == 0)
}

pub(super) fn check(project: &Project, row: &Record) -> Result<(), Problem> {
    if row.header["type"] != "ATTR" {
        return Ok(());
    }
    let key = &row.data["key"];
    if matches!(key.as_str(), Some("Device" | "Symbol" | "Footprint")) {
        return Err(LINK);
    }
    let page = || {
        project
            .log
            .effective()
            .filter(|r| r.document_id == row.document_id)
    };
    let parent = &row.data["parentId"];
    if parent.is_array() || parent.is_object() {
        return Err(OWNER);
    }
    let mut matches = page().filter(|r| !parent.is_null() && r.header["id"] == *parent);
    let owner = matches.next();
    if matches.next().is_some() {
        return Err(OWNER);
    }
    // An ordinary attribute may have no recorded owner. A known owner's
    // explicit lock still applies to Value, Name and custom attributes.
    if !unlocked(row) || owner.is_some_and(|r| !unlocked(r)) {
        return Err(LOCKED);
    }
    let kind = match key.as_str() {
        Some("Designator") => "COMPONENT",
        Some("NET") => "WIRE",
        _ => return Ok(()),
    };
    let id = parent
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= MAX_LABEL_BYTES)
        .ok_or(OWNER)?;
    owner.filter(|r| r.header["type"] == kind).ok_or(OWNER)?;
    let value = &row.data["value"];
    let name = value.as_str().ok_or(LABEL)?;
    if name.is_empty()
        || name.trim() != name
        || name.len() > MAX_LABEL_BYTES
        || name.chars().any(char::is_control)
    {
        return Err(LABEL);
    }
    if key == "Designator" {
        review::designator_text(value).ok_or(LABEL)?;
        let index = review::Index::build(project);
        if index.components.keys().any(|&peer| {
            peer.0 == row.document_id
                && peer.1 != id
                && index.parts(project, peer, "Designator").1 == Some(value)
        }) {
            return Err(DUPLICATE);
        }
        return Ok(());
    }
    if page().any(|r| r.header["type"] == "LINE" && r.data["lineGroup"] == id && !unlocked(r)) {
        return Err(LOCKED);
    }
    // Permit repairs to one wire even if unrelated components or groups are
    // unresolved. An omitted segment or disjoint branch of this wire is unsafe.
    let report = connections::Report::analyze(
        &connections::Index::build(project),
        &Some(row.document_id.clone()),
    )?;
    let mut segments = report.segments.iter().filter(|s| s["wire_id"] == id);
    let first = segments.next().ok_or(NET)?;
    if first["net"] != name
        || segments.any(|s| s["group_id"] != first["group_id"] || s["net"] != name)
        || report
            .issues
            .iter()
            .any(|issue| issue["id"] == id && issue["reason"] == "unsupported_segment")
    {
        return Err(NET);
    }
    Ok(())
}
