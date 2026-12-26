use super::{BTreeMap, BTreeSet, Design, INVALID, Problem, Request, json, prefix, record, valid};
use rmcp::schemars;
use serde::{Deserialize, Serialize};

// One COMPONENT and its six direct attributes.
pub(super) const RECORDS: usize = 7;

#[derive(Clone, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Instance {
    /// Exact page title in project.pages. May also be the first instance's page.
    pub page: String,
    /// Unique across all pages. ASCII letters followed by ASCII digits, up to 512 bytes.
    pub designator: String,
    /// Explicit nonblank Value on this instance. Does not change the device default.
    pub value: String,
    /// Symbol center X on the page in 10 mil.
    pub x: i32,
    /// Symbol center Y on the page in 10 mil, positive upwards.
    pub y: i32,
}

#[derive(Serialize)]
pub(super) struct Placed {
    pub document_id: String,
    pub component_id: String,
    pub value_attribute_id: String,
    designator: String,
    x: i32,
    y: i32,
}

impl Request {
    pub(super) fn placements(&self) -> impl Iterator<Item = Instance> + '_ {
        std::iter::once(Instance {
            page: self.page.clone(),
            designator: self.designator.clone(),
            value: self.value.clone(),
            x: self.x,
            y: self.y,
        })
        .chain(self.additional_instances.iter().cloned())
    }
}

impl Design {
    pub(super) fn place(
        &mut self,
        r: &Request,
        mut id: impl FnMut(&str, usize) -> Result<String, Problem>,
    ) -> Result<(), Problem> {
        let pages: BTreeMap<_, _> = self
            .base
            .pages
            .iter()
            .enumerate()
            .map(|(i, p)| (p.title.as_str(), i))
            .collect();
        let mut groups = BTreeMap::<usize, Vec<(usize, Instance)>>::new();
        let mut names = BTreeSet::new();
        let mut centers = BTreeSet::new();
        // Include the PART bounds and both visible labels without expanding every pin per instance.
        let reach = (r.body_width / 2)
            .checked_add(r.pin_length)
            .ok_or(INVALID)?;
        let margin = r.body_height / 2 + 10;
        for (index, input) in r.placements().enumerate() {
            let page = *pages.get(input.page.as_str()).ok_or(INVALID)?;
            prefix(&input.designator)?;
            if !valid(&input.value)
                || !names.insert(input.designator.clone())
                || !centers.insert((page, input.x, input.y))
                || input.x.checked_add(reach).is_none()
                || input.x.checked_sub(reach).is_none()
                || input.y.checked_add(margin).is_none()
                || input.y.checked_sub(margin).is_none()
            {
                return Err(INVALID);
            }
            self.instances.push(Placed {
                document_id: self.base.pages[page].document_id.clone(),
                component_id: id("component", index)?,
                value_attribute_id: id("value", index)?,
                designator: input.designator.clone(),
                x: input.x,
                y: input.y,
            });
            groups.entry(page).or_default().push((index, input));
        }

        let device_name = json!({"name":r.name,"uuid":self.device,"source":""}).to_string();
        let mut bytes: usize = self.base.files.values().map(String::len).sum();
        for (page, group) in groups {
            let page = &self.base.pages[page];
            let file = format!("sch/{}/{}.esch2", r.project.schematic, page.title);
            let original = self.base.files.get_mut(&file).ok_or(INVALID)?;
            let mut sheet: Vec<_> = original
                .lines()
                .map(|s| s.trim_end_matches('|').to_owned())
                .collect();
            for (offset, (index, input)) in group.into_iter().enumerate() {
                let slot = &self.instances[index];
                let component = &slot.component_id;
                let z = page.text_ids.len() + page.wires.len() + offset + 1;
                let start = sheet.len();
                record(
                    &mut sheet,
                    "COMPONENT",
                    component,
                    json!({"partId":self.part,"x":input.x,"y":input.y,"rotation":0,
                        "isMirror":false,"zIndex":z,"locked":false,
                        "attrs":{"DeviceName":device_name,"Devices":"[]","Symbols":"[]","Footprints":"[]"}}),
                );
                for (key, value, y) in [
                    ("Symbol", &self.symbol, None),
                    ("Device", &self.device, None),
                    ("Footprint", &self.footprint, None),
                    ("Name", &r.name, None),
                    ("Designator", &input.designator, Some(input.y + margin)),
                    ("Value", &input.value, Some(input.y - margin)),
                ] {
                    let key_id = if key == "Value" {
                        slot.value_attribute_id.clone()
                    } else {
                        id(key, index)?
                    };
                    record(
                        &mut sheet,
                        "ATTR",
                        &key_id,
                        json!({"parentId":component,"key":key,"value":value,
                            "x":y.map(|_|input.x),"y":y,"rotation":0,"align":"CENTER_MIDDLE","fontSize":9,
                            "keyVisible":false,"valueVisible":y.is_some(),"locked":false,"zIndex":z}),
                    );
                }
                // Stop oversized repeated names before materializing the whole project.
                bytes += sheet[start..].iter().map(|s| s.len() + 2).sum::<usize>();
                if bytes > 64 * 1024 * 1024 {
                    return Err(crate::eprj::source::LIMIT);
                }
            }
            *original = sheet.join("|\n");
        }
        Ok(())
    }
}
