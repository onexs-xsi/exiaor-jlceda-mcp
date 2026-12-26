// Request only the manufacturing fields needed for review. Keep unrelated library data in EDA.
return readPage(async () => {
    const raw = JSON.parse(await eda.sch_Netlist.getNetlist());
    if (raw.projectId !== uuid) return {issue:"project_changed"};
    if (!raw.components || Array.isArray(raw.components) || typeof raw.components !== "object")
        return {issue:"invalid_netlist"};
    const components = Object.entries(raw.components).map(([id,comp])=>{
        const p = comp.props;
        return {
            id, designator:p.Designator, name:p.Name, footprint:p.FootprintName,
            manufacturer:p.Manufacturer, manufacturer_part:p["Manufacturer Part"],
            supplier:p.Supplier, supplier_part:p["Supplier Part"], bom:p["Add into BOM"],
            pins:Object.values(comp.pinInfoMap).map(pin=>({
                name:pin.name, number:pin.number, net:pin.net
            }))
        };
    });
    return {version:raw.version,components};
});
