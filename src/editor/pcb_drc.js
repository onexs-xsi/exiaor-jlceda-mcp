return readPcb(async () => {
    const marker = Symbol();
    const stop = issue => { throw {[marker]:issue}; };
    const bounded = (size, limit) => {
        if (size > limit) stop("drc_too_large");
    };
    const requireTab = async () => {
        if (!await sameTab()) stop("pcb_changed");
    };
    const digest = async value => {
        try {
            const bytes = new globalThis.TextEncoder().encode(value);
            const result = await globalThis.crypto.subtle.digest("SHA-256", bytes.buffer);
            if (result.byteLength !== 32) throw Error();
            return Array.from(new Uint8Array(result), b => b.toString(16).padStart(2, "0")).join("");
        } catch {
            stop("drc_digest_unavailable");
        }
    };

    // Canonical JSON with bounded traversal. Preserve array order and every JSON field.
    const canonical = value => {
        let entries = 0, characters = 0;
        const visit = (v, depth) => {
            bounded(++entries, 8192);
            bounded(depth, 24);
            if (typeof v === "string") {
                characters += v.length;
                bounded(characters, 65536);
            }
            if (v === null || typeof v === "string" || typeof v === "boolean" ||
                (typeof v === "number" && Number.isFinite(v))) return v;
            if (Array.isArray(v)) {
                bounded(v.length, 8192);
                return Array.from(v, item => visit(item, depth + 1));
            }
            if (!v || typeof v !== "object") stop("invalid_drc");
            const keys = [];
            for (const key in v) {
                if (!Object.prototype.hasOwnProperty.call(v, key)) continue;
                characters += key.length;
                bounded(characters, 65536);
                keys.push(key);
                bounded(keys.length, 8192);
            }
            const result = Object.create(null);
            for (const key of keys.sort()) {
                if (v[key] !== undefined) result[key] = visit(v[key], depth + 1);
            }
            return result;
        };
        const encoded = JSON.stringify(visit(value, 0));
        bounded(encoded.length, 65536);
        return encoded;
    };
    const sourceRevision = async (archiveRows=null) => {
        await requireTab();
        const source = await eda.sys_FileManager.getDocumentSource();
        await requireTab();
        if (typeof source !== "string" || !source.length) stop("drc_source_unavailable");
        bounded(source.length, 24 * 1024 * 1024);
        const end = source.indexOf("\n");
        bounded(end < 0 ? source.length : end, 65536);
        let line = (end < 0 ? source : source.slice(0, end)).trimEnd();
        if (line.endsWith("|")) line = line.slice(0, -1);
        else if (end >= 0) stop("drc_source_unavailable");
        let meta, head;
        try {
            const [outer,inner]=sourceFields(line);
            meta = sourceHeaderObject(outer);
            head = sourceHeaderObject(inner);
        } catch {
            stop("drc_source_unavailable");
        }
        if (meta?.type !== "DOCHEAD" || head?.docType !== "PCB" || head.uuid !== pcb.uuid)
            stop("drc_source_unavailable");
        for (const key of ["client", "updateTime", "version"]) delete head[key];
        if(archiveRows)archiveBindPcbObjects(source,archiveRows);
        const body = await digest(end < 0 ? "" : source.slice(end + 1));
        return digest(JSON.stringify([canonical(meta), canonical(head), body]));
    };
    const snapshot = async (check,keepArchive=false) => {
        const natural = n => Number.isSafeInteger(n) && n >= 0;
        if (!check || !["notChecked","checking","passed","failed","incomplete"].includes(check.state) ||
            !natural(check.totalCount) || !natural(check.failedItems) || !Array.isArray(check.violations) ||
            (check.checkedAt != null && !natural(check.checkedAt))) stop("invalid_drc");
        const state = check.state, checkedAt = check.checkedAt ?? null;
        const totalCount = check.totalCount, failedItems = check.failedItems;
        const rows = check.violations, total = rows.length;
        bounded(total, 32768);
        const encoded = [], items = [];
        let size = 0, pageSize = 0;
        for (let i = 0; i < total; i++) {
            const row = rows[i];
            if (!row || typeof row !== "object" || Array.isArray(row) ||
                typeof row.globalIndex !== "string" || !row.globalIndex.trim()) stop("invalid_drc");
            const entry = canonical(row);
            if (row.position != null && (!Number.isFinite(row.position.x) || !Number.isFinite(row.position.y)))
                stop("invalid_drc");
            if (row.layerIds != null && (!Array.isArray(row.layerIds) || !row.layerIds.every(Number.isSafeInteger)))
                stop("invalid_drc");
            if ([row.clearance, row.minDistance].some(v => v != null && !Number.isFinite(v)))
                stop("invalid_drc");
            size += entry.length;
            bounded(size, 8 * 1024 * 1024);
            encoded.push(entry);
            if(q.archive===true){
                if(keepArchive)items.push(archivePcbRow(JSON.parse(entry)));
            }else if (i >= q.offset && i < q.offset + q.limit) {
                pageSize += entry.length;
                bounded(pageSize, 512 * 1024);
                items.push(JSON.parse(entry));
            }
        }
        let groups = null;
        if (check.groups != null) {
            if (!Array.isArray(check.groups)) stop("invalid_drc");
            bounded(check.groups.length, 8192);
            if (!check.groups.every(group => group && typeof group.name === "string" && natural(group.count)))
                stop("invalid_drc");
            groups = canonical(check.groups);
        }
        const signature = await digest(JSON.stringify([state, checkedAt, failedItems, totalCount, groups,
            await digest("[" + encoded.join(",") + "]")]));
        const end = q.offset + items.length;
        return {signature, state, checked_at:checkedAt, failed_rules:failedItems,
            reported_violations:totalCount, total, offset:q.offset, items, next_offset:end < total ? end : null};
    };

    try {
        if ((q.mode !== "last" && q.mode !== "run") ||
            (q.mode === "run" && (q.offset !== 0 || q.batch_id != null)) ||
            (q.offset > 0 && q.batch_id == null)) stop("invalid_drc_page");
        const before = await sourceRevision();
        await requireTab();
        let refreshed;
        if (q.mode === "run") {
            refreshed = await snapshot(await eda.pcb_Drc.checkDetailed());
            await requireTab();
        }
        const {signature, ...observed} = await snapshot(await eda.pcb_Drc.getDrcResult(),true);
        if (await sourceRevision(q.archive===true?observed.items:null) !== before) stop("drc_source_changed");
        if (refreshed && refreshed.signature !== signature) stop("drc_result_changed");
        const batch = observed.checked_at > 0 ?
            await digest(JSON.stringify(["pcb-drc-v1", uuid, pcb.uuid, before, signature])) : null;
        if (q.batch_id != null && batch !== q.batch_id) stop("drc_batch_changed");
        if(q.archive===true)bounded(new globalThis.TextEncoder().encode(JSON.stringify(observed.items)).length,6*1024*1024);
        return {mode:q.mode, batch_id:batch, source_stable:true, ...observed,
            ...(q.archive===true?{archive_source_revision:before,archive_result_digest:signature}:{})};
    } catch (error) {
        if (error?.[marker]) return {issue:error[marker]};
        if (error?.code === "INCOMPLETE_RESULT") return {issue:"incomplete_drc"};
        return {issue:"drc_unavailable"};
    }
});
