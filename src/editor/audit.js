return readPage(async () => {
    const incomplete={issue:"audit_incomplete"}, changed={issue:"page_changed"};
    const tooLarge={issue:"audit_size"};
    const text=s=>typeof s==="string" && !!s.trim();
    const sameTab=async()=>{
        const now=await active();
        return now?.parentProjectUuid===uuid && now.uuid===page.uuid &&
            now.documentType===1 && now.tabId===current.tabId;
    };
    const snapshot=async()=>{
        const source=await eda.sys_FileManager.getDocumentSource();
        if(!text(source)) return null;
        const {meta,head,body}=sourceDocument(source,page.uuid,"SCH_PAGE");
        for(const key of ["client","version","updateTime"]) delete head[key];
        return {header:JSON.stringify([meta,head]),body};
    };
    // Independent, direction-free pairs. Sorting keeps repeated segments and
    // tolerates a getter returning a branched wire in a different order.
    const pair=(x,y,u,v)=>JSON.stringify([[x,y],[u,v]].sort());
    const spans=new Map(), components=new Map(), sources=new Map(), fields=new Map();
    const ids=new Set(), seen=new Set();
    let before;
    try { before=await snapshot(); } catch { return incomplete; }
    if(!before) return {issue:"no_source"};
    if(!await sameTab()) return changed;
    try {
        const rows=before.body.trimEnd().split("\n");
        for(const [i,raw] of rows.entries()){
            const line=raw.trimEnd();
            if(!line) continue;
            if(!line.endsWith("|") && i!==rows.length-1) return incomplete;
            const [outer,inner]=sourceFields(line);
            const {type,id}=sourceHeaderObject(outer);
            if(!text(type) || type==="DOCHEAD") return incomplete;
            if(text(id)) seen.add(id);
            if(!["WIRE","LINE","COMPONENT","ATTR"].includes(type)) continue;
            if(!text(id) || ids.has(id)) return incomplete;
            ids.add(id);
            const d=sourceHeaderObject(inner.replace(/\|$/,""));
            if(type==="COMPONENT") components.set(id,d);
            if(type==="WIRE") sources.set(id,d);
            if(type==="LINE" && text(d.lineGroup)){
                if(!spans.has(d.lineGroup)) spans.set(d.lineGroup,[]);
                spans.get(d.lineGroup).push(d);
            }
            if(type==="ATTR" && ["NET","Device","Symbol","Unique ID","Designator"].includes(d.key) &&
                text(d.parentId) && d.value!=null && d.value!==""){
                if(!fields.has(d.parentId)) fields.set(d.parentId,new Map());
                const props=fields.get(d.parentId);
                if(props.has(d.key) && props.get(d.key)!==d.value) return incomplete;
                props.set(d.key,d.value);
            }
        }
    } catch { return incomplete; }
    // An independent graphic line, or a group owned by a known non-wire,
    // doesn't belong to the wire table. An orphan could hide a missing wire.
    for(const id of spans.keys()) if(!seen.has(id)) return incomplete;

    const rows=await eda.sch_PrimitiveComponent.getAll(undefined,false);
    if(!Array.isArray(rows) || rows.length!==components.size) return incomplete;
    const parts=[];
    for(const c of rows){
        const id=c?.primitiveId, d=components.get(id), props=fields.get(id);
        if(!d || !text(c.componentType)) return incomplete;
        components.delete(id);
        const identity=[["Device",c.component?.uuid],["Symbol",c.symbol?.uuid],
            ["Unique ID",c.uniqueId],["Designator",c.designator]];
        if(c.componentType!=="part"){
            if(identity.every(([key])=>text(props?.get(key)))) return incomplete;
            continue;
        }
        if(!Number.isFinite(d.x) || !Number.isFinite(d.y) || c.x!==d.x || c.y!==-d.y ||
            !Number.isFinite(d.rotation) || c.rotation!==d.rotation ||
            typeof d.isMirror!=="boolean" || c.mirror!==d.isMirror ||
            identity.some(([key,value])=>props?.has(key) && props.get(key)!==value)) return incomplete;
        parts.push(id);
    }
    if(parts.length>2000) return tooLarge;
    if(!await sameTab()) return changed;
    const live=await eda.sch_PrimitiveWire.getAll();
    if(!Array.isArray(live) || live.length!==sources.size) return incomplete;
    const wires=[], pins=[];
    let count=0;
    for(const w of live){
        const id=w?.primitiveId, d=sources.get(id);
        if(!d || !Array.isArray(w.line) || !w.line.length || w.line.length%4) return incomplete;
        sources.delete(id);
        count+=w.line.length/4;
        if(count>50000) return tooLarge;
        const expected=[], actual=[], lines=spans.get(id)??[];
        // Source Y is opposite to getter Y. Preserve zero-length and diagonal
        // pairs so the geometric audit can report them.
        if(d.dots!=null && !Array.isArray(d.dots)) return incomplete;
        if(d.dots?.length){
            if(lines.length) return incomplete;
            for(const path of d.dots){
                if(!Array.isArray(path) || path.length<4 || path.length%2 ||
                    expected.length+path.length/2-1>w.line.length/4 || !path.every(Number.isFinite)) return incomplete;
                for(let i=2;i<path.length;i+=2)
                    expected.push(pair(path[i-2],-path[i-1],path[i],-path[i+1]));
            }
        } else {
            if(lines.length!==w.line.length/4) return incomplete;
            for(const {startX:x,startY:y,endX:u,endY:v} of lines){
                if(![x,y,u,v].every(Number.isFinite)) return incomplete;
                expected.push(pair(x,-y,u,-v));
            }
        }
        const line=[...w.line];
        if(!line.every(Number.isFinite)) return incomplete;
        for(let i=0;i<line.length;i+=4) actual.push(pair(line[i],line[i+1],line[i+2],line[i+3]));
        expected.sort();
        actual.sort();
        if(expected.length!==actual.length || expected.some((s,i)=>s!==actual[i])) return incomplete;
        const net=fields.get(id)?.get("NET");
        if(net!=null && net!==w.net) return incomplete;
        wires.push({id,net:w.net,line});
    }
    for (let start=0; start<parts.length; start+=8) {
        if(!await sameTab()) return changed;
        const batch = parts.slice(start,start+8);
        const groups = await Promise.all(batch.map(id=>
            eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(id)));
        for (const [i,group] of groups.entries()) {
            if (!Array.isArray(group) || !group.length) return {issue:"no_pin_data"};
            if(count+pins.length+group.length>50000) return tooLarge;
            const local=new Set();
            for (const p of group) {
                if(!text(p?.primitiveId) || local.has(p.primitiveId) ||
                    !Number.isFinite(p.x) || !Number.isFinite(p.y)) return incomplete;
                local.add(p.primitiveId);
                pins.push({component_id:batch[i], id:p.primitiveId,
                    number:p.pinNumber, x:p.x, y:p.y, no_connect:p.noConnected});
            }
        }
    }
    if(!await sameTab()) return changed;
    let after;
    try { after=await snapshot(); } catch { return incomplete; }
    if(!after || after.header!==before.header || after.body!==before.body) return {issue:"audit_changed"};
    return {parts:parts.length,wires,pins};
});
