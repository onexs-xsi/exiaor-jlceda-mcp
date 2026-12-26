// Request only the manufacturing fields needed for review. Keep unrelated library data in EDA.
return readPage(async () => {
    const record = v => v !== null && typeof v === "object" && !Array.isArray(v);
    const string = v => typeof v === "string" ? v : null;
    const native = await eda.sch_Netlist.getNetlist();
    let raw;
    try { raw = JSON.parse(native); } catch { return {issue:"invalid_netlist"}; }
    if (!record(raw)) return {issue:"invalid_netlist"};
    if (raw.projectId !== uuid) return {issue:"project_changed"};
    if (!record(raw.components))
        return {issue:"invalid_netlist"};
    const components = Object.entries(raw.components).map(([id,comp])=>{
        const p = record(comp?.props) ? comp.props : {};
        const map = comp?.pinInfoMap;
        let pins = null, invalid_pin_entries = 0;
        if (record(map)) {
            pins = [];
            for (const [entry,pin] of Object.entries(map)) {
                if (!record(pin) || ![pin.number,pin.name,pin.net].some(v=>typeof v==="string")) {
                    invalid_pin_entries++;
                    continue;
                }
                const reported = string(pin.net);
                pins.push({entry, number:string(pin.number), name:string(pin.name)??"",
                    net:reported!==null && (reported==="" || reported.trim()!=="") ? reported : null});
            }
        }
        return {
            id, designator:string(p.Designator), name:p.Name??"", footprint:p.FootprintName??"",
            manufacturer:p.Manufacturer??"", manufacturer_part:p["Manufacturer Part"]??"",
            supplier:p.Supplier??"", supplier_part:p["Supplier Part"]??"", bom:string(p["Add into BOM"])??"",
            pins, invalid_pin_entries
        };
    });
    return {version:raw.version,components};
});
