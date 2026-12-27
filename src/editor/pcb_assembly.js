return readPcb(async () => {
    const limit = 20000;
    const usable = s => typeof s === "string" && s.length > 0 && s.length <= 256 &&
        s === s.trim() && !/[\x00-\x1f\x7f]/u.test(s);
    const unavailable = Symbol();
    const duplicate = Symbol();
    const state = (object, accessor) => {
        try { return typeof object?.[accessor] === "function" ? object[accessor]() : unavailable; }
        catch { return unavailable; }
    };
    const captureSource = async () => {
        if (!await sameTab()) return null;
        const source = await eda.sys_FileManager.getDocumentSource();
        if (typeof source !== "string" || source.length > 32 * 1024 * 1024 || !await sameTab()) return null;
        return source;
    };
    const inventory = async raw => {
        // A standalone component and its Designator attribute are separate source records.
        const source = sourceDocument(raw, pcb.uuid, "PCB", true);
        const parts = new Map(), labels = new Map(), getters = new Map();
        const body = source.body.trimEnd();
        let at = 0, records = 0;
        while (at < body.length) {
            const end = body.indexOf("\n", at);
            let line = body.slice(at, end < 0 ? undefined : end).trimEnd();
            at = end < 0 ? body.length : end + 1;
            if (!line) continue;
            if (++records > 300000) return null;
            if (line.endsWith("|")) line = line.slice(0, -1);
            else if (end >= 0) return null;
            const [header, data] = sourceFields(line);
            const h = sourceHeaderObject(header);
            if (typeof h.type !== "string" || h.type === "DOCHEAD") return null;
            if (!["COMPONENT", "ATTR"].includes(h.type)) continue;
            const d = sourceHeaderObject(data);
            if (h.type === "COMPONENT") {
                if (!usable(h.id) || parts.has(h.id) || parts.size >= limit) return null;
                parts.set(h.id, d.layerId);
            } else if (d.key === "Designator" && usable(d.parentId)) {
                if (labels.size >= limit && !labels.has(d.parentId)) return null;
                labels.set(d.parentId, labels.has(d.parentId) ? duplicate :
                    Object.hasOwn(d,"value") ? d.value : unavailable);
            }
        }
        if (!await sameTab()) return null;
        const objects = await eda.pcb_PrimitiveComponent.getAll();
        if (!Array.isArray(objects) || objects.length > limit || !await sameTab()) return null;
        for (const p of objects) {
            const id = state(p, "getState_PrimitiveId");
            if (!usable(id) || getters.has(id) || state(p,"getState_PrimitiveType") !== "Component") return null;
            getters.set(id, p);
        }
        const ids = new Set([...parts.keys(), ...getters.keys()]);
        if (ids.size > limit) return null;
        const result = [];
        for (const id of [...ids].sort()) {
            const p = getters.get(id), label = labels.get(id);
            const nativeLabel = state(p, "getState_Designator"), nativeLayer = state(p, "getState_Layer");
            const joint = !!p && parts.has(id);
            const known = joint && usable(nativeLabel) && nativeLabel === label;
            const blank = v => v === "" || v == null;
            const unnamed = joint && blank(nativeLabel) && blank(label);
            const included = state(p, "getState_AddIntoBom");
            result.push({id, designator:known ? nativeLabel : null,
                side:joint && nativeLayer === parts.get(id) ?
                    (nativeLayer === 1 ? "top" : nativeLayer === 2 ? "bottom" : null) : null,
                in_bom:joint && typeof included === "boolean" ? included : null,
                evidence:!joint ? (p ? "getter_only" : "source_only") :
                    known ? "id_and_designator" : unnamed ? "unassigned_designator" : "designator_unverified"});
        }
        return result;
    };
    const blobBytes = async (placement) => {
        if (!await sameTab()) throw Error("target");
        const blob = placement ?
            await eda.pcb_ManufactureData.getPickAndPlaceFile("placement", "csv", "mm") :
            await eda.pcb_ManufactureData.getBomFile("materials", "csv");
        if (!await sameTab()) throw Error("target");
        if (!Number.isSafeInteger(blob?.size) || blob.size < 1 || blob.size > q.max_bytes) return null;
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (bytes.length !== blob.size) return null;
        let binary = "";
        for (let i=0; i<bytes.length; i+=8192) binary += String.fromCharCode(...bytes.subarray(i,i+8192));
        return btoa(binary);
    };
    try {
        const firstSource = await captureSource();
        if (!firstSource) return {issue:"assembly_source"};
        const parts = await inventory(firstSource);
        if (!parts || JSON.stringify(parts).length > 2 * 1024 * 1024) return {issue:"assembly_inventory"};
        const bom = q.native_bom ? await blobBytes(false) : null;
        const placement = q.native_placement ? await blobBytes(true) : null;
        if (q.native_bom && !bom || q.native_placement && !placement) return {issue:"assembly_table"};
        const lastSource = await captureSource();
        if (!lastSource || !sameNativeSource(firstSource,lastSource,pcb.uuid,"PCB")) return {issue:"assembly_source"};
        const repeated = await inventory(lastSource);
        if (!repeated || JSON.stringify(parts) !== JSON.stringify(repeated)) return {issue:"assembly_inventory"};
        // Bracket the repeated getter too. Tab identity is checked again by readPcb.
        const finalSource = await captureSource();
        if (!finalSource || !sameNativeSource(lastSource,finalSource,pcb.uuid,"PCB")) return {issue:"assembly_source"};
        const {meta,head,body}=sourceDocument(finalSource,pcb.uuid,"PCB",true);
        for (const k of ["client","updateTime","version"]) delete head[k];
        const bytes = new TextEncoder().encode(JSON.stringify([meta,head])+"\n"+body);
        const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256",bytes));
        const result = {tab:first.tabId,parts,bom,placement,
            revision:[...digest].map(b=>b.toString(16).padStart(2,"0")).join("")};
        // Measure the combined payload before readPcb attaches the outer board identity.
        const payload = new TextEncoder().encode(JSON.stringify(result));
        if (payload.length <= 5 * 1024 * 1024) return result;
        if (payload.length > 16 * 1024 * 1024) return {issue:"transfer_too_large"};
        try {
            const packed = await compressExport(null,payload,payload.length);
            if (packed.issue) return {issue:packed.issue};
            return {bundle:{size:payload.length,encoded:packed.encoded,transfer:packed.transfer}};
        } catch {
            return {issue:"transfer_unavailable"};
        }
    } catch (e) {
        return {issue:e?.message === "target" ? "pcb_changed" : "assembly_observation"};
    }
});
