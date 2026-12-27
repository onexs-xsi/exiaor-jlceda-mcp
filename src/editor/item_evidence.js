// For stand-alone labels and existing parts, an updated getter alone
// cannot authorize a save. Match the same source object and its local fields.
const editItem=(raw,id)=>{
    const rows=drawingRecords(raw);
    const row=rows?.byId.get(id);
    if(!row || !drawingUnlocked(row.data)) return null;
    const fields=new Map();
    for(const candidate of rows.rows){
        const field=candidate.data;
        if(candidate.type!=="ATTR" || field.parentId!==id) continue;
        if(!fields.has(field.key)) fields.set(field.key,[]);
        fields.get(field.key).push(field);
    }
    return {...row,fields};
};
const textItemMatches=(r,o)=>{
    if(r?.type!=="TEXT" || !drawingUnlocked(r.data) || r.data.parentId || r.data.partId || r.data.lineGroup ||
        typeof o.text!=="string" || !Number.isFinite(o.x) || !Number.isFinite(o.y) ||
        r.data.value!==o.text || (r.data.rotation??0)!==(o.rotation??0))return false;
    const pairs=[["x","y"],["positionX","positionY"]].filter(([x,y])=>Object.hasOwn(r.data,x)||Object.hasOwn(r.data,y));
    return pairs.length>0 && pairs.every(([x,y])=>r.data[x]===o.x && r.data[y]===-o.y);
};
const existingItemIssue=(c,before,source)=>{
    const r=editItem(source,c.id);
    if(c.kind.endsWith("_text")){
        if(!textItemMatches(r,before)) return "item_source_conflict";
        return c.kind==="replace_text" && before.text===c.text?"no_change":null;
    }
    if(r?.type!=="COMPONENT" || !before.device_id ||
        !partGeometryMatches(r,before) || !itemField(r,"Device",before.device_id))
        return "item_source_conflict";
    if(c.kind==="remove_part")return null;
    const patch=partFields(c);
    if(patch.some(([k])=>r.fields.has(k) &&
        (r.fields.get(k).length!==1 || !drawingUnlocked(r.fields.get(k)[0])))) return "item_source_conflict";
    const changed=["x","y","rotation","mirror","designator","name","bom","pcb"]
        .some(k=>c[k]!=null && c[k]!==before[k]) ||
        Object.entries(c.properties??{}).some(([k,v])=>v!==before.properties[k]);
    return changed?null:"no_change";
};
const itemField=(r,k,v)=>{
    const rows=r.fields.get(k);
    return rows?.length===1 && rows[0].value===v;
};
const removesPageItem=c=>c.kind==="remove_part" || c.kind==="remove_text";
// Compare page records by their explicit IDs, including their native tickets.
// Keep unidentified records in order. JSON spelling and object-key order are
// serialization details; the meaning of an unknown header/body field is not.
const samePageRecord=(a,b)=>!!b && (a.line===b.line || drawingEqual([a.header,a.data],[b.header,b.data]));
const samePageNeighbors=(old,now,owned,adding)=>{
    const prior=adding?old.rows:old.rows.filter(r=>!owned(r));
    const remaining=now.rows.filter(r=>!owned(r));
    if(prior.length!==remaining.length || adding && old.rows.some(owned))return false;
    const unkeyed=remaining.filter(r=>!now.byId.has(r.id));
    let n=0;
    return prior.every(r=>samePageRecord(r,old.byId.has(r.id)?now.byId.get(r.id):unkeyed[n++])) &&
        n===unkeyed.length;
};
const partNeighborsMatch=(old,now,id,adding,metadata=null)=>{
    const target=now?.byId.get(id);
    if(!old || target?.type!=="COMPONENT" || target.data.parentId || target.data.lineGroup ||
        adding===old.byId.has(id) || !drawingEqual(old.header,now.header))return false;
    const editable=metadata && new Set(partFields(metadata).map(([key])=>key));
    const owned=r=>r.id===id || (r.type==="ATTR" && r.data.parentId===id && !r.data.lineGroup &&
        typeof r.id==="string" && !!r.id.trim() && typeof r.data.key==="string" && !!r.data.key.trim() &&
        (!editable || editable.has(r.data.key)));
    if(metadata && !samePageRecord(old.byId.get(id),target))return false;
    return samePageNeighbors(old,now,owned,adding);
};
const textLiveMatches=(row,id,record)=>row?.primitiveId===id && drawingUnlocked(row) &&
    !row.parentPrimitiveId && textItemMatches(record,{text:row.content,x:row.x,y:row.y,rotation:row.rotation});
const nativeTextWitness=async(api,id,record,listed)=>{
    const hits=listed.filter(row=>row?.primitiveId===id);
    return hits.length===1 && textLiveMatches(hits[0],id,record) &&
        textLiveMatches(await api.get(id),id,record);
};
const textWriteScene=async(api,c,source)=>{
    const records=drawingRecords(source,true), listed=await api.getAll();
    if(!records || !Array.isArray(listed))return null;
    if(c.kind==="add_text"){
        const liveIds=new Set();
        for(const t of listed){
            if(typeof t?.primitiveId!=="string" || !t.primitiveId.trim() || liveIds.has(t.primitiveId))return null;
            liveIds.add(t.primitiveId);
        }
        return {records,liveIds};
    }
    const target=records.byId.get(c.id);
    return target && target.data.value!==c.text && await nativeTextWitness(api,c.id,target,listed)?{records}:null;
};
const verifyTextWrite=async(api,c,id,before,source)=>{
    if(typeof id!=="string" || !id.trim())return false;
    const now=drawingRecords(source,true),old=before.records,target=now?.byId.get(id);
    const adding=c.kind==="add_text";
    if(!target || !drawingEqual(old.header,now.header) || !samePageNeighbors(old,now,r=>r.id===id,adding))return false;
    if(adding){
        if(before.liveIds.has(id) || !textItemMatches(target,c))return false;
    }else{
        const previous=old.byId.get(id);
        if(id!==c.id || previous?.type!=="TEXT" || !drawingEqual(previous.header,target.header) ||
            !drawingEqual(target.data,{...previous.data,value:c.text}))return false;
    }
    const listed=await api.getAll();
    return Array.isArray(listed) && await nativeTextWitness(api,id,target,listed);
};
const changesPartPose=(c,p)=>c.kind==="update_part" &&
    ["x","y","rotation","mirror"].some(k=>c[k]!=null && c[k]!==p[k]);
// Track each actual placed pin. Translation needs no catalog or symbol unit.
// Rotate getter offsets in page coordinates, undoing the current mirror first.
const partPinMotion=(c,p)=>{
    if(!Array.isArray(p.pins)||!p.pins.length||p.pins.length>512 ||
        ![p.x,p.y,p.rotation].every(Number.isFinite)||typeof p.mirror!=="boolean")return null;
    const angle=(((c.rotation??p.rotation)-p.rotation)%360+360)%360;
    if(![0,90,180,270].includes(angle))return null;
    const [a,b]=[[1,0],[0,1],[-1,0],[0,-1]][angle/90],mirror=c.mirror??p.mirror;
    const motion=new Map();
    for(const pin of p.pins){
        if(typeof pin.id!=="string" || !pin.id.trim() || motion.has(pin.id) ||
            ![pin.x,pin.y].every(Number.isFinite) || typeof pin.no_connect!=="boolean")return null;
        const x=(pin.x-p.x)*(p.mirror?-1:1),y=pin.y-p.y;
        const to=angle===0 && p.mirror===mirror ?
            [pin.x+((c.x??p.x)-p.x),pin.y+((c.y??p.y)-p.y)] :
            [(c.x??p.x)+(mirror?-1:1)*(a*x-b*y),(c.y??p.y)+b*x+a*y];
        if(!to.every(Number.isFinite))return null;
        motion.set(pin.id,{pin,to});
    }
    return motion;
};
const isolatedPartPose=async(c,p,source,after=false)=>{
    try{
        const motion=partPinMotion(c,p),evidence=pageEvidence(source);
        if(!motion || !evidence)return false;
        const sites=new Map();
        for(const {pin,to} of motion.values()){
            if(pin.x===to[0] && pin.y===to[1])continue;
            for(const [x,y] of [[pin.x,pin.y],to])sites.set(JSON.stringify([x,y]),[x,y,x,y]);
        }
        const probes=[...sites.values()];
        if(probes.length && evidence.wirePathStatus(probes,null,true)!=="clear")return false;
        const here=async()=>{
            const d=await active();
            return d?.documentType===1 && d.uuid===page.uuid && d.tabId===current.tabId && d.parentProjectUuid===uuid;
        };
        if(!await here())return false;
        const [rows,wires]=await Promise.all([parts.getAll(undefined,false),eda.sch_PrimitiveWire.getAll()]);
        if(!evidence.matchesComponents(rows)||!Array.isArray(wires)||!rows.some(r=>r.primitiveId===c.id&&r.componentType==="part"))return false;
        let spans=0;
        for(const w of wires){
            const path=wireGroups(w?.line);
            if(!path || (spans+=path.length)>50000 || spans*probes.length>2000000 ||
                path.some(s=>probes.some(t=>drawingTouches(s,t))))return false;
        }
        const onSite=(x,y)=>sites.has(JSON.stringify([x,y]));
        if(rows.some(r=>r.componentType!=="part" && r.componentType!=="sheet" && onSite(r.x,r.y)))return false;
        const owners=rows.filter(r=>r.componentType==="part");
        if(owners.length>2000)return false;
        let count=0;
        for(let i=0;i<owners.length;i+=8){
            if(!await here())return false;
            const group=owners.slice(i,i+8),lists=await Promise.all(group.map(r=>parts.getAllPinsByPrimitiveId(r.primitiveId)));
            for(const [j,list] of lists.entries()){
                const selected=group[j].primitiveId===c.id;
                if(!Array.isArray(list)||!list.length||(count+=list.length)>50000 || selected && list.length!==motion.size)return false;
                const ids=new Set();
                for(const pin of list){
                    if(typeof pin?.primitiveId!=="string" || !pin.primitiveId.trim() || ids.has(pin.primitiveId) ||
                        ![pin.x,pin.y].every(Number.isFinite))return false;
                    ids.add(pin.primitiveId);
                    if(!selected){if(onSite(pin.x,pin.y))return false;continue;}
                    const m=motion.get(pin.primitiveId);
                    if(!m || pin.pinNumber!==m.pin.number || pin.noConnected!==m.pin.no_connect ||
                        pin.x!==(after?m.to[0]:m.pin.x) || pin.y!==(after?m.to[1]:m.pin.y))return false;
                }
            }
        }
        return await here();
    }catch{return false;}
};
// For an unmodified placement 4.1.140 can synthesize the default PCB
// layer in the getter. It is not a source record and grants no extra
// deletion rights. Reject a real record, inbound reference or placement.
const inheritedPcbLayer=(a,item,records,attrs)=>
    a.key==="PCB Layer" && a.value==="Default" && item.otherProperty?.["PCB Layer"]===a.value &&
    typeof a.primitiveId==="string" && !!a.primitiveId.trim() && !records.byId.has(a.primitiveId) &&
    ![...attrs.values()].some(d=>d.key===a.key) &&
    !records.rows.some(r=>[r.data.parentId,r.data.lineGroup,r.data.partId].includes(a.primitiveId)) &&
    a.x===null && a.y===0 && a.rotation===null && a.keyVisible===null && a.valueVisible===null;
// A delete may affect the owner and its verified direct attributes only.
// Keep unrelated source lines in this invocation, outside the public plan.
const inspectedItemRemoval=async(c,before,source)=>{
    try{
        const records=drawingRecords(source,true), target=records?.byId.get(c.id);
        if(!target || !drawingUnlocked(target.data) || target.data.parentId || target.data.lineGroup) return null;
        const removed=new Set([c.id]), attrs=new Map();
        for(const r of records.rows){
            if(r.data.parentId!==c.id) continue;
            if(c.kind!=="remove_part" || r.type!=="ATTR" || !r.id || records.byId.get(r.id)!==r ||
                !drawingUnlocked(r.data) || r.data.lineGroup || r.data.partId) return null;
            removed.add(r.id);attrs.set(r.id,r.data);
        }
        if(records.rows.some(r=>!removed.has(r.id) &&
            [r.data.parentId,r.data.lineGroup,r.data.partId].some(id=>removed.has(id)))) return null;
        if(c.kind==="remove_part"){
            if(target.type!=="COMPONENT" || (target.data.partId??"")!==(before.unit??"")) return null;
            let placeholder=false;
            const identity=new Map([["Device",before.device_id],["Symbol",before.symbol_id],
                ["Unique ID",before.unique_id],["Designator",before.designator]]);
            for(const [key,value] of identity){
                const fields=[...attrs.values()].filter(a=>a.key===key);
                // A newly placed 4.1.140 part can have a real, explicitly
                // empty "Unique ID" attribute. Its page primitive ID is still
                // exact. Never treat a missing field or whitespace as empty.
                const pending=key==="Unique ID" && value==="";
                if(typeof value!=="string" || (!pending && !value.trim()) || fields.length!==1)return null;
                if(key==="Designator" && before.unique_id==="" && fields[0].value===null &&
                    /^[A-Za-z]+\?$/.test(value))placeholder=true;
                else if(fields[0].value!==value)return null;
            }
            const [placed,children]=await Promise.all([parts.getAll("part",false),eda.sch_PrimitiveAttribute.getAll(c.id)]);
            if(!Array.isArray(placed) || !Array.isArray(children) ||
                children.length<attrs.size || children.length>attrs.size+Number(placeholder))return null;
            const matches=placed.filter(p=>p?.primitiveId===c.id), item=matches[0];
            if(matches.length!==1 || item.componentType!=="part" || !drawingUnlocked(item) || item.parentPrimitiveId ||
                item.uniqueId!==before.unique_id || item.designator!==before.designator ||
                item.component?.uuid!==before.device_id || item.symbol?.uuid!==before.symbol_id ||
                (item.subPartName??"")!==(before.unit??"") || !partGeometryMatches(target,item)) return null;
            const seen=new Set();
            for(const a of children){
                if(!a || a.parentPrimitiveId!==c.id || !drawingUnlocked(a) || seen.has(a.primitiveId))return null;
                const source=attrs.get(a.primitiveId);
                if(!source){
                    if(!placeholder || !inheritedPcbLayer(a,item,records,attrs))return null;
                    continue;
                }
                // The native attribute must identify the same part, including
                // its pending label. Other fields can have inherited values.
                if(source.key!==a.key || identity.has(a.key) && a.value!==identity.get(a.key))return null;
                seen.add(a.primitiveId);
            }
            if(seen.size!==attrs.size)return null;
        }else{
            const all=await eda.sch_PrimitiveText.getAll();
            if(!Array.isArray(all))return null;
            const rows=all.filter(p=>p?.primitiveId===c.id), p=rows[0];
            if(rows.length!==1 || !drawingUnlocked(p) || p.parentPrimitiveId ||
                !textItemMatches(target,{text:p.content,x:p.x,y:p.y,rotation:p.rotation})) return null;
        }
        return removalScope(records,removed);
    }catch{return null;}
};
const partFields=c=>[
    ["Designator",c.designator],["Name",c.name],
    ["Add into BOM",c.bom==null?null:c.bom?"yes":"no"],
    ["Convert to PCB",c.pcb==null?null:c.pcb?"yes":"no"],
    ...Object.entries(c.properties??{})
].filter(([,v])=>v!=null);
const partGeometryMatches=(r,w)=>r.data.x===w.x && r.data.y===-w.y &&
    r.data.rotation===w.rotation && r.data.isMirror===w.mirror;
const itemEditMatches=(c,id,before,after,oldPart,removal)=>{
    const rows=drawingRecords(after,removesPageItem(c));
    if(!rows) return false;
    if(removesPageItem(c)) return remainingSourceMatches(removal,rows);
    const r=editItem(after,id);
    const old=editItem(before,id);
    if(!old || !r || old.type!==r.type) return false;
    if(c.kind!=="update_part" || r.type!=="COMPONENT" ||
        old.data.partId!==r.data.partId || !itemField(r,"Device",oldPart.device_id)) return false;
    const patch=partFields(c), requested=new Set(patch.map(([k])=>k));
    // Moving a placement may move its attribute artwork. Its unrequested
    // electrical, catalog and custom attribute values still belong to it.
    if(changesPartPose(c,oldPart)){
        for(const k of new Set([...old.fields.keys(),...r.fields.keys()])){
            if(requested.has(k))continue;
            const values=fields=>fields.get(k)?.map(a=>a.value);
            if(!drawingEqual(values(old.fields),values(r.fields)))return false;
        }
    }
    return partGeometryMatches(r,{x:c.x??oldPart.x,y:c.y??oldPart.y,
        rotation:c.rotation??oldPart.rotation,mirror:c.mirror??oldPart.mirror}) &&
        patch.every(([k,v])=>itemField(r,k,v));
};
