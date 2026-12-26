// All observations belong to one active page. Source rows, credentials,
// library fields and unrelated attributes are never returned as an inventory.
const detailText=s=>typeof s==="string" && !!s.trim();
const detailApi=(p,name)=>{
    const key=name[0].toLowerCase()+name.slice(1);
    if(p?.[key]!==undefined) return p[key];
    const getter=p?.["getState_"+name];
    return typeof getter==="function"?getter.call(p):null;
};
const detailPoint=(x,y)=>Number.isFinite(x) && Number.isFinite(y);
const detailFlag=v=>typeof v==="boolean"?v:null;
const detailUnlocked=d=>d && [false,0,null,undefined].includes(d.locked) &&
    [false,0,null,undefined].includes(d.isLocked) && ["",0,null,undefined].includes(d.groupId);
const detailResult=(rows,evidence={})=>({view:query.view,units:{xy:"10 mil",rotation:"deg"},
    ...evidence,...slice(rows)});
const detailRecords=body=>{
    const rows=[], byId=new Map();
    const lines=body.trimEnd().split("\n");
    for(const [i,raw] of lines.entries()){
        const line=raw.trimEnd();
        if(!line) continue;
        if(!line.endsWith("|") && i!==lines.length-1) return null;
        const [header,fields]=sourceFields(line);
        const {type,id}=sourceHeaderObject(header);
        if(!detailText(type) || type==="DOCHEAD") return null;
        const record={type,id,fields};
        rows.push(record);
        if(!detailText(id)) continue;
        if(byId.has(id)) return null;
        byId.set(id,record);
    }
    return {rows,byId};
};
const detailData=r=>sourceHeaderObject(r.fields.replace(/\|$/,""));

const detailAnnotations=async records=>{
    const id=query.parent_id, parent=records.byId.get(id);
    const wire=parent?.type==="WIRE";
    const absent={issue:"annotation_parent_missing"}, unavailable={issue:"annotation_unavailable"};
    if(!wire && parent?.type!=="COMPONENT") return absent;
    try{
        const api=eda.sch_PrimitiveAttribute;
        if(typeof api?.getAll!=="function") return unavailable;
        const host=wire?eda.sch_PrimitiveWire:eda.sch_PrimitiveComponent;
        const owner=await host.get(id);
        if(owner?.primitiveId!==id || !wire && owner.componentType!=="part") return absent;
        const keys=(wire?["NET"]:["Designator","Name"]).filter(k=>query.key==null || query.key===k);
        const targets=[], ownerData=detailData(parent);
        let unlocked=detailUnlocked(ownerData);
        for(const row of records.rows){
            if(row.type==="LINE" && wire){
                const line=detailData(row);
                if(line.lineGroup===id && !detailUnlocked(line)) unlocked=false;
            }
            if(row.type!=="ATTR") continue;
            const data=detailData(row);
            if(data.parentId===id && keys.includes(data.key)) targets.push({id:row.id,s:data});
        }
        const list=await api.getAll(id);
        if(!Array.isArray(list)) return unavailable;
        const actual=[];
        for(const p of list){
            const key=detailApi(p,"Key");
            if(!keys.includes(key)) continue;
            if(detailApi(p,"ParentPrimitiveId")!==id) return unavailable;
            const attrId=detailApi(p,"PrimitiveId");
            if(!detailText(attrId)) return unavailable;
            actual.push({id:attrId,key,p});
        }
        // A getter-only row or a source-only row is evidence of disagreement.
        // Keep empty results distinguishable from missing native observations.
        const out=[];
        for(const {id:attrId,key,p} of actual){
            if(query.id!=null && query.id!==attrId) continue;
            const x=detailApi(p,"X"), y=detailApi(p,"Y"), angle=detailApi(p,"Rotation");
            const keyVisible=detailFlag(detailApi(p,"KeyVisible")), valueVisible=detailFlag(detailApi(p,"ValueVisible"));
            const value=detailApi(p,"Value"), text=typeof value==="string";
            const ownerValue=wire?owner.net:key==="Designator"?owner.designator:owner.name;
            const same=targets.filter(t=>t.s.key===key);
            const count=actual.filter(t=>t.key===key).length;
            const s=same.find(t=>t.id===attrId)?.s;
            const complete=!!s && text && s.value===value && (s.keyVisible??null)===keyVisible &&
                (s.valueVisible??null)===valueVisible && (s.rotation??null)===angle &&
                (detailPoint(x,y) && s.x===x && s.y===-y || x===null && y===null && s.x===null && s.y===null);
            out.push({id:attrId,parent_id:id,parent_type:wire?"wire":"part",key,
                value:text?value:null,x:x??null,y:y??null,rotation:angle??null,
                key_visible:keyVisible,value_visible:valueVisible,
                visibility_known:keyVisible!==null && valueVisible!==null,
                unique_key:count===1 && same.length===1,source_matches:complete,
                owner_value_matches:text && ownerValue===value,
                unlocked:!!s && unlocked && detailUnlocked(s)});
        }
        const missing=targets.filter(t=>(query.id==null || query.id===t.id) &&
            !actual.some(r=>r.id===t.id && r.key===t.s.key)).length;
        if(missing) return unavailable;
        return detailResult(out,{parent_id:id,scope:"Existing Designator/Name on one part or NET on one wire. Null visibility is unknown. Native values can be placeholders. An edit preview rechecks identity, value, locks and geometry."});
    }catch{ return unavailable; }
};

// A coincident wire observation is for geometric review only. Missing getter
// data or unsupported segment formats must never look like zero contacts.
const detailWireIndex=async(records,wireNames=null)=>{
    let rows;
    try{ rows=await eda.sch_PrimitiveWire.getAll(); }catch{ return null; }
    const segments=[];
    const lines=new Map(), groups=new Map();
    for(const row of records.rows){
        if(row.type==="WIRE"){
            if(!detailText(row.id)) return null;
            groups.set(row.id,detailData(row).dots??[]);
        }
        if(row.type==="LINE"){
            const line=detailData(row);
            if(!detailText(line.lineGroup)) continue;
            const {startX:x,startY:y,endX:u,endY:v}=line;
            if(![x,y,u,v].every(Number.isFinite) || !records.byId.has(line.lineGroup)) return null;
            if(!lines.has(line.lineGroup)) lines.set(line.lineGroup,[]);
            lines.get(line.lineGroup).push([x,-y,u,-v]);
        }
    }
    if(!Array.isArray(rows) || rows.length!==groups.size) return null;
    const normalized=groups=>JSON.stringify(groups.map(([x,y,u,v])=>
        x>u || x===u && y>v?[u,v,x,y]:[x,y,u,v]).sort());
    for(const row of rows){
        const id=row?.primitiveId, xy=row?.line;
        if(wireNames && (typeof row?.getState_Net!=="function" || row.getState_Net()===row.net))
            wireNames.set(id,row?.net);
        const paths=groups.get(id), spans=lines.get(id)??[];
        if(!groups.delete(id) || !Array.isArray(paths) || !Array.isArray(xy) || !xy.length ||
            xy.length%4 || !xy.every(Number.isFinite) || segments.length+xy.length/4>50000) return null;
        if(paths.length && spans.length) return null;
        for(const path of paths){
            if(!Array.isArray(path) || path.length<4 || path.length%2 ||
                !path.every(Number.isFinite) || spans.length+path.length/2-1>xy.length/4) return null;
            for(let i=2;i<path.length;i+=2)
                spans.push([path[i-2],-path[i-1],path[i],-path[i+1]]);
        }
        const live=[];
        for(let i=0;i<xy.length;i+=4){
            const span=xy.slice(i,i+4);
            live.push(span);
            segments.push([id,...span]);
        }
        if(normalized(live)!==normalized(spans)) return null;
    }
    return segments;
};
const detailContacts=(segments,p)=>{
    if(!segments || !detailPoint(p.x,p.y)) return null;
    const ids=new Set();
    for(const [id,x,y,u,v] of segments){
        if(p.x<Math.min(x,u) || p.x>Math.max(x,u) || p.y<Math.min(y,v) || p.y>Math.max(y,v)) continue;
        if(x!==u && y!==v || x===u && y===v) return null;
        ids.add(id);
    }
    return {count:ids.size,ids:[...ids].sort().slice(0,8),truncated:ids.size>8};
};

// Marker origins are only observed contact coordinates. The component API
// exposes no independent port-direction discriminator for these placements.
const detailNetMarkers=async records=>{
    const rows=await eda.sch_PrimitiveComponent.getAll(undefined,false);
    if(!Array.isArray(rows)) return {issue:"inventory_unavailable"};
    const names=new Map(), out=[];
    const seen=new Set(records.rows.filter(r=>r.type==="COMPONENT").map(r=>r.id));
    for(const record of records.rows){
        if(record.type!=="ATTR") continue;
        const d=detailData(record);
        if(typeof d.key!=="string" || !/^(NET|NAME|GLOBALNETNAME|NETNAME|NETLABEL|NETALIAS|ALIAS)$/.test(
            d.key.replace(/[ _-]/g,"").trim().toUpperCase())) continue;
        if(!names.has(d.parentId)) names.set(d.parentId,[]);
        names.get(d.parentId).push({key:d.key,value:d.value,id:record.id,unlocked:detailUnlocked(d)});
    }
    for(const r of rows){
        const id=r?.primitiveId;
        if(!detailText(id) || !seen.delete(id)) return {issue:"inventory_unavailable"};
        if(!["netport","netflag"].includes(r.componentType) ||
            query.id!=null && id!==query.id || query.net!=null && r.net!==query.net) continue;
        const body=detailData(records.byId.get(id)), labels=names.get(id);
        const name=detailText(r.net) ? r.net : null;
        const keys=(labels??[]).map(a=>a.key).sort();
        const named=keys.length===1 && keys[0]==="NET" ||
            keys.length===2 && keys[0]==="Global Net Name" && keys[1]==="Name";
        const geometry=detailPoint(body.x,body.y) && r.x===body.x && r.y===-body.y &&
            Number.isFinite(r.rotation) && r.rotation===body.rotation &&
            typeof r.mirror==="boolean" && r.mirror===body.isMirror;
        out.push({id,type:r.componentType,net:name,x:r.x??null,y:r.y??null,
            rotation:r.rotation??null,mirror:detailFlag(r.mirror),
            label_keys:keys,source_matches:geometry && !!name && named &&
                labels.every(l=>detailText(l.id) && l.value===name),
            unlocked:detailUnlocked(body) && !!labels?.every(l=>l.unlocked)});
    }
    if(seen.size) return {issue:"inventory_unavailable"};
    const scoped=slice(out);
    const wireNames=new Map();
    const segments=scoped.items.length?await detailWireIndex(records,wireNames):null;
    for(const item of scoped.items){
        item.wire_id=null;
        item.wire_contacts=detailContacts(segments,item);
        if(!item.source_matches || item.wire_contacts?.count!==1) continue;
        const [wire]=item.wire_contacts.ids;
        const owners=names.get(wire)?.filter(a=>a.key!=="NET" || a.value!=="");
        if(wireNames.get(wire)!==item.net || owners?.length!==1 ||
            owners[0].key!=="NET" || owners[0].value!==item.net) continue;
        const hits=segments.filter(([key,x,y,u,v])=>key===wire && Math.min(x,u)<=item.x &&
            item.x<=Math.max(x,u) && Math.min(y,v)<=item.y && item.y<=Math.max(y,v));
        if(hits.length!==1) continue;
        const [,x,y,u,v]=hits[0];
        if(item.x===x && item.y===y || item.x===u && item.y===v) item.wire_id=wire;
    }
    return {view:query.view,units:{xy:"10 mil",rotation:"deg"},...scoped,
        scope:"Active-page native net ports and flags. wire_id identifies one observed same-name endpoint. Preview checks pins and neighbors. No direction, flag classification, netlist or cross-page proof inferred."};
};

const detailMarker=(pin,list)=>{
    if(!list.length) return {state:"not_observed"};
    if(list.length!==1) return {state:"ambiguous"};
    const {id,data:m}=list[0];
    if(m.key==="NO_CONNECT" && (m.parentId!==pin.pin_id || !["yes","no"].includes(m.value) ||
        pin.no_connect!==(m.value==="yes") || m.x!==pin.x || m.y!==-pin.y)) return {state:"ambiguous"};
    if(!detailText(id) || m.key!=="NO_CONNECT" && m.pinId==null && m.pinNumber==null ||
        m.pinId!=null && m.pinId!==pin.pin_id || m.pinNumber!=null && m.pinNumber!==pin.number ||
        (m.x!=null || m.y!=null) && (m.x!==pin.x || m.y!==-pin.y)) return {state:"ambiguous"};
    return {state:"identified",id};
};
const detailPinFlags=async records=>{
    const absent={issue:"no_pin_data"};
    const large={issue:"inventory_too_large"};
    const api=eda.sch_PrimitiveComponent;
    const all=await api.getAll(undefined,false);
    if(!Array.isArray(all)) return absent;
    const selected=all.filter(c=>c.componentType==="part" && (query.component_id==null || query.component_id===c.primitiveId));
    if(query.component_id!=null && selected.length!==1) return {issue:"component_missing"};
    if(selected.length>2000) return large;
    if(query.component_id==null){
        const declared=new Set(records.rows.filter(r=>r.type==="COMPONENT").map(r=>r.id));
        if(all.length!==declared.size || all.some(p=>!detailText(p?.primitiveId) || !declared.delete(p.primitiveId))) return absent;
    }
    const owners=new Set(), flags=new Map();
    for(const c of selected){
        const id=c.primitiveId, raw=records.byId.get(id);
        if(!detailText(id) || owners.has(id) || raw?.type!=="COMPONENT") return absent;
        const part=detailData(raw);
        if(!detailPoint(c.x,c.y) || !detailPoint(part.x,part.y) || c.x!==part.x || c.y!==-part.y) return absent;
        owners.add(id);
        flags.set(id,[]);
    }
    const pinAttributes=new Map();
    let unresolved=0;
    for(const record of records.rows){
        if(record.type==="ATTR"){
            const data=detailData(record);
            if(data.key!=="NO_CONNECT") continue;
            if(!detailText(data.parentId)){unresolved++;continue;}
            if(!pinAttributes.has(data.parentId)) pinAttributes.set(data.parentId,[]);
            pinAttributes.get(data.parentId).push({id:record.id,data});
            continue;
        }
        if(record.type!=="NO_CONNECT") continue;
        const data=detailData(record);
        if(owners.has(data.parentId)) flags.get(data.parentId).push({id:record.id,data});
        else if(!detailText(data.parentId)) unresolved++;
    }
    const pins=[], contacts=new Map();
    let uncertain=0, examined=0;
    for(let start=0;start<selected.length;start+=8){
        const batch=selected.slice(start,start+8);
        const lists=await Promise.all(batch.map(c=>api.getAllPinsByPrimitiveId(c.primitiveId)));
        for(const [i,group] of lists.entries()){
            const c=batch[i], id=c.primitiveId, ids=new Set();
            if(!Array.isArray(group) || !group.length) return absent;
            if((examined+=group.length)>50000) return large;
            const markers=flags.get(id);
            for(const p of group){
                if(!detailText(p?.primitiveId) || ids.has(p.primitiveId) || !detailPoint(p.x,p.y)) return absent;
                ids.add(p.primitiveId);
                const location=JSON.stringify([p.x,p.y]);
                contacts.set(location,(contacts.get(location)??0)+1);
                if(query.id!=null && p.primitiveId!==query.id) continue;
                const mark=detailFlag(p.noConnected);
                if(mark===null) uncertain++;
                if(query.marked!=null && mark!==query.marked) continue;
                const number=String(p.pinNumber??"");
                const pin={id:p.primitiveId,pin_id:p.primitiveId,component_id:id,
                    designator:c.designator,number,x:p.x,y:p.y,no_connect:mark};
                pin.marker=detailMarker(pin,markers.filter(({data:d})=>
                    d.pinId===pin.pin_id || d.pinNumber===number).concat(pinAttributes.get(pin.pin_id)??[]));
                pins.push(pin);
            }
        }
    }
    const subset=slice(pins);
    const wires=subset.items.length?await detailWireIndex(records):null;
    for(const p of subset.items){
        p.other_observed_pins=contacts.get(JSON.stringify([p.x,p.y]))-1;
        p.wire_contacts=detailContacts(wires,p);
    }
    return {view:query.view,units:{xy:"10 mil"},...subset,parts_checked:selected.length,
        pins_checked:examined,unknown_flags:uncertain,unbound_markers:unresolved,
        scope:"No-connect from ordinary live pins. Marker ownership requires a matching explicit source record. Contacts use observed wire segments and pins of the requested parts only. Null contacts mean unavailable. Review schematic.audit and schematic.drc separately."};
};

return readPage(async()=>{
    try{
        const first=await eda.sys_FileManager.getDocumentSource();
        const {body}=sourceDocument(first,page.uuid,"SCH_PAGE");
        const records=detailRecords(body);
        if(!records) return {issue:"inventory_unavailable"};
        const result=query.view==="annotations" ? await detailAnnotations(records) :
            query.view==="net_markers" ? await detailNetMarkers(records) :
            query.view==="no_connect" ? await detailPinFlags(records) : await detailLayout(records);
        const last=await eda.sys_FileManager.getDocumentSource();
        if(sourceDocument(last,page.uuid,"SCH_PAGE").body!==body || guardSource(first)!==guardSource(last)) return {issue:"inventory_changed"};
        return result;
    }catch{ return {issue:"inventory_unavailable"}; }
});
