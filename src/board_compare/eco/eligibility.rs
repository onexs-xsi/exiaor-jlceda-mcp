//! The change list and the write path share the same capture-level identity rules.
//! A visible row is not a scope: recheck collisions against both entire observations.
use super::*;

pub(super) fn allowed(uid: &str, from: &str, to: &str) -> bool {
    fn designator(s: &str) -> bool {
        let letters = s.bytes().take_while(u8::is_ascii_alphabetic).count();
        (1..=16).contains(&letters)
            && (1..=12).contains(&(s.len() - letters))
            && s.as_bytes()[letters..].iter().all(u8::is_ascii_digit)
    }
    exact(uid)
        && uid.trim() == uid
        && designator(from)
        && designator(to)
        && !from.eq_ignore_ascii_case(to)
}

fn clear(text: &str) -> String {
    text.trim().to_uppercase()
}

fn owner<'a>(o: &'a Observation, uid: &str, reference: &str, free: &str) -> Option<&'a Part> {
    let mut found = None;
    let unique = clear(uid);
    let key = clear(reference);
    let reserved = clear(free);
    for part in &o.parts {
        let other = part.unique_id.as_deref().map(clear)?;
        let label = part.designator.as_deref().map(clear)?;
        if label.is_empty() || other.is_empty() || label == reserved {
            return None;
        }
        if other == unique || label == key {
            if found.is_some()
                || part.identity_conflict
                || part.unique_id.as_deref() != Some(uid)
                || part.designator.as_deref() != Some(reference)
            {
                return None;
            }
            found = Some(part);
        }
    }
    found
}

pub(super) fn check(
    s: &Observation,
    b: &Observation,
    uid: &str,
    from: &str,
    to: &str,
) -> Result<(), &'static str> {
    if !allowed(uid, from, to) {
        return Err("designator_format");
    }
    // An isolated project netlist and an entirely matched loaded-parent
    // projection both retain every observed row for collision checks.
    if s.omitted != 0 || s.scope == Scope::ActivePcbPadsAndPlacements {
        return Err("schematic_scope_incomplete");
    }
    let a = owner(s, uid, to, from).ok_or("schematic_identity_or_reference_collision")?;
    if a.uid_in_netlist != Some(true) {
        return Err("netlist_uid_required");
    }
    let z = owner(b, uid, from, to).ok_or("pcb_identity_or_reference_collision")?;
    if z.source_reference_agrees != Some(true) {
        return Err("designator_source_unverified");
    }
    // A different project footprint namespace by itself does not disprove a UID.
    // A positively different asset in a known common namespace does block this step.
    if a.footprint
        .as_ref()
        .zip(z.footprint.as_ref())
        .is_some_and(|(a, b)| a.library_id == b.library_id && a.id != b.id)
    {
        return Err("footprint_id_conflict");
    }
    if b.pads_part_table != Some(true)
        || b.opaque_part_entries != 0
        || b.detached.iter().any(|row| {
            row.designator.as_deref().is_some_and(|r| {
                r.trim().eq_ignore_ascii_case(from) || r.trim().eq_ignore_ascii_case(to)
            }) || matches!(
                row.reason.as_str(),
                "opaque_terminal" | "pad_owner_unverified"
            )
        })
    {
        return Err("pads_reference_unverified");
    }
    if !z.pins_known
        || z.pins.iter().any(|p| {
            p.kind == Kind::PhysicalPad
                && p.source_assignment
                    .as_ref()
                    .is_none_or(|a| a.status != AssignmentStatus::Agrees)
        })
    {
        return Err("pad_assignment_unverified");
    }
    Ok(())
}

pub(super) fn change(row: &Value) -> Option<Change> {
    let uid = row["schematic_unique_id"].as_str()?;
    if row["kind"] != "component"
        || row["status"] != "reference_change_candidate"
        || row["category"] != "candidate"
        || row["pcb_unique_id"] != uid
        || row["evidence"]["matched_by"] != "unique_id"
        || row["evidence"]["pcb_source_reference_agrees"] != true
    {
        return None;
    }
    Some(Change::RenameDesignator {
        unique_id: uid.to_owned(),
        from: row["pcb_designator"].as_str()?.to_owned(),
        to: row["schematic_designator"].as_str()?.to_owned(),
    })
}
