// Fixed host queries read the decoded request. Never navigate to a different document.
const query = req.input;
const active = () => eda.dmt_SelectControl.getCurrentDocumentInfo();
const current = await active();
if (!current || current.parentProjectUuid !== uuid || current.documentType !== 1)
    return {issue:"no_active_page"};
const page = await eda.dmt_Schematic.getCurrentSchematicPageInfo();
if (!page?.uuid || !current.tabId || current.uuid !== page.uuid ||
    (query.page_id != null && query.page_id !== page.uuid))
    return {issue:"page_changed"};
const readPage = async (fn) => {
    const result = await fn();
    const now = await active();
    if (!now || now.parentProjectUuid !== uuid || now.uuid !== page.uuid ||
        now.documentType !== 1 || now.tabId !== current.tabId)
        return {issue:"page_changed"};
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
