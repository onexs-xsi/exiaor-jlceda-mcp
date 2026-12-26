return readPage(async () => {
    const details = await eda.sch_Drc.check(true,false,true);
    const passed = await eda.sch_Drc.check(true,false,false);
    if (typeof passed !== "boolean" || !Array.isArray(details)) return {issue:"invalid_drc"};
    return {passed, ...slice(details)};
});
