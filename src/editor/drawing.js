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
    polygon:eda.sch_PrimitivePolygon, arc:eda.sch_PrimitiveArc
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
const drawingCovers = (segment,x,y) => drawingTouches(segment,[x,y,x,y]);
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

// Parse targeted rows with unambiguous keys and document-local IDs. Keep the
// unselected records here for comparison, never in the preview or the receipt.
const drawingRecords=(source,keepLines=false)=>{
    const {meta,head,body}=sourceDocument(source,page.uuid,"SCH_PAGE");
    const list=body.trimEnd().split("\n"), rows=[], byId=new Map();
    for(const [i,raw] of list.entries()){
        const line=raw.trimEnd();
        if(!line) continue;
        if(!line.endsWith("|") && i!==list.length-1) return null;
        const [outer,inner]=sourceFields(line);
        const header=sourceHeaderObject(outer),{type,id}=header;
        if(typeof type!=="string" || !type.trim() || type==="DOCHEAD") return null;
        const data=sourceHeaderObject(inner.replace(/\|$/,""));
        const record={type,id,data};
        if(keepLines){record.line=line.replace(/\|$/,"");record.header=header;}
        rows.push(record);
        if(typeof id!=="string" || !id.trim()) continue;
        if(byId.has(id)) return null;
        byId.set(id,record);
    }
    for(const field of ["client","version","updateTime"]) delete head[field];
    return {rows,byId,header:[meta,head]};
};
const drawingUnlocked=d=>d && [false,0,null,undefined].includes(d.locked) &&
    [false,0,null,undefined].includes(d.isLocked) && ["",0,null,undefined].includes(d.groupId);

const checkedRemoval=d=>["remove_net_port","remove_circle","remove_polygon","remove_rectangle"].includes(d.kind);
// After deletion the desktop can compact every later one-based ticket.
// Check the complete numbering on both sides, including rows being removed.
// Only the ticket may change. Keep the ordered identities and exact body bytes.
const removalScope=(records,removed)=>({header:records.header,
    numbered:records.rows.every((r,i)=>r.header?.ticket===i+1),
    rows:records.rows.filter(r=>!removed.has(r.id))});
const compactedTicket=(a,b)=>{
    const basic=r=>typeof r.id==="string" && !!r.id.trim() &&
        Object.keys(r.header).every(k=>k==="ticket" || k==="type" || k==="id");
    return a.header.ticket>b.header.ticket && a.id===b.id && a.type===b.type &&
        basic(a) && basic(b) && sourceFields(a.line)[1]===sourceFields(b.line)[1];
};
const sameRemovalScope=(a,b,deletion=false)=>{
    if(!a || !b || !drawingEqual(a.header,b.header) || a.rows.length!==b.rows.length)return false;
    const compact=deletion && a.numbered && b.numbered;
    return a.rows.every((r,i)=>r.line===b.rows[i].line || compact && compactedTicket(r,b.rows[i]));
};
const remainingSourceMatches=(scene,records)=>!!records &&
    sameRemovalScope(scene,removalScope(records,new Set()),true);
const wireEditScope=(records,id,wire)=>{
    const owner=records?.byId.get(id);
    if(owner?.type!=="WIRE" || !drawingUnlocked(owner.data) || !drawingUnlocked(wire) || wire.parentPrimitiveId ||
        owner.data.parentId || owner.data.lineGroup || owner.data.partId) return null;
    const owned=new Set([id]);
    for(const r of records.rows){
        const d=r.data;
        if(d.parentId!==id && d.lineGroup!==id)continue;
        const segment=r.type==="LINE" && d.lineGroup===id && (!d.parentId || d.parentId===id);
        const attribute=r.type==="ATTR" && d.parentId===id && !d.lineGroup && typeof d.key==="string" && !!d.key.trim();
        if(!segment && !attribute || !drawingUnlocked(d) || d.partId || !r.id || records.byId.get(r.id)!==r) return null;
        owned.add(r.id);
    }
    if(records.rows.some(r=>!owned.has(r.id) && [r.data.parentId,r.data.lineGroup,r.data.partId].some(k=>owned.has(k))))
        return null;
    return removalScope(records,owned);
};
const portRemovalChildren=async(id,row,record,records)=>{
    const d=record.data, api=eda.sch_PrimitiveComponent;
    const m={id,type:"netport",net:row.net,x:row.x,y:row.y,rotation:row.rotation,mirror:row.mirror};
    if(record.type!=="COMPONENT" || d.parentId || d.lineGroup || !markerIdentity(row,m) ||
        !connectionText(m.net) || ![m.x,m.y,m.rotation].every(Number.isFinite) || typeof m.mirror!=="boolean" ||
        d.x!==m.x || d.y!==-m.y || d.rotation!==m.rotation || d.isMirror!==m.mirror) return null;
    const [listed,ports]=await Promise.all([api.getAll(undefined,false),api.getAll("netport",false)]);
    if(!Array.isArray(listed) || !Array.isArray(ports) || ports.some(r=>r?.componentType!=="netport")) return null;
    const witnesses=[listed,ports].map(rows=>rows.filter(r=>r?.primitiveId===id));
    if(witnesses.some(rows=>rows.length!==1 || !drawingUnlocked(rows[0]) || rows[0].parentPrimitiveId ||
        !drawingEqual(drawingFields("remove_net_port",row),drawingFields("remove_net_port",rows[0])))) return null;
    const allowed=new Set(["Device","Symbol","NET","Global Net Name","Name","Relevance","Description",
        "3D Model","3D Model Title","3D Model Transform"]);
    const nullable=new Set(["Description","3D Model","3D Model Title","3D Model Transform"]);
    const attrs=new Map(),removed=new Set([id]);
    for(const r of records.rows){
        if(r.data.parentId!==id) continue;
        const {key,value}=r.data;
        if(r.type!=="ATTR" || !connectionText(r.id) || !allowed.has(key) || attrs.has(key) ||
            !drawingUnlocked(r.data) || r.data.lineGroup || r.data.partId || key==="Relevance" && value!=="[]") return null;
        attrs.set(key,{id:r.id,key,value});removed.add(r.id);
    }
    if(!markerLabels([...attrs.values()].filter(a=>netLabelKey(a.key)),m.net)) return null;
    for(const [key,value,field] of [["Device",row.getState_Component?.()?.uuid,"component"],
        ["Symbol",row.getState_Symbol?.()?.uuid,"symbol"]]){
        if(!connectionText(value) || attrs.get(key)?.value!==value ||
            witnesses.some(([w])=>w[field]?.uuid!=null && w[field].uuid!==value)) return null;
    }
    if(d.partId!=null && d.partId!=="" &&
        (row.getState_SubPartName?.()!==d.partId || witnesses.some(([w])=>w.subPartName!==d.partId))) return null;
    const live=await eda.sch_PrimitiveAttribute.getAll(id);
    if(!Array.isArray(live) || live.length!==attrs.size) return null;
    for(const a of live){
        const r=attrs.get(a?.key);
        if(!r || a.primitiveId!==r.id || a.parentPrimitiveId!==id || !drawingUnlocked(a) ||
            a.value!==r.value && !(nullable.has(r.key) && r.value===null && a.value==="")) return null;
        attrs.delete(a.key);
    }
    return removed;
};
const inspectDrawingRemoval=async d=>{
    const blocked={issue:"drawing_conflict"};
    try{
        const api=drawingApi(d.kind);
        if(!["get","getAll","delete"].every(key=>typeof api?.[key]==="function"))return {issue:"drawing_unavailable"};
        const source=await eda.sys_FileManager.getDocumentSource(), records=drawingRecords(source,true);
        const record=records?.byId.get(d.id),row=await api.get(d.id);
        if(!record || !drawingUnlocked(record.data) || !drawingUnlocked(row) || row.primitiveId!==d.id || row.parentPrimitiveId ||
            record.data.lineGroup || record.data.parentId) return blocked;
        let removed;
        if(d.kind==="remove_net_port"){
            if(row.componentType!=="netport") return blocked;
            removed=await portRemovalChildren(d.id,row,record,records);
        }else{
            const shape=d.kind.slice(7),item=artworkRead(shape,row,record,d);
            if(!item || record.data.bindSchematicPageUuid) return blocked;
            removed=new Set([d.id]);
        }
        if(!removed || records.rows.some(r=>!removed.has(r.id) &&
            [r.data.parentId,r.data.lineGroup,r.data.partId].some(id=>removed.has(id))) ||
            !samePageSource(source,await eda.sys_FileManager.getDocumentSource())) return blocked;
        return {source,before:{id:d.id,fields:drawingFields(d.kind,row)},scene:removalScope(records,removed)};
    }catch{return blocked;}
};

// Only a wire independently reconciled with the page source can be excluded
// from collision checks. A deletion must leave no owner, path or child label.
const wireSourceIssue=(evidence,segments,id=null,net=null,removed=false)=>{
    if(!evidence) return "drawing_unavailable";
    if(id!==null && !(removed?evidence.wireAbsent(id):evidence.hasWire(id,segments,net)))
        return "drawing_unavailable";
    const status=evidence.wirePathStatus(segments,removed?null:id);
    if(status==="clear") return null;
    return status==="occupied"?"wire_conflict":"drawing_unavailable";
};

// A port attaches to precisely one end of one native wire. Check the entire
// wire against its source, then exclude only that wire from the point probe.
const portEndpoint=(d,wires,evidence)=>{
    const point=[[d.x,d.y,d.x,d.y]], seen=new Set();
    let endpoint=null;
    if(!Array.isArray(wires) || !evidence)return {issue:"drawing_unavailable"};
    for(const w of wires){
        const groups=wireGroups(w?.line);
        if(!groups || !connectionText(w.primitiveId) || seen.has(w.primitiveId))return {issue:"drawing_unavailable"};
        seen.add(w.primitiveId);
        for(const [x,y,u,v] of groups){
            if(!drawingCovers([x,y,u,v],d.x,d.y))continue;
            if(endpoint || w.net!==d.net || !(x===d.x && y===d.y || u===d.x && v===d.y))return {issue:"wire_conflict"};
            if(!evidence.hasWire(w.primitiveId,groups,d.net))return {issue:"drawing_unavailable"};
            endpoint=w.primitiveId;
        }
    }
    if(!endpoint)return {issue:"wire_conflict"};
    const status=evidence.wirePathStatus(point,endpoint);
    return status==="clear"?{endpoint}:{issue:status==="occupied"?"wire_conflict":"drawing_unavailable"};
};

const verifyPort=async(d,id,before,source,scene,listed,row)=>{
    const evidence=pageEvidence(source),records=drawingRecords(source,true);
    if(!drawingEqual(drawingFields(d.kind,row),[d.net,d.x,d.y,0,false]) ||
        !evidence?.matchesComponents(listed) || !partNeighborsMatch(scene,records,id,true))return false;
    const m={id,type:"netport",net:d.net,x:d.x,y:d.y,rotation:0,mirror:false};
    const native=await eda.sch_PrimitiveComponent.get(id), device=native?.getState_Component?.();
    // NetportDeviceName defines the device names. A marker's displayed
    // name, symbol name or geometric rotation cannot establish direction.
    const name={IN:"Netport-IN",OUT:"Netport-OUT",BI:"Netport-BI"}[d.direction];
    if(!markerIdentity(native,m) || !name || device?.name!==name || !connectionText(device.uuid) ||
        row.component?.uuid!=null && row.component.uuid!==device.uuid ||
        row.component?.name!=null && row.component.name!==name)return false;
    const attrs=records.rows.filter(r=>r.type==="ATTR" && r.data.parentId===id);
    const devices=attrs.filter(r=>r.data.key==="Device");
    if(devices.length!==1 || devices[0].data.value!==device.uuid)return false;
    const labels=markerLabels(attrs.filter(r=>netLabelCandidate(r.data.key))
        .map(r=>({id:r.id,key:r.data.key,value:r.data.value})),d.net);
    if(!labels || !await markerLabelsLive({...m,labels}))return false;
    const endpoint=portEndpoint(d,await eda.sch_PrimitiveWire.getAll(),evidence);
    if(!endpoint.endpoint || endpoint.endpoint!==before?.endpoint)return false;
    const contacts=await drawingContacts(d,[[d.x,d.y,d.x,d.y]],listed.filter(r=>r!==row),evidence);
    return !contacts.issue;
};

// The parent of an ATTR NO_CONNECT is a placement-local pin ID. Match its
// point against all placements before ruling out another pin with that ID.
// A retained "no" is usable only when it corroborates the live pin.
const wirePinConflicts=(marks,pins)=>{
    const key=(id,x,y)=>JSON.stringify([id,x,y]);
    const byPoint=new Map(), unresolved=new Set(), orphanPoints=new Set(), seen=new Set(), blocked=new Set();
    for(const p of pins){
        const k=key(p.pin_id,p.x,p.y);
        byPoint.set(k,byPoint.has(k)?null:p);
    }
    for(const m of marks){
        const p=Number.isFinite(m.x) && Number.isFinite(m.y) && byPoint.get(key(m.parentId,m.x,-m.y));
        if(!p){
            unresolved.add(m.parentId);
            if(m.pinId!=null) unresolved.add(m.pinId);
            if(Number.isFinite(m.x) && Number.isFinite(m.y)) orphanPoints.add(key(null,m.x,-m.y));
            continue;
        }
        if(seen.has(p) || m.value!=="no" || m.pinId!=null && m.pinId!==p.pin_id ||
            m.pinNumber!=null && m.pinNumber!==p.number) blocked.add(p);
        seen.add(p);
    }
    return p=>blocked.has(p) || unresolved.has(p.pin_id) || orphanPoints.has(key(null,p.x,p.y));
};

// Repeat the same census on readback. A stale component list can conceal a
// terminal even when the component's origin is nowhere near the route.
const drawingContacts=async(d,segments,parts,evidence)=>{
    const port=d.kind==="add_net_port", adding=d.kind==="add_wire";
    const partApi=eda.sch_PrimitiveComponent;
    const unavailable={issue:"drawing_unavailable"};
    if(!port && !evidence?.matchesComponents(parts)) return unavailable;
    const contacts=[];
    const marked=adding && evidence.pinMarks.length ? [] : null;
    const touched=[];
    const onPath=(x,y)=>segments.some(s=>drawingCovers(s,x,y));
    const devices=parts.filter(c=>c.componentType==="part");
    if(devices.length>2000 || devices.some(c=>!c.primitiveId)) return unavailable;
    if(parts.some(c=>c.componentType!=="part" && c.componentType!=="sheet" && onPath(c.x,c.y)))
        return {issue:"wire_conflict"};
    for(let i=0;i<devices.length;i+=8) {
        const batch=devices.slice(i,i+8);
        const groups=await Promise.all(batch.map(c=>partApi.getAllPinsByPrimitiveId(c.primitiveId)));
        for(const [j,pins] of groups.entries()){
            if(!Array.isArray(pins) || (!port && !pins.length)) return unavailable;
            const ids=new Set();
            for(const p of pins){
                if(!Number.isFinite(p?.x) || !Number.isFinite(p.y) || !port &&
                    (typeof p.primitiveId!=="string" || !p.primitiveId.trim() || ids.has(p.primitiveId)))
                    return unavailable;
                ids.add(p.primitiveId);
                if(marked) marked.push({pin_id:p.primitiveId,x:p.x,y:p.y,number:String(p.pinNumber??"")});
                if(!onPath(p.x,p.y)) continue;
                const component=batch[j].primitiveId;
                if(marked) touched.push(marked.at(-1));
                if(adding && evidence.separateMarks.some(m=>
                    m.x===p.x && m.y===-p.y || m.parentId===component &&
                    (m.pinId===p.primitiveId || m.pinNumber!=null && m.pinNumber===String(p.pinNumber??""))))
                    return {issue:"pin_mismatch"};
                const index=d.points?.findIndex(([x,y])=>x===p.x && y===p.y);
                if(port || p.noConnected!==false || adding && ((index!==0 && index!==d.points.length-1) ||
                    contacts.some(c=>c.x===p.x && c.y===p.y) ||
                    !d.pins.some(a=>a.component_id===component && a.pin_id===p.primitiveId)))
                    return {issue:"pin_mismatch"};
                contacts.push({component_id:component,pin_id:p.primitiveId,x:p.x,y:p.y,no_connect:p.noConnected});
            }
        }
    }
    if(marked && touched.some(wirePinConflicts(evidence.pinMarks,marked))) return {issue:"pin_mismatch"};
    if(adding && (contacts.length!==d.pins.length ||
        !d.pins.every(a=>contacts.some(c=>c.component_id===a.component_id && c.pin_id===a.pin_id))))
        return {issue:"pin_mismatch"};
    return {contacts:contacts.sort((a,b)=>a.component_id===b.component_id ?
        a.pin_id.localeCompare(b.pin_id) : a.component_id.localeCompare(b.component_id))};
};

const inspectDrawing = async d => {
    if(checkedRemoval(d)) return inspectDrawingRemoval(d);
    if(d.kind==="connect_pins") return inspectPinWire(d);
    if(["add_net_flag","remove_net_flag"].includes(d.kind)) return inspectNetFlag(d);
    if(d.kind==="add_graphics") return inspectNewGraphics(d);
    if(d.kind==="remove_arc") return inspectArcRemoval(d);
    if(["set_no_connect","renumber_parts"].includes(d.kind)) return inspectPinOrLabel(d);
    if(["move_connected_part","rename_net","reroute_wire","extend_wire","branch_wire","move_net_marker"].includes(d.kind)) return inspectConnection(d);
    if(d.kind==="adjust_annotations" || d.kind==="update_graphics") return inspectArtwork(d);
    const api=drawingApi(d.kind);
    if(!api) return {issue:"drawing_unavailable"};
    const port=d.kind.endsWith("_net_port");
    const wire=d.kind.endsWith("_wire");
    const adding=d.kind.startsWith("add_");
    const unavailable={issue:"drawing_unavailable"};
    const method=adding?(port?"createNetPort":"create"):d.kind==="rename_wire"?"modify":"delete";
    if(typeof api[method]!=="function" || typeof api.getAll!=="function") return unavailable;
    if(!wire && !port) return adding?{before:null}:unavailable;
    const source=await eda.sys_FileManager.getDocumentSource();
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
    const evidence=pageEvidence(source);
    let endpoint=null;
    let scene;
    if(port){
        const result=portEndpoint(d,wires,evidence);
        if(result.issue)return result;
        endpoint=result.endpoint;
        scene=drawingRecords(source,true);
        if(!scene || !evidence.matchesComponents(parts))return unavailable;
    }else{
        for(const w of wires){
            if(w===old)continue;
            const groups=wireGroups(w.line);
            if(!groups)return unavailable;
            if(groups.some(s=>segments.some(t=>drawingTouches(t,s))))return conflict;
        }
        const issue=wireSourceIssue(evidence,segments,old?.primitiveId,old?.net);
        if(issue) return {issue};
        if(old){
            scene=wireEditScope(drawingRecords(source,true),d.id,old);
            if(!scene)return conflict;
        }
    }
    const {issue,contacts}=await drawingContacts(d,segments,parts,evidence);
    if(issue) return {issue};
    const same_net_wires=wires.filter(w=>w!==old && w.net===(d.net??old?.net)).length;
    return {source,scene,before:{id:old?.primitiveId??null,net:old?.net??null,segments,endpoint,contacts,
        same_net_wires,scope:"Active page only. Named nets may affect other sheets."}};
};

const applyDrawing = async (d,before,matches,onDispatch=()=>{}) => {
    const inspected=await inspectDrawing(d);
    if(inspected.issue || !drawingEqual(inspected.before,before) || !await matches()) return null;
    if(d.kind==="connect_pins") d=inspected.before.wire;
    // A failed precondition cannot have changed the document. From here
    // onward a missing reply must still be treated as an uncertain write.
    onDispatch();
    if(d.kind==="remove_net_flag")
        return await parts.delete(d.id)===true ? {id:d.id,scene:inspected.scene} : null;
    const api=drawingApi(d.kind);
    if(d.kind.startsWith("remove_")) return await api.delete(d.id)===true ? {id:d.id,scene:inspected.scene} : null;
    let row;
    switch(d.kind){
        case "add_wire": {
            const lines=drawingPath(d.points);
            row=await api.create(lines.length===1?lines[0]:lines,d.net);
            break;
        }
        case "rename_wire": row=await api.modify(d.id,{net:d.net}); break;
        case "add_net_port": row=await api.createNetPort(d.direction,d.net,d.x,d.y,0,false); break;
        case "add_net_flag":
            // Creation uses the opposite angle from the getter and page source.
            row=await parts.createNetFlag(d.identification,d.net,d.x,d.y,(360-(d.rotation??0))%360,d.mirror??false);
            break;
        case "add_rectangle": row=await api.create(d.x,d.y,d.width,d.height,0,0); break;
        case "add_circle": row=await api.create(d.x,d.y,d.radius); break;
        case "add_polygon": row=await api.create(d.points.flat()); break;
        default: return null;
    }
    const id=row?.primitiveId;
    return id && (!d.id || id===d.id) ? {id,scene:inspected.scene} : null;
};

const verifyDrawing = async (d,id,before,source,scene) => {
    if(d.kind==="connect_pins"){
        if(!await verifyPinWire(d,id,before,source,scene)) return false;
        d=before.wire;
    }
    if(!id || (d.id && id!==d.id)) return false;
    if(["add_net_flag","remove_net_flag"].includes(d.kind)) return verifyNetFlag(d,id,source,scene);
    const api=drawingApi(d.kind);
    const rows=d.kind.endsWith("_net_port") ? await api.getAll(undefined,false) : await api.getAll();
    if(!Array.isArray(rows)) return false;
    const found=rows.filter(r=>r?.primitiveId===id);
    if(d.kind.endsWith("_wire")){
        const removed=d.kind==="remove_wire";
        const wanted=d.points?drawingPath(d.points):before.segments;
        const evidence=pageEvidence(source);
        if(found.length!==(removed?0:1) || wireSourceIssue(evidence,wanted,id,d.net,removed)) return false;
        const row=found[0];
        if(row && (row.net!==d.net || !drawingEqual(wireKey(wireGroups(row.line)),wireKey(wanted))))
            return false;
        if(removed || d.kind==="rename_wire"){
            const records=drawingRecords(source,true);
            if(!records || !(removed?remainingSourceMatches(scene,records):sameRemovalScope(scene,wireEditScope(records,id,row))))
                return false;
        }
        if(rows.some(w=>{
            if(w===row) return false;
            const other=wireGroups(w?.line);
            return !w?.primitiveId || !other || other.some(s=>wanted.some(t=>drawingTouches(s,t)));
        })) return false;
        const parts=await eda.sch_PrimitiveComponent.getAll(undefined,false);
        const observed=await drawingContacts(d,wanted,parts,evidence);
        return !observed.issue && drawingEqual(observed.contacts,before.contacts);
    }
    if(d.kind==="remove_arc"){
        const remaining=drawingRecords(source);
        return found.length===0 && !!remaining && !remaining.byId.has(id) &&
            Array.isArray(scene) && drawingEqual(newGraphicRows(remaining),scene);
    }
    if(checkedRemoval(d)){
        const remaining=drawingRecords(source,true);
        return found.length===0 && rows.every(r=>connectionText(r?.primitiveId)) && remainingSourceMatches(scene,remaining);
    }
    if(found.length!==1) return false;
    const row=found[0];
    const fields=drawingFields(d.kind,row);
    switch(d.kind){
        case "add_net_port": return verifyPort(d,id,before,source,scene,rows,row);
        case "add_rectangle": return drawingEqual(fields,[d.x,d.y,d.width,d.height,0,0,null]);
        case "add_circle": return drawingEqual(fields,[d.x,d.y,d.radius]);
        case "add_polygon": return drawingEqual(fields,d.points.flat()) ||
            drawingEqual(fields,[...d.points].reverse().flat());
        default:return false;
    }
};
