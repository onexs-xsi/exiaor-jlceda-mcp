return readPage(async () => {
    const error = Symbol();
    const fail = issue => { throw {[error]:issue}; };
    const limit = (n, max) => { if (n > max) fail("drc_too_large"); };
    const requirePage = async () => {
        const d = await active();
        if (d?.uuid !== page.uuid || d.tabId !== current.tabId || d.documentType !== 1 ||
            d.parentProjectUuid !== uuid) fail("page_changed");
        const p = await eda.dmt_Schematic.getCurrentSchematicPageInfo();
        if (!page.parentSchematicUuid || p?.uuid !== page.uuid ||
            p.parentSchematicUuid !== page.parentSchematicUuid) fail("page_changed");
    };
    const sha = async text => {
        try {
            const bytes = new TextEncoder().encode(text);
            const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes.buffer);
            if (digest.byteLength !== 32) throw Error();
            return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,"0")).join("");
        } catch { fail("drc_digest_unavailable"); }
    };
    // Canonicalize only JSON data; bound work before serialization. Array order
    // is meaningful within a native group and is retained in the fingerprint.
    const canonical = (value, budget, depth=0) => {
        limit(++budget.entries, 300000);
        limit(depth, 32);
        if (typeof value === "string") {
            budget.chars += value.length;
            limit(budget.chars, 8*1024*1024);
            return value;
        }
        if (value === null || typeof value === "boolean" || Number.isFinite(value)) return value;
        if (Array.isArray(value)) {
            limit(value.length, 50000);
            return Array.from(value, child => canonical(child,budget,depth+1));
        }
        if (!value || typeof value !== "object" || Object.prototype.toString.call(value) !== "[object Object]")
            fail("invalid_drc");
        const keys=[];
        for (const k in value) {
            if (!Object.prototype.hasOwnProperty.call(value,k)) continue;
            budget.chars+=k.length;
            limit(budget.chars, 8*1024*1024);
            keys.push(k);
            limit(keys.length, 4096);
        }
        const obj=Object.create(null);
        for (const k of keys.sort()) if (value[k] !== undefined) obj[k]=canonical(value[k],budget,depth+1);
        return obj;
    };
    const sourceStamp = async () => {
        await requirePage();
        let raw;
        try { raw=await eda.sys_FileManager.getDocumentSource(); }
        catch { fail("drc_source_unavailable"); }
        await requirePage();
        if (typeof raw !== "string") fail("drc_source_unavailable");
        limit(raw.length,24*1024*1024);
        if (/[\ud800-\udfff]/u.test(raw)) fail("drc_source_unavailable");
        let doc;
        try { doc=sourceDocument(raw,page.uuid,"SCH_PAGE",true); }
        catch { fail("drc_source_unavailable"); }
        for (const k of ["client","updateTime","version"]) delete doc.head[k];
        const header=canonical([doc.meta,doc.head],{entries:0,chars:0});
        return sha(JSON.stringify([header,await sha(doc.body)]));
    };
    let firstSheets=null;
    const details = async (groups,keepArchive=false) => {
        if (!Array.isArray(groups)) fail("invalid_drc");
        limit(groups.length,32768);
        const ordered=[], budget={entries:0,chars:0};
        let size=0;
        for (const group of groups) {
            if (!group || typeof group !== "object" || Array.isArray(group)) fail("invalid_drc");
            const data=canonical(group,budget);
            if (!Object.keys(data).length) fail("invalid_drc");
            const encoded=JSON.stringify(data);
            size+=encoded.length+1;
            limit(size,8*1024*1024);
            ordered.push(encoded);
        }
        // Preserve host group order and its multiplicity. A reordering is a
        // different observation, so offsets from the old result cannot be mixed in.
        const digest=await sha("["+ordered.join(",")+"]");
        if(query.archive===true){
            const lastSheets=keepArchive && ordered.length?await archiveSheets():null;
            const items=keepArchive?ordered.map(r=>archiveSchematicRow(JSON.parse(r),firstSheets,lastSheets)):[];
            if(keepArchive)limit(new TextEncoder().encode(JSON.stringify(items)).length,6*1024*1024);
            return {digest,rows:{total:ordered.length,offset:0,items,next_offset:null}};
        }
        const rows=slice(ordered);
        limit(rows.items.reduce((sum,r)=>sum+r.length,0),512*1024);
        rows.items=rows.items.map(r=>JSON.parse(r));
        return {digest,rows};
    };
    try {
        const revision=await sourceStamp();
        if(query.archive===true){await requirePage();firstSheets=await archiveSheets();}
        await requirePage();
        const first=await details(await eda.sch_Drc.check(true,false,true));
        if (await sourceStamp() !== revision) fail("drc_source_changed");
        await requirePage();
        const gate=await eda.sch_Drc.check(true,false,false);
        if (await sourceStamp() !== revision) fail("drc_source_changed");
        if (typeof gate !== "boolean") fail("invalid_drc");
        await requirePage();
        const last=await details(await eda.sch_Drc.check(true,false,true),true);
        if (await sourceStamp() !== revision) fail("drc_source_changed");
        if (first.digest!==last.digest) fail("drc_result_changed");
        return {gate_passed:gate,active_page_revision:revision,detail_digest:last.digest,
            details_rechecked:true,tab:current.tabId,...last.rows};
    } catch (e) {
        if (e?.[error]) return {issue:e[error]};
        return {issue:"drc_unavailable"};
    }
});
