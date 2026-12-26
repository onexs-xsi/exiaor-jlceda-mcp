const library = await eda.lib_LibrariesList.getSystemLibraryUuid();
if (!library) return {issue:"system_library_unavailable"};
const q = req.input;
const byCode = q.codes.length > 0;
const hits = byCode ? await eda.lib_Device.getByLcscIds(q.codes,library,true)
                    : await eda.lib_Device.search(q.query,library,undefined,undefined,q.page_size,q.page);
if (!Array.isArray(hits)) return {issue:"invalid_library_reply"};
const candidates = hits.filter(x=>x.libraryUuid===library).map(x=>{
    const p=x.otherProperty??{};
    const spec=Object.fromEntries(q.attributes.map(key=>{
        const value=publicKey(key) && Object.hasOwn(p,key)?publicScalar(p[key]):null;
        return [key,value];
    }));
    return {device_id:x.uuid,name:label(x.name),part:label(p["Supplier Part"]),
        manufacturer:label(p.Manufacturer),model:label(p["Manufacturer Part"]),
        symbol:label(x.symbolName),footprint:label(x.footprintName),
        description:label(x.description),spec};
});
const items = byCode ? candidates.filter(x=>q.codes.includes(x.part)) : candidates;
const missing = q.codes.filter(id=>!items.some(x=>x.part===id));
return {source:"system",observed_at:new Date().toISOString(),items,missing,page:byCode?null:q.page,
    may_have_more:byCode?false:hits.length>=q.page_size};
