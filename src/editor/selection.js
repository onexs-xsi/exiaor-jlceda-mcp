const selection=schematic?eda.sch_SelectControl:eda.pcb_SelectControl;
const selected=async () => {
    const ids=await selection.getAllSelectedPrimitives_PrimitiveId();
    if (!Array.isArray(ids) || !ids.every(nonblank) || ids.length>50000 || new Set(ids).size!==ids.length)
        return null;
    return [...ids].sort();
};
const firstSelection=await selected();
if (!firstSelection) return {issue:"selection_unavailable"};
