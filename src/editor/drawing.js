// Paths supplied to create() are ordered vertices. A wire read from the host
// contains independent groups of four, even when they belong to one object.
const drawingPath = points => points.slice(1).map((p,i)=>[...points[i],...p]);
const wireGroups = line => {
    if(!Array.isArray(line) || !line.length) return null;
    const groups=[];
    for(let i=0;i<line.length;i+=4){
        const s=line.slice(i,i+4);
        if(s.length!==4 || !s.every(Number.isFinite)) return null;
        groups.push(s);
    }
    return groups;
};
const wireKey = groups => groups?.map(([x,y,u,v])=>
    x>u || (x===u && y>v) ? [u,v,x,y] : [x,y,u,v]).sort();
// The plan can pass through a JSON map that sorts object keys. Array order is significant.
const drawingEqual = (a,b) => {
    const encode = value => JSON.stringify(value,(_,v)=>
        v && typeof v==="object" && !Array.isArray(v) ?
            Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);
    return encode(a)===encode(b);
};
const drawingApi = kind => ({
    wire:eda.sch_PrimitiveWire, net_port:eda.sch_PrimitiveComponent,
    rectangle:eda.sch_PrimitiveRectangle, circle:eda.sch_PrimitiveCircle,
    polygon:eda.sch_PrimitivePolygon
})[kind.slice(kind.indexOf("_")+1)];
const drawingFields = (kind,row) => {
    if(!row) return null;
    if(kind.endsWith("_circle")) return [row.centerX,row.centerY,row.radius];
    if(kind.endsWith("_rectangle"))
        return [row.topLeftX,row.topLeftY,row.width,row.height,row.cornerRadius,row.rotation,row.bindSchematicPageUuid];
    if(kind.endsWith("_polygon")) return row.line;
    if(kind.endsWith("_net_port") && row.componentType==="netport")
        return [row.net,row.x,row.y,row.rotation,row.mirror];
    return null;
};
const drawingCovers = ([a,b,c,d],x,y) =>
    Math.min(a,c)<=x && x<=Math.max(a,c) && Math.min(b,d)<=y && y<=Math.max(b,d);
const drawingTouches = ([a,b,c,d],[x,y,u,v]) => {
    if(Math.max(a,c)<Math.min(x,u) || Math.max(x,u)<Math.min(a,c) ||
        Math.max(b,d)<Math.min(y,v) || Math.max(y,v)<Math.min(b,d)) return false;
    if((a===c || b===d) && (x===u || y===v)) return true;
    // Use a separating line only when both orientation signs are exact.
    // An unclassified diagonal must not authorize a write through a possible contact.
    if(![a,b,c,d,x,y,u,v].every(Number.isSafeInteger)) return true;
    const side=(ax,ay,bx,by,px,py)=>{
        const dx=bx-ax,dy=by-ay,s=px-ax,t=py-ay;
        const left=dx*t,right=dy*s;
        return [dx,dy,s,t,left,right,left-right].every(Number.isSafeInteger) ? Math.sign(left-right) : 0;
    };
    const separate=(m,n)=>m!==0 && m===n;
    return !separate(side(a,b,c,d,x,y),side(a,b,c,d,u,v)) &&
        !separate(side(x,y,u,v,a,b),side(x,y,u,v,c,d));
};

const inspectDrawing = async d => {
    const api=drawingApi(d.kind);
    if(!api) return {issue:"drawing_unavailable"};
    const port=d.kind.endsWith("_net_port");
    const wire=d.kind.endsWith("_wire");
    const adding=d.kind.startsWith("add_");
    const unavailable={issue:"drawing_unavailable"};
    const method=adding?(port?"createNetPort":"create"):d.kind==="rename_wire"?"modify":"delete";
    if(typeof api[method]!=="function" || typeof api.getAll!=="function") return unavailable;
    if(!wire && (!port || !adding)){
        if(adding) return {before:null};
        if(typeof api.get!=="function") return unavailable;
        const item=await api.get(d.id);
        const fields=drawingFields(d.kind,item);
        if(item?.primitiveId!==d.id || !fields?.length || fields.some(v=>v===undefined) ||
            (d.kind==="remove_rectangle" && item.bindSchematicPageUuid!==null))
            return {issue:"drawing_conflict"};
        return {before:{id:d.id,fields}};
    }
    const wires=await eda.sch_PrimitiveWire.getAll();
    const partApi=eda.sch_PrimitiveComponent;
    const parts=await partApi.getAll(undefined,false);
    if(!Array.isArray(wires) || !Array.isArray(parts) || wires.some(w=>!w.primitiveId)) return unavailable;
    const matches=adding?[]:wires.filter(w=>w.primitiveId===d.id);
    if(!adding && matches.length!==1) return {issue:"wire_missing"};
    const old=matches[0];
    const segments=port?[[d.x,d.y,d.x,d.y]]:old?wireGroups(old.line):drawingPath(d.points);
    if(!segments || segments.length>256) return unavailable;
    const conflict={issue:"wire_conflict"};
    let endpoint=null;
    for(const w of wires){
        if(w===old) continue;
        const groups=wireGroups(w.line);
        if(!groups) return unavailable;
        for(const s of groups){
            if(!segments.some(t=>drawingTouches(t,s))) continue;
            if(!port || endpoint || w.net!==d.net ||
                !(s[0]===d.x && s[1]===d.y || s[2]===d.x && s[3]===d.y)) return conflict;
            endpoint=w.primitiveId;
        }
    }
    if(port && !endpoint) return conflict;
    const contacts=[];
    const onPath=(x,y)=>segments.some(s=>drawingCovers(s,x,y));
    const devices=parts.filter(c=>c.componentType==="part");
    if(devices.length>2000 || devices.some(c=>!c.primitiveId)) return unavailable;
    if(parts.some(c=>c.componentType!=="part" && c.componentType!=="sheet" && onPath(c.x,c.y)))
        return conflict;
    for(let i=0;i<devices.length;i+=8) {
        const batch=devices.slice(i,i+8);
        const groups=await Promise.all(batch.map(c=>partApi.getAllPinsByPrimitiveId(c.primitiveId)));
        for(const [j,pins] of groups.entries()){
            if(!Array.isArray(pins)) return unavailable;
            for(const p of pins){
                if(!Number.isFinite(p.x)||!Number.isFinite(p.y)) return unavailable;
                if(!onPath(p.x,p.y)) continue;
                const component=batch[j].primitiveId;
                const index=d.points?.findIndex(([x,y])=>x===p.x && y===p.y);
                if(port || (adding && (p.noConnected!==false || (index!==0 && index!==d.points.length-1) ||
                    contacts.some(c=>c.x===p.x && c.y===p.y) ||
                    !d.pins.some(a=>a.component_id===component && a.pin_id===p.primitiveId))))
                    return {issue:"pin_mismatch"};
                contacts.push({component_id:component,pin_id:p.primitiveId,x:p.x,y:p.y,no_connect:p.noConnected});
            }
        }
    }
    if(wire && adding && (contacts.length!==d.pins.length ||
        !d.pins.every(a=>contacts.some(c=>c.component_id===a.component_id && c.pin_id===a.pin_id))))
        return {issue:"pin_mismatch"};
    const same_net_wires=wires.filter(w=>w!==old && w.net===(d.net??old?.net)).length;
    return {before:{id:old?.primitiveId??null,net:old?.net??null,segments,endpoint,contacts,
        same_net_wires,scope:"Active page only. Named nets may affect other sheets."}};
};

const applyDrawing = async (d,before,matches) => {
    const inspected=await inspectDrawing(d);
    if(inspected.issue || !drawingEqual(inspected.before,before) || !await matches()) return null;
    const api=drawingApi(d.kind);
    if(d.kind.startsWith("remove_")) return await api.delete(d.id)===true ? {id:d.id} : null;
    let row;
    switch(d.kind){
        case "add_wire": {
            const lines=drawingPath(d.points);
            row=await api.create(lines.length===1?lines[0]:lines,d.net);
            break;
        }
        case "rename_wire": row=await api.modify(d.id,{net:d.net}); break;
        case "add_net_port": row=await api.createNetPort(d.direction,d.net,d.x,d.y,0,false); break;
        case "add_rectangle": row=await api.create(d.x,d.y,d.width,d.height,0,0); break;
        case "add_circle": row=await api.create(d.x,d.y,d.radius); break;
        case "add_polygon": row=await api.create(d.points.flat()); break;
        default: return null;
    }
    const id=row?.primitiveId;
    return id && (!d.id || id===d.id) ? {id} : null;
};

const verifyDrawing = async (d,id,before) => {
    if(!id || (d.id && id!==d.id)) return false;
    const api=drawingApi(d.kind);
    const rows=d.kind.endsWith("_net_port") ? await api.getAll(undefined,false) : await api.getAll();
    if(!Array.isArray(rows)) return false;
    const found=rows.filter(r=>r.primitiveId===id);
    if(d.kind.startsWith("remove_")) return found.length===0;
    if(found.length!==1) return false;
    const row=found[0];
    if(d.kind.endsWith("_wire")){
        const wanted=d.points?drawingPath(d.points):before.segments;
        if(d.kind==="add_wire" && rows.some(w=>{
            if(w===row) return false;
            const other=wireGroups(w?.line);
            return !w?.primitiveId || !other || other.some(s=>wanted.some(t=>drawingTouches(s,t)));
        })) return false;
        return row.net===d.net && drawingEqual(wireKey(wireGroups(row.line)),wireKey(wanted));
    }
    const fields=drawingFields(d.kind,row);
    switch(d.kind){
        case "add_net_port": return drawingEqual(fields,[d.net,d.x,d.y,0,false]);
        case "add_rectangle": return drawingEqual(fields,[d.x,d.y,d.width,d.height,0,0,null]);
        case "add_circle": return drawingEqual(fields,[d.x,d.y,d.radius]);
        case "add_polygon": return drawingEqual(fields,d.points.flat()) ||
            drawingEqual(fields,[...d.points].reverse().flat());
        default:return false;
    }
};
