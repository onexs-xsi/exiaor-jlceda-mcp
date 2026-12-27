// Fixed host queries read the decoded request. Never navigate to a different document.
const query = req.input;
const active = () => eda.dmt_SelectControl.getCurrentDocumentInfo();
const current = {...await active()};
if (!current || current.parentProjectUuid !== uuid || current.documentType !== 1)
    return {issue:"no_active_page"};
const page = await eda.dmt_Schematic.getCurrentSchematicPageInfo();
if (!page?.uuid || !current.tabId || current.uuid !== page.uuid ||
    (query.page_id != null && query.page_id !== page.uuid))
    return {issue:"page_changed"};
const readPage = async (fn, writing=false) => {
    const result = !writing && query.include_revision===true ?
        await readWithRevision(fn,page.uuid,"SCH_PAGE") : await fn();
    let now;
    try { now=await active(); } catch { now=null; }
    if (now?.parentProjectUuid !== uuid || now.uuid !== page.uuid ||
        now.documentType !== 1 || now.tabId !== current.tabId) {
        if (!writing) return {issue:'page_changed'};
        // Retain only the dispatch evidence from the original tab. Never
        // attach source from an observation that could belong to another one.
        const {id,phase,saved,source_accepted,planned_steps,confirmed_steps,replacement_steps}=result;
        const steps=Array.isArray(replacement_steps)?{planned_steps,confirmed_steps,replacement_steps}:{};
        return {page:{id:page.uuid},state:'unknown',verified:false,id,phase,saved,source_accepted,...steps};
    }
    return {
        page:{id:page.uuid, name:page.name, schematic_id:page.parentSchematicUuid},
        ...result
    };
};
const slice = (matches) => {
    const items = matches.slice(query.offset,query.offset+query.limit);
    const end = query.offset + items.length;
    return {total:matches.length, offset:query.offset, items, next_offset:end<matches.length?end:null};
};
