use super::{LIMIT, Observed, TABLE, bounded};
use crate::{catalog::Problem, pcb::export::csv};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
struct Entry {
    board: Vec<usize>,
    bom: usize,
    placement: usize,
    sides: [usize; 3],
}

#[derive(Default)]
pub(super) struct Tables {
    entries: BTreeMap<String, Entry>,
    unidentified: Vec<usize>,
    unresolved_bom: usize,
    unresolved_placement: usize,
}

impl Tables {
    pub fn board(parts: &[Observed]) -> Self {
        let mut tables = Self::default();
        for (i, component) in parts.iter().enumerate() {
            if let Some(name) = &component.designator {
                tables
                    .entries
                    .entry(name.clone())
                    .or_default()
                    .board
                    .push(i);
            } else {
                tables.unidentified.push(i);
            }
        }
        tables
    }

    pub fn read(&mut self, bytes: &[u8], placement: bool) -> Result<Value, Problem> {
        self.read_table(csv::Input::Csv(bytes), placement)
    }

    pub fn read_rows(&mut self, rows: Vec<Vec<String>>, placement: bool) -> Result<Value, Problem> {
        self.read_table(csv::Input::Rows(rows), placement)
    }

    fn read_table(&mut self, input: csv::Input<'_>, placement: bool) -> Result<Value, Problem> {
        // Use corroborated board names as literals before interpreting BOM list punctuation.
        let board_names: BTreeSet<_> = self
            .entries
            .iter()
            .filter(|(_, v)| !v.board.is_empty())
            .map(|(k, _)| k.clone())
            .collect();
        let mut mentions = 0usize;
        let mut input_rows = 0usize;
        let check = csv::visit(input, placement, |raw, quantity, side| {
            input_rows += 1;
            if input_rows > 4 * LIMIT {
                return None;
            }
            let cell = raw.trim();
            let mut names = Vec::new();
            if board_names.contains(cell) {
                // A literal containing list punctuation can also be a native BOM group.
                // With no unique row interpretation, keep its count unknown.
                if placement || !cell.contains([',', ';']) || quantity == Some("1") {
                    names.push(cell);
                }
            } else if placement {
                if plain_ref(cell) {
                    names.push(cell);
                }
            } else {
                // Ranges, whitespace lists and free text cannot be expanded reliably.
                for token in cell.split([',', ';']) {
                    let token = token.trim();
                    if !(plain_ref(token) || board_names.contains(token)) {
                        names.clear();
                        break;
                    }
                    names.push(token);
                    if names.len() > LIMIT {
                        return None;
                    }
                }
            }
            if names.is_empty() {
                if placement {
                    self.unresolved_placement += 1;
                } else {
                    self.unresolved_bom += 1;
                }
            } else if !placement
                && quantity.is_some_and(|q| q.parse::<usize>().ok() != Some(names.len()))
            {
                self.unresolved_bom += 1;
            }
            mentions = mentions.checked_add(names.len())?;
            if mentions > 4 * LIMIT {
                return None;
            }
            for name in names {
                let row = self.entries.entry(name.to_owned()).or_default();
                if placement {
                    row.placement += 1;
                    row.sides[match side {
                        Some("top") => 0,
                        Some("bottom") => 1,
                        _ => 2,
                    }] += 1;
                } else {
                    row.bom += 1;
                }
            }
            (self.entries.len() <= 3 * LIMIT).then_some(())
        })
        .ok_or(TABLE)?;
        Ok(
            json!({"encoding":check["encoding"],"delimiter":check["delimiter"],"rows":check["data_rows"],
            "resolved_mentions":mentions,"unresolved_rows":if placement {self.unresolved_placement}else{self.unresolved_bom}}),
        )
    }

    pub fn report(&self, parts: &[Observed]) -> (Vec<Value>, Value) {
        let mut counts: BTreeMap<_, _> = [
            "matched",
            "missing",
            "duplicate",
            "side_conflict",
            "excluded",
            "unknown",
        ]
        .into_iter()
        .map(|s| (s, 0usize))
        .collect();
        let unassigned = self
            .unidentified
            .iter()
            .filter(|i| parts[**i].evidence == "unassigned_designator")
            .count();
        let uncertain = self.unidentified.len() - unassigned;
        let mut rows = Vec::new();
        for (name, e) in &self.entries {
            let mut reasons = Vec::new();
            let mut missing = false;
            let one = (e.board.len() == 1).then(|| &parts[e.board[0]]);
            let board_side = one.and_then(|c| c.side.as_deref());
            let in_bom = one.and_then(|c| c.in_bom);
            let side = match e.sides {
                [1, 0, 0] => Some("top"),
                [0, 1, 0] => Some("bottom"),
                _ => None,
            };
            let excluded =
                in_bom == Some(false) && e.bom == 0 && self.unresolved_bom == 0 && uncertain == 0;
            let side_conflict = matches!((board_side,side),(Some(a),Some(b)) if a!=b);
            if e.board.len() > 1 {
                reasons.push("duplicate_board");
            }
            if e.bom > 1 {
                reasons.push("duplicate_bom");
            }
            if e.placement > 1 {
                reasons.push("duplicate_placement");
            }
            if side_conflict {
                reasons.push("side_conflict");
            }
            if e.board.is_empty() {
                if uncertain == 0 {
                    missing = true;
                    reasons.push("absent_on_board");
                } else {
                    reasons.push("board_identity_incomplete");
                }
            }
            if e.bom == 0 && !e.board.is_empty() {
                if self.unresolved_bom > 0 {
                    reasons.push("bom_references_incomplete");
                } else if excluded {
                    reasons.push("excluded_from_bom");
                } else if in_bom == Some(true) {
                    missing = true;
                    reasons.push("absent_from_bom");
                } else {
                    reasons.push("bom_inclusion_unknown");
                }
            }
            if in_bom == Some(false) && e.bom > 0 {
                reasons.push("bom_inclusion_conflict");
            }
            if e.placement == 0 && !e.board.is_empty() {
                if self.unresolved_placement > 0 {
                    reasons.push("placement_references_incomplete");
                } else {
                    missing = true;
                    reasons.push("absent_from_placement");
                }
            }
            if e.placement == 1 && one.is_some() && (side.is_none() || board_side.is_none()) {
                reasons.push("side_unverified");
            }
            let status = if e.board.len() > 1 || e.bom > 1 || e.placement > 1 {
                "duplicate"
            } else if side_conflict {
                "side_conflict"
            } else if missing {
                "missing"
            } else if excluded && reasons.len() == 1 {
                "excluded"
            } else if reasons.is_empty()
                && one.is_some()
                && e.bom == 1
                && e.placement == 1
                && self.unresolved_bom == 0
                && self.unresolved_placement == 0
                && uncertain == 0
            {
                "matched"
            } else {
                "unknown"
            };
            if status == "unknown" && reasons.is_empty() {
                reasons.push("inventory_or_table_incomplete");
            }
            *counts.entry(status).or_insert(0usize) += 1;
            let ids: Vec<_> = e.board.iter().take(4).map(|i| &parts[*i].id).collect();
            rows.push(json!({"designator":name,"status":status,"reasons":reasons,"board_count":e.board.len(),
                "component_ids":ids,"omitted_component_ids":e.board.len()-ids.len(),"bom_count":e.bom,
                "placement_count":e.placement,"board_side":board_side,"board_in_bom":in_bom,
                "placement_sides":{"top":e.sides[0],"bottom":e.sides[1],"unknown":e.sides[2]}}));
        }
        for i in &self.unidentified {
            let c = &parts[*i];
            *counts.entry("unknown").or_insert(0usize) += 1;
            rows.push(
                json!({"designator":null,"status":"unknown","reasons":[c.evidence],
                "board_count":1,"component_ids":[c.id],"omitted_component_ids":0,
                "bom_count":null,"placement_count":null,"board_side":c.side,"board_in_bom":c.in_bom,
                "placement_sides":null}),
            );
        }
        let summary = json!({"inventory_objects":parts.len(),"board_designator_unverified":uncertain,
            "board_designator_unassigned":unassigned,
            "rows":rows.len(),"status_counts":counts,"bom_unresolved_rows":self.unresolved_bom,
            "placement_unresolved_rows":self.unresolved_placement,"manufacturing_verified":false});
        (rows, summary)
    }
}

fn plain_ref(s: &str) -> bool {
    bounded(s)
        && !s.contains("..")
        && s.chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '_' | '.'))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cells(rows: &[&[&str]]) -> Vec<Vec<String>> {
        rows.iter()
            .map(|row| row.iter().map(|s| (*s).to_owned()).collect())
            .collect()
    }

    #[test]
    fn worksheet_and_csv_preserve_the_same_grouped_references_quantities_and_sides() {
        let mut csv = Tables::default();
        let mut sheet = Tables::default();
        let bom = cells(&[
            &["位号", "数量", "名称"],
            &["R1,R2", "2", "电阻\n备注"],
            &["C1", "2", ""],
        ]);
        let placement = cells(&[
            &["Designator", "Mid X", "Mid Y", "Layer"],
            &["R1", "-1.25", "2", "Top"],
            &["R2", "0", "3", "底层"],
            &["C1", "4", "5", ""],
        ]);
        for (is_placement, rows, text) in [
            (
                false,
                bom,
                "位号,数量,名称\n\"R1,R2\",2,\"电阻\n备注\"\nC1,2,",
            ),
            (
                true,
                placement,
                "Designator,Mid X,Mid Y,Layer\nR1,-1.25,2,Top\nR2,0,3,底层\nC1,4,5,",
            ),
        ] {
            let mut meta = csv.read(text.as_bytes(), is_placement).unwrap();
            assert_eq!(meta["encoding"], "utf-8");
            assert_eq!(meta["delimiter"], "comma");
            meta["encoding"] = Value::Null;
            meta["delimiter"] = Value::Null;
            assert_eq!(sheet.read_rows(rows, is_placement).unwrap(), meta);
        }
        assert_eq!(sheet.report(&[]), csv.report(&[]));
        assert_eq!(sheet.unresolved_bom, 1);
        assert_eq!(sheet.entries["R2"].sides, [0, 1, 0]);
        assert_eq!(sheet.entries["C1"].sides, [0, 0, 1]);
    }

    #[test]
    fn only_trailing_entirely_empty_worksheet_rows_are_ignored() {
        let header: &[&str] = &["Designator", "Quantity"];
        let mut tables = Tables::default();
        let check = tables
            .read_rows(cells(&[header, &["R1", "1"], &["", ""], &["", ""]]), false)
            .unwrap();
        assert_eq!(check["rows"], 1);
        assert_eq!(check["unresolved_rows"], 0);
        let check = tables
            .read_rows(cells(&[header, &["", ""], &["", "2"], &["", ""]]), false)
            .unwrap();
        assert_eq!(check["rows"], 2);
        assert_eq!(check["unresolved_rows"], 2);
    }

    #[test]
    fn worksheet_requires_the_correct_table_kind_width_and_numeric_centres() {
        let header: &[&str] = &["Designator", "X", "Y", "Footprint"];
        for (placement, row) in [
            (false, &["R1", "1", "2", "A"][..]),
            (true, &["R1", "1", "2"]),
            (true, &["R1", "NaN", "2", "A"]),
            (true, &["R1", "1", "2mil", "A"]),
        ] {
            assert!(
                Tables::default()
                    .read_rows(cells(&[header, row]), placement)
                    .is_err()
            );
        }
    }
}
