// The native wire API reports independent quadruples, sometimes in a different
// order from the source. Keep comparisons independent of order and direction.
// A matching name or a touching bounding box alone cannot identify a circuit.
const connectionText=s=>typeof s==="string" && !!s.trim();
const connectionOrder=(a,b)=>a.id<b.id?-1:a.id>b.id?1:0;
const connectionPin=(p,q)=>p.component_id===q.component_id && p.pin_id===q.pin_id;
const connectionPoint=(a,b)=>a.x===b.x && a.y===b.y;
// A native flag carries two observed labels. Renaming the visible one
// alone would leave a hidden alias. A single explicit NET is also witnessed.
const markerLabels=(rows,name)=>{
    if(!connectionText(name) || !rows?.length || rows.length>2 ||
        rows.some(r=>r.value!==name || !connectionText(r.id))) return null;
    const keys=rows.map(r=>r.key).sort();
    if(!drawingEqual(keys,["NET"]) && !drawingEqual(keys,["Global Net Name","Name"])) return null;
    return rows.map(({id,key,visible})=>({id,key,value_visible:visible})).sort(connectionOrder);
};
const markerLabelsLive=async (m,observed)=>{
    const entries=observed??await eda.sch_PrimitiveAttribute.getAll(m.id);
    if(!Array.isArray(entries)) return false;
    const owned=entries.filter(a=>netLabelCandidate(a?.key));
    return owned.length===m.labels.length && m.labels.every(w=>owned.filter(a=>
        a.primitiveId===w.id && a.parentPrimitiveId===m.id && a.key===w.key &&
        a.value===m.net).length===1);
};
const netLabelKey=k=>["NET","Name","Global Net Name"].includes(k);
// Variants and possible aliases are evidence of ambiguity only. Never patch
// them as if they were one of the three exact, witnessed native keys.
const netLabelCandidate=k=>typeof k==="string" &&
    /^(NET|NAME|GLOBALNETNAME|NETNAME|NETLABEL|NETALIAS|ALIAS)$/.test(k.replace(/[ _-]/g,"").trim().toUpperCase());
const connectionScope=async()=>{
    const pages=await eda.dmt_Schematic.getAllSchematicPagesInfo();
    if(!page.parentSchematicUuid || !Array.isArray(pages)) return false;
    const siblings=pages.filter(p=>p.parentSchematicUuid===page.parentSchematicUuid);
    return siblings.length===1 && siblings[0].uuid===page.uuid;
};

// Reconcile the entire electrical inventory, including neighbors that the caller
// did not select. Only declared primitives go into the public preview.
const connectionScene=async(source,edit,created=null)=>{
    const rename=edit.kind==="rename_net", renumber=edit.kind==="renumber_parts";
    const flag=edit.kind==="set_no_connect", moving=edit.kind==="move_connected_part";
    const marker=edit.kind==="move_net_marker";
    const linking=edit.kind==="connect_pins" || edit.kind==="branch_wire";
    const declared=new Set(rename ? edit.wire_ids : moving ? edit.wires.map(w=>w.id) :
        ["reroute_wire","extend_wire","branch_wire"].includes(edit.kind) ? [edit.id] : []);
    const markerKeys=new Set(rename?edit.marker_ids??[]:[]);
    const markerLabelsByOwner=new Map();
    const labels=new Set(renumber?edit.items.map(item=>item.id):[]);
    const labelIds=new Map();
    const protectedRows=[], pinMarks=[];
    let flagRow=null, pinAttribute=null, relevanceSeen=false;
    const records=drawingRecords(source);
    if(!records) return null;
    // Moving a part can renumber the attached wire's NET and empty Relevance
    // display rows, even before the first path edit. Only normalize that exact
    // pair, preserving both identities, their relative order and all values.
    const displayOrder=new Map();
    if(moving){
        const children=new Map();
        for(const {type,data} of records.rows){
            if(type!=="ATTR" || !declared.has(data.parentId)) continue;
            if(!children.has(data.parentId)) children.set(data.parentId,[]);
            children.get(data.parentId).push(data);
        }
        for(const attrs of children.values()){
            if(attrs.length!==2 || !attrs.every(a=>Number.isSafeInteger(a.zIndex) && a.zIndex>=0)) continue;
            const net=attrs.find(a=>a.key==="NET" && connectionText(a.value));
            const link=attrs.find(a=>a.key==="Relevance" && a.value==="[]");
            if(net && link && net.zIndex>link.zIndex){
                displayOrder.set(net,1);
                displayOrder.set(link,0);
            }
        }
    }
    const components=new Map(), groups=new Map(), lines=new Map(), fields=new Map();
    for(const {type,id,data:d} of records.rows){
        // In current documents the native marker is an ATTR on the placed
        // pin itself. Its coordinates and live flag must agree independently.
        if(!flag && type==="ATTR" && d.key==="NO_CONNECT") pinMarks.push(d);
        if(flag && type==="ATTR" && d.key==="NO_CONNECT" && d.parentId===edit.pin_id){
            if(flagRow || !drawingUnlocked(d) || !connectionText(id) || !["yes","no"].includes(d.value) ||
                !Number.isFinite(d.x) || !Number.isFinite(d.y) ||
                d.pinId!=null && d.pinId!==edit.pin_id ||
                d.pinNumber!=null && d.pinNumber!==edit.number) return null;
            flagRow=d;
            // Clearing a mark on this host preserves the same row with value no.
            pinAttribute={id,data:{...d}};
            delete pinAttribute.data.value;
            continue;
        }
        if(type==="NO_CONNECT" && flag){
            // Accept only an explicitly owned native pin record. Do not assume
            // that an unbound mark or an arbitrary nearby glyph belongs to us.
            if(flagRow || !drawingUnlocked(d) || d.parentId!==edit.component_id ||
                !connectionText(id) || d.pinId==null && d.pinNumber==null ||
                d.pinId!=null && d.pinId!==edit.pin_id ||
                d.pinNumber!=null && d.pinNumber!==edit.number) return null;
            flagRow=d;
            continue;
        }
        if(type==="_NETLABEL_" || type==="ATTR" && d.key==="_NETLABEL_") return null;
        if(type.startsWith("BUS") || ["NO_CONNECT","JUNCTION","NETLABEL","PORT"].includes(type)) return null;
        const moved=(moving || marker) && (id===edit.id || d.parentId===edit.id);
        const netOwner=markerKeys.has(id) || markerKeys.has(d.parentId);
        const routed=declared.has(id) || declared.has(d.lineGroup) || declared.has(d.parentId);
        if(marker && [id,d.lineGroup,d.parentId].includes(edit.wire_id) && !drawingUnlocked(d)) return null;
        const relabeled=type==="ATTR" && labels.has(d.parentId) && d.key==="Designator";
        if(relabeled) labelIds.set(d.parentId,id);
        const owner=labels.has(id) || flag && id===edit.component_id;
        if((moved || routed || owner || relabeled || netOwner) && !drawingUnlocked(d)) return null;
        // Preserve parent bindings, values, locks and styles. A wire edit can
        // regenerate LINE rows. A part move can reposition its printed labels.
        const stable={...d};
        if(displayOrder.has(d)) stable.zIndex=displayOrder.get(d);
        // The editor may place extra visible NET attributes with an empty
        // string on long runs. They are separate objects, never rename targets.
        const explicitLabel=type==="ATTR" && d.key==="NET" && connectionText(d.value);
        if(moved || routed && !rename && explicitLabel){
            for(const key of ["x","y","rotation"]) delete stable[key];
        }
        if((marker || moving && edit.mirror!=null) && id===edit.id && type==="COMPONENT")
            delete stable.isMirror;
        if(routed && type==="WIRE" && !rename) delete stable.dots;
        if(relabeled || rename && type==="ATTR" && (routed && explicitLabel ||
            markerKeys.has(d.parentId) && netLabelKey(d.key))) delete stable.value;
        // The host adds one empty Relevance beside a new wire's NET.
        // Preserve any pre-existing child and reject duplicate or linked data.
        const relevance=created!==null && type==="ATTR" && d.parentId===created && d.key==="Relevance";
        if(relevance){
            if(relevanceSeen || d.value!=="[]" || !connectionText(id)) return null;
            relevanceSeen=true;
        }
        const added=created!==null && (type==="WIRE" && id===created ||
            type==="LINE" && d.lineGroup===created ||
            type==="ATTR" && d.parentId===created && d.key==="NET" || relevance);
        if(added && !drawingUnlocked(d)) return null;
        if(!added && !(routed && !rename && type==="LINE"))
            protectedRows.push(JSON.stringify([type,id,stable]));
        if(!["COMPONENT","WIRE","LINE","ATTR"].includes(type)) continue;
        if(!connectionText(id)) return null;
        if(type==="COMPONENT") components.set(id,d);
        if(type==="WIRE"){
            if(d.dots!=null && !Array.isArray(d.dots)) return null;
            groups.set(id,d.dots??[]);
        }
        if(type==="LINE" && connectionText(d.lineGroup)){
            if(!lines.has(d.lineGroup)) lines.set(d.lineGroup,[]);
            const {startX:x,startY:y,endX:u,endY:w}=d;
            if(![x,y,u,w].every(Number.isFinite)) return null;
            lines.get(d.lineGroup).push([x,-y,u,-w]);
        }
        if(type==="ATTR" && netLabelCandidate(d.key)){
            if(!markerLabelsByOwner.has(d.parentId)) markerLabelsByOwner.set(d.parentId,[]);
            markerLabelsByOwner.get(d.parentId).push({id,key:d.key,value:d.value,
                visible:typeof d.valueVisible==="boolean"?d.valueVisible:null});
        }
        if(type==="ATTR" && ["Designator","Device","Symbol","Unique ID"].includes(d.key)){
            if(!fields.has(d.parentId)) fields.set(d.parentId,new Map());
            const map=fields.get(d.parentId);
            if(map.has(d.key) && (d.key==="Designator" || map.get(d.key)!==d.value)) return null;
            map.set(d.key,d.value);
        }
    }
    for(const id of lines.keys()) if(!records.byId.has(id)) return null;
    if((linking || rename || renumber) && !await connectionScope()) return null;
    for(const [id,entries] of markerLabelsByOwner){
        if((rename || linking) && !components.has(id) &&
            entries.some(a=>a.key==="Global Net Name" || !netLabelKey(a.key))) return null;
        // Component-owned NET labels are classified after the live component
        // type is reconciled. Ordinary parts/sheets still reject nonempty NET.
        if(!groups.has(id) && !components.has(id) &&
            entries.some(a=>a.key==="NET" && a.value!=="")) return null;
    }
    const live=await eda.sch_PrimitiveWire.getAll();
    if(!Array.isArray(live) || live.length!==groups.size) return null;
    const wires=[];
    let size=0;
    for(const row of live){
        const id=row?.primitiveId, spans=wireGroups(row?.line);
        const net=row?.net??"";
        const names=markerLabelsByOwner.get(id)??[];
        // Empty placeholders carry no independent name. Duplicate non-empty
        // aliases, nulls and whitespace are never evidence of a single name.
        const active=names.filter(a=>a.key!=="NET" || a.value!=="");
        const label=active.length===1 && active[0].key==="NET" && connectionText(net) &&
            active[0].value===net ? active[0] : null;
        if(!label && (declared.has(id) || marker && id===edit.wire_id ||
            (rename || linking) && (net!=="" || active.length))) return null;
        const paths=groups.get(id), expected=lines.get(id)??[];
        if(!groups.delete(id) || !spans) return null;
        if(paths.length){
            if(expected.length) return null;
            for(const path of paths){
                if(!Array.isArray(path) || path.length<4 || path.length%2 ||
                    expected.length+path.length/2-1>50000 || !path.every(Number.isFinite)) return null;
                for(let i=2;i<path.length;i+=2) expected.push([path[i-2],-path[i-1],path[i],-path[i+1]]);
            }
        }
        // On routed targets a native modify may combine or split straight runs.
        // Require two independent simple-path proofs before ignoring those cuts.
        const flexible=!rename && edit.kind!=="branch_wire" && declared.has(id);
        const path=flexible ? routeKey(spans) : null;
        const key=path??wireKey(spans);
        if(!drawingEqual(key,path?routeKey(expected):wireKey(expected)) ||
            typeof net!=="string" || typeof row.getState_Net==="function" && row.getState_Net()!==net ||
            (size+=spans.length)>50000) return null;
        wires.push({id,net,segments:key,label:label?{id:label.id,value_visible:label.visible,
            empty_siblings:names.length-1}:null,style:[
            row.lineWidth??null,row.lineType??null,row.color??null]});
    }
    const liveParts=await parts.getAll(undefined,false);
    if(!Array.isArray(liveParts) || liveParts.length!==components.size) return null;
    const devices=[], markers=[];
    for(const p of liveParts){
        const id=p?.primitiveId, d=components.get(id), props=fields.get(id);
        if(!d || !connectionText(p.componentType)) return null;
        components.delete(id);
        if(p.componentType!=="part" && ["Device","Symbol","Unique ID","Designator"].every(k=>connectionText(props?.get(k))))
            return null;
        if((rename || linking) && ["part","sheet"].includes(p.componentType) &&
            markerLabelsByOwner.get(id)?.some(a=>a.key==="Global Net Name" || a.key==="NET" && a.value!=="")) return null;
        if(p.componentType==="sheet") continue;
        if(!Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x!==d.x || p.y!==-d.y) return null;
        if(p.componentType!=="part"){
            const evidence=markerLabels(markerLabelsByOwner.get(id),p.net);
            const labelMatches=!!evidence &&
                Number.isFinite(p.rotation) && p.rotation===d.rotation &&
                typeof p.mirror==="boolean" && p.mirror===d.isMirror;
            markers.push({id,x:p.x,y:p.y,type:p.componentType,net:p.net??null,
                rotation:p.rotation??null,mirror:p.mirror??null,label_matches:labelMatches,labels:evidence,
                symbol_id:p.symbol?.uuid??null,device_id:p.device?.uuid??null,unit:p.subPartName??null});
            continue;
        }
        if(!Number.isFinite(p.rotation) || p.rotation!==d.rotation ||
            typeof p.mirror!=="boolean" || p.mirror!==d.isMirror) return null;
        const identity=[["Device",p.component?.uuid],["Symbol",p.symbol?.uuid],
            ["Unique ID",p.uniqueId],["Designator",p.designator]];
        const placeholder=props?.get("Designator")===null && /^[A-Za-z]+\?$/.test(p.designator) && p.uniqueId==="";
        if(identity.some(([key,value])=>props?.has(key) && props.get(key)!==value &&
            !(key==="Designator" && placeholder))) return null;
        if(renumber && (!connectionText(p.designator) || !props?.has("Designator"))) return null;
        let label;
        if(labels.has(id)) {
            const all=await eda.sch_PrimitiveAttribute.getAll(id);
            if(!Array.isArray(all)) return null;
            const matches=all.filter(a=>a?.key==="Designator");
            const entry=matches[0];
            if(matches.length!==1 || entry.parentPrimitiveId!==id || entry.primitiveId!==labelIds.get(id) ||
                !connectionText(entry.primitiveId) || entry.value!==p.designator) return null;
            label=entry.primitiveId;
        }
        devices.push({id,x:p.x,y:p.y,rotation:p.rotation,mirror:p.mirror,
            ...(label?{designator_id:label}:{}),
            designator:p.designator??null,device_id:p.component?.uuid??null,
            unit:p.subPartName??null,unique_id:p.uniqueId??null,symbol_id:p.symbol?.uuid??null});
    }
    if(devices.length>2000) return null;
    devices.sort(connectionOrder);
    const pins=[];
    for(let start=0;start<devices.length;start+=8){
        const batch=devices.slice(start,start+8);
        const lists=await Promise.all(batch.map(part=>parts.getAllPinsByPrimitiveId(part.id)));
        for(const [i,list] of lists.entries()){
            if(!Array.isArray(list) || !list.length || (size+=list.length)>50000) return null;
            const seen=new Set();
            for(const p of list){
                if(!connectionText(p?.primitiveId) || seen.has(p.primitiveId) ||
                    !Number.isFinite(p.x) || !Number.isFinite(p.y) || typeof p.noConnected!=="boolean")
                    return null;
                seen.add(p.primitiveId);

                pins.push({component_id:batch[i].id,pin_id:p.primitiveId,number:String(p.pinNumber??""),
                    x:p.x,y:p.y,no_connect:p.noConnected});
            }
        }
    }
    if(pinMarks.length){
        const blocked=wirePinConflicts(pinMarks,pins);
        // An unrelated pin remains an obstacle but does not prevent checking
        // another route. Keep conflicts on projected copies of the scene too.
        for(const p of pins) if(!p.no_connect && blocked(p)) p.mark_conflict=true;
    }
    pins.sort((a,b)=>connectionOrder({id:a.component_id},{id:b.component_id}) ||
        connectionOrder({id:a.pin_id},{id:b.pin_id}));
    const scene={protectedRows:protectedRows.sort(),devices,pins,markers:markers.sort(connectionOrder),
        wires:wires.sort(connectionOrder)};
    if(linking && markers.length)
        Object.defineProperty(scene,"independentMarkers",{value:await independentPinWireMarkers(scene,records.rows).catch(()=>false)});
    if(markerKeys.size){
        const handles=new Map();
        for(const id of markerKeys){
            const m=scene.markers.find(m=>m.id===id);
            if(!m || !["netport","netflag"].includes(m.type) || !m.label_matches) return null;
            const row=await parts.get(id);
            if(!markerIdentity(row,m) || !markerEditable(row) ||
                m.labels.length===2 && !await markerLabelsLive(m)) return null;
            handles.set(id,row);
        }
        Object.defineProperty(scene,"netHandles",{value:handles});
    }
    if(flag){
        const pin=pins.find(p=>p.component_id===edit.component_id && p.pin_id===edit.pin_id);
        const marked=pinAttribute?flagRow.value==="yes":!!flagRow;
        if(!pin || pin.number!==edit.number || marked!==pin.no_connect ||
            flagRow?.key==="NO_CONNECT" && pins.some(other=>other!==pin &&
                other.pin_id===pin.pin_id && connectionPoint(other,pin)) ||
            flagRow && (flagRow.x!=null || flagRow.y!=null) &&
                (flagRow.x!==pin.x || flagRow.y!==-pin.y)) return null;
        // getAllPinsByPrimitiveId supplies placement data. Only the placed
        // component's getAllPins() provides a writable native pin instance.
        const owner=await parts.get(edit.component_id);
        if((owner?.getState_PrimitiveId?.()??owner?.primitiveId)!==edit.component_id ||
            (owner.getState_ComponentType?.()??owner.componentType)!=="part" ||
            typeof owner.getAllPins!=="function") return null;
        const handles=await owner.getAllPins();
        const local=new Map(pins.filter(p=>p.component_id===edit.component_id).map(p=>[p.pin_id,p]));
        if(!Array.isArray(handles) || handles.length!==local.size) return null;
        let target;
        for(const handle of handles){
            const key=handle?.getState_PrimitiveId?.();
            if(!sameNativePin(handle,local.get(key))) return null;
            local.delete(key);
            if(key===edit.pin_id) target=handle;
        }
        if(!target || typeof target.toAsync!=="function") return null;
        // The writable object stays in this invocation and never enters JSON.
        Object.defineProperty(scene,"pinHandle",{value:target});
        Object.defineProperty(scene,"pinAttribute",{value:pinAttribute});
    }
    return scene;
};

// The old path may be reversed or split into straight sections. Require a single
// chain with two endpoints. Degree alone cannot rule out crossings or overlap.
const connectionChain=segments=>{
    if(!segments.length || segments.length>256) return null;
    const joints=new Map(), key=(x,y)=>JSON.stringify([x,y]);
    for(const [i,[x,y,u,v]] of segments.entries()){
        if((x===u)===(y===v)) return null;
        for(const [a,b] of [[x,y],[u,v]]){
            const k=key(a,b);
            if(!joints.has(k)) joints.set(k,{x:a,y:b,edges:[]});
            joints.get(k).edges.push(i);
        }
    }
    const ends=[...joints.values()].filter(p=>p.edges.length===1);
    if(ends.length!==2 || [...joints.values()].some(p=>p.edges.length>2)) return null;
    let p=ends[0], prior=-1;
    const visited=[], points=[[p.x,p.y]];
    while(p!==ends[1]){
        const index=p.edges.find(i=>i!==prior);
        if(index===undefined || visited.length===segments.length) return null;
        const s=segments[index];
        for(const t of visited){
            if(!drawingTouches(s,t)) continue;
            if(t!==segments[prior] || Math.max(Math.min(s[0],s[2]),Math.min(t[0],t[2])) <
                Math.min(Math.max(s[0],s[2]),Math.max(t[0],t[2])) ||
                Math.max(Math.min(s[1],s[3]),Math.min(t[1],t[3])) <
                Math.min(Math.max(s[1],s[3]),Math.max(t[1],t[3]))) return null;
        }
        visited.push(s);
        p=joints.get(s[0]===p.x && s[1]===p.y?key(s[2],s[3]):key(s[0],s[1]));
        // After excluding overlap, adjacent collinear spans form one run.
        // Keep every actual turn in chain order, regardless of getter order.
        if(prior>=0 && (s[0]===s[2])===(segments[prior][0]===segments[prior][2])) points.pop();
        points.push([p.x,p.y]);
        prior=index;
    }
    return visited.length===segments.length ? {ends:ends.map(({x,y})=>({x,y})),points} : null;
};
const connectionEnds=segments=>connectionChain(segments)?.ends??null;
const routeKey=segments=>{
    const chain=connectionChain(segments);
    return chain?wireKey(drawingPath(chain.points)):null;
};
const connectionHit=(segments,p)=>segments.some(s=>drawingCovers(s,p.x,p.y));
const connectionCross=(a,b)=>a.some(s=>b.some(t=>drawingTouches(s,t)));
const connectionBindings=(scene,wire,retainMarkers=false)=>{
    const ends=connectionEnds(wire.segments);
    if(!ends) return null;
    const pins=scene.pins.filter(p=>connectionHit(wire.segments,p));
    if(pins.length>2 || pins.some(p=>p.no_connect || p.mark_conflict || !ends.some(e=>connectionPoint(p,e))) ||
        pins.length===2 && connectionPoint(pins[0],pins[1])) return null;
    const markers=scene.markers.filter(m=>connectionHit(wire.segments,m));
    if(markers.length && (!retainMarkers || markers.length>2 ||
        markers.some(m=>!["netport","netflag"].includes(m.type) || !m.label_matches ||
            m.net!==wire.net || !ends.some(e=>connectionPoint(e,m)) ||
            pins.some(p=>connectionPoint(p,m)) || markers.some(q=>q!==m && connectionPoint(q,m)))))
        return null;
    return {ends,pins,markers};
};

// Transform the getter coordinates themselves. Undo the document mirror,
// rotate the offset by the angle delta, then mirror again at the new origin.
// Changing mirror needs independent proof of the local axes, exact symbol
// and unit. An unresolved project-local symbol cannot authorize a reflection.
const mirrorEvidence=async(current,part,scene,next)=>{
    const record=await parts.get(current.id), symbol=record?.symbol;
    const library=await eda.lib_LibrariesList.getSystemLibraryUuid();
    if(!connectionText(library) || record?.componentType!=="part" || record.primitiveId!==current.id ||
        !connectionText(current.symbol_id) || symbol?.uuid!==current.symbol_id || symbol.libraryUuid!==library ||
        !connectionText(current.device_id) || record.component?.uuid!==current.device_id ||
        record.component.libraryUuid!==library || (record.subPartName??null)!==current.unit ||
        ["x","y","mirror","rotation"].some(key=>record[key]!==current[key])) return null;
    const device=await eda.lib_Device.get(current.device_id,library);
    if(device?.uuid!==current.device_id || device.libraryUuid!==library ||
        device.association?.symbol?.uuid!==symbol.uuid || device.association.symbol.libraryUuid!==library ||
        device.association.symbolUuid && device.association.symbolUuid!==symbol.uuid) return null;
    const lists=[device.subPartNames??[],device.association.symbol.subPartNames??[]];
    if(lists.some(names=>!Array.isArray(names) || names.some(s=>typeof s!=="string") ||
        names.length>1 && (!current.unit || new Set(names).size!==names.length))) return null;
    const unit=current.unit || lists[0][0] || lists[1][0] || undefined;
    if(unit && (!connectionText(unit) || lists.some(names=>names.some(Boolean) && !names.includes(unit)))) return null;
    const geometry=await eda.lib_Symbol.getGeometry(symbol.uuid,library,unit);
    // The default unit can be implicit. A multi-unit result must identify the
    // chosen unit even if two units have identical pin numbers and positions.
    const selected=geometry?.subPartName;
    if(!geometry || geometry.uuid!=null && geometry.uuid!==symbol.uuid ||
        geometry.libraryUuid!=null && geometry.libraryUuid!==library ||
        selected!=null && selected!=="" && (!connectionText(selected) || unit && selected!==unit) ||
        (lists.some(names=>names.length>1) || current.unit && !lists.some(names=>names.includes(current.unit))) &&
            selected!==unit) return null;
    const pins=scene.pins.filter(p=>p.component_id===current.id), local=geometry?.pins;
    if(!Array.isArray(local) || local.length!==pins.length ||
        new Set(pins.map(p=>p.number)).size!==pins.length) return null;
    const points=new Map();
    for(const p of local){
        const n=String(p.pinNumber??"");
        if(!connectionText(n) || points.has(n) || ![p.x,p.y].every(Number.isFinite)) return null;
        points.set(n,[p.x,p.y]);
    }
    const transform=(owner,x,y)=>{
        const [a,b]=[[1,0],[0,1],[-1,0],[0,-1]][owner.rotation/90];
        return [owner.x+(owner.mirror?-1:1)*(a*x-b*y),owner.y+b*x+a*y];
    };
    const bindings=[];
    for(const pin of pins){
        const point=points.get(pin.number);
        const dest=next.pins.find(q=>connectionPin(pin,q));
        if(!point || !dest || !drawingEqual(transform(current,...point),[pin.x,pin.y]) ||
            !drawingEqual(transform(part,...point),[dest.x,dest.y])) return null;
        bindings.push({pin_id:pin.pin_id,number:pin.number,local:point,
            previous:[pin.x,pin.y],expected:[dest.x,dest.y]});
    }
    return {library_id:library,symbol_id:symbol.uuid,unit:unit||selected||null,pins:bindings};
};
const connectionMove=async(d,scene,next)=>{
    const current=scene.devices.find(p=>p.id===d.id);
    if(!current || ![0,90,180,270].includes(current.rotation) ||
        current.x===d.x && current.y===d.y && current.rotation===d.rotation &&
            (d.mirror??current.mirror)===current.mirror) return null;
    const [a,b]=[[1,0],[0,1],[-1,0],[0,-1]][((d.rotation-current.rotation+360)%360)/90];
    const mirror=d.mirror??current.mirror;
    const sign=current.mirror?-1:1, targetSign=mirror?-1:1, pins=[];
    const part=next.devices.find(p=>p.id===d.id);
    Object.assign(part,{x:d.x,y:d.y,rotation:d.rotation,mirror});
    if(next.devices.some(p=>p!==part && connectionPoint(p,part)) ||
        next.markers.some(m=>connectionPoint(m,part))) return null;
    for(const p of next.pins){
        if(p.component_id!==d.id) continue;
        const x=sign*(p.x-current.x), y=p.y-current.y;
        p.x=d.x+targetSign*(a*x-b*y);
        p.y=d.y+b*x+a*y;
        if(!Number.isSafeInteger(p.x) || !Number.isSafeInteger(p.y)) return null;
        pins.push(p);
    }
    if(!pins.length || pins.length>512) return null;
    const proof=mirror===current.mirror?null:await mirrorEvidence(current,part,scene,next);
    if(mirror!==current.mirror && !proof) return null;
    for(const frame of [scene,next]){
        for(const pin of frame.pins){
            if(pin.component_id!==d.id) continue;
            if(frame.pins.some(other=>other!==pin && connectionPoint(pin,other)) ||
                frame.markers.some(m=>connectionPoint(pin,m))) return null;
            for(const wire of scene.wires)
                if(connectionHit(wire.segments,pin) && (frame===next || !d.wires.some(w=>w.id===wire.id)))
                    return null;
        }
    }
    const routes=[];
    for(const spec of d.wires){
        const old=scene.wires.find(w=>w.id===spec.id);
        if(!old || old.net!==spec.net) return null;
        const route=next.wires.find(w=>w.id===spec.id);
        route.segments=wireKey(drawingPath(spec.points));
        const prior=connectionBindings(scene,old,true), proposed=connectionBindings(next,route,true);
        if(!prior || !proposed || !drawingEqual(prior.markers,proposed.markers) ||
            prior.pins.length!==proposed.pins.length ||
            !prior.pins.every((p,i)=>connectionPin(p,proposed.pins[i]))) return null;
        const from=prior.pins.filter(p=>p.component_id===d.id);
        if(from.length!==1) return null;
        const to=proposed.pins.find(p=>p.component_id===d.id);
        const fixed=prior.ends.find(e=>!connectionPoint(e,from[0]));
        if(!proposed.ends.some(e=>connectionPoint(e,fixed))) return null;
        // Avoid a transient contact while the editor moves the part before
        // updating the selected wire primitives, one at a time.
        for(const w of scene.wires) if(w.id!==old.id &&
            (connectionCross(old.segments,w.segments) || connectionCross(route.segments,w.segments)))
            return null;
        for(const w of next.wires) if(w.id!==old.id && connectionCross(route.segments,w.segments))
            return null;
        routes.push({id:old.id,net:old.net,net_label:old.label,segments:old.segments,
            pins:prior.pins,markers:prior.markers,
            moving_pin_id:to.pin_id,new_pin:[to.x,to.y],fixed_end:[fixed.x,fixed.y]});
    }
    return {id:d.id,part:current,routes,target_mirror:mirror,mirror_evidence:proof,
        scope:"Active page. Isolated orthogonal paths and observed pin contacts only. Review netlist and DRC. Sequential edits may stop partway."};
};


const connectionReroute=(d,scene,next)=>{
    const old=scene.wires.find(w=>w.id===d.id);
    if(!old || old.net!==d.net) return null;
    const wire=next.wires.find(w=>w.id===d.id);
    wire.segments=wireKey(drawingPath(d.points));
    if(drawingEqual(old,wire)) return null;
    const prior=connectionBindings(scene,old,true), after=connectionBindings(next,wire,true);
    if(!prior || !after || !drawingEqual(prior.pins,after.pins) || !drawingEqual(prior.markers,after.markers) ||
        !prior.ends.every(e=>after.ends.some(p=>connectionPoint(e,p)))) return null;
    for(const other of scene.wires) if(other.id!==old.id &&
        (connectionCross(old.segments,other.segments) || connectionCross(wire.segments,other.segments))) return null;
    return {id:old.id,net:old.net,net_label:old.label,segments:old.segments,
        ends:prior.ends,pins:prior.pins,markers:prior.markers,
        scope:"One explicit orthogonal wire. Both endpoints and observed pin bindings are fixed. Check netlist and DRC."};
};

// Every tap belongs to the original wire. Check the full request before
// splitting any span, including disjoint taps supplied in reverse order.
const connectionBranch=(d,scene,next)=>{
    const wire=scene.wires.find(w=>w.id===d.id);
    const branches=[d,...(d.additional_branches??[])];
    if(!wire || wire.net!==d.net || !wire.label || branches.length>8 ||
        wire.segments.length+branches.reduce((n,r)=>n+r.points.length,0)>256 ||
        scene.wires.some(w=>w!==wire && (w.net.trim().toUpperCase()===d.net.toUpperCase() ||
            connectionCross(w.segments,wire.segments))))return null;
    const prior=connectionBindings(scene,wire);
    if(!prior || prior.pins.length!==2)return null;
    if(scene.markers.length && (scene.independentMarkers!==true || scene.markers.some(m=>
        m.net.toUpperCase()===d.net.toUpperCase() || connectionHit(wire.segments,m))))return null;
    const cuts=new Map(), paths=[], contacts=[];
    for(const branch of branches){
        const [x,y]=branch.points[0], legs=drawingPath(branch.points);
        if(!connectionEnds(legs) || connectionCross(legs,paths) ||
            scene.markers.some(m=>connectionHit(legs,m)))return null;
        const hits=wire.segments.filter(s=>drawingCovers(s,x,y));
        if(hits.length!==1)return null;
        const tapped=hits[0], [a,b,c,e]=tapped;
        if((x===a && y===b)||(x===c && y===e) || (a===c)===(legs[0][0]===legs[0][2]))return null;
        for(const w of scene.wires)for(const span of w.segments)
            if(legs.some((leg,i)=>(i!==0 || span!==tapped) && drawingTouches(span,leg)))return null;
        const pins=scene.pins.filter(p=>connectionHit(legs,p));
        const pin=pins[0], [u,v]=branch.points.at(-1);
        if(pins.length!==1 || !connectionPin(pin,branch.pin) || pin.no_connect || pin.mark_conflict ||
            pin.x!==u || pin.y!==v || !connectionText(pin.number) ||
            scene.pins.filter(p=>p.component_id===pin.component_id && p.number===pin.number).length!==1)return null;
        if(!cuts.has(tapped))cuts.set(tapped,[]);
        cuts.get(tapped).push([x,y]);
        paths.push(...legs);
        contacts.push({tap:[x,y],new_contact:pin});
    }
    for(const span of wire.segments){
        const [a,b,c,e]=span, axis=a===c?1:0, sign=Math.sign(span[axis+2]-span[axis]);
        const ordered=(cuts.get(span)??[]).sort((p,q)=>sign*(p[axis]-q[axis]));
        let from=[a,b];
        for(const to of [...ordered,[c,e]]){
            paths.push([...from,...to]);
            from=to;
        }
    }
    const expected=wireKey(paths);
    next.wires.find(w=>w.id===d.id).segments=expected;
    return {id:d.id,net:d.net,net_label:wire.label,segments:wire.segments,pins:prior.pins,
        ...contacts[0],...(contacts.length>1?{additional_branches:contacts.slice(1)}:{}),expected_segments:expected,
        scope:"Disjoint T junctions on one two-pin wire. Check the netlist and DRC after native readback."};
};

// Add geometry at exactly one free endpoint. The opposite endpoint, existing
// pin identities, native wire ID and net must survive the change. Fold a single
// straight continuation into its old section only after excluding backtracking.
const connectionExtend=(d,scene,next)=>{
    const old=scene.wires.find(w=>w.id===d.id);
    if(!old || old.net!==d.net) return null;
    const prior=connectionBindings(scene,old,true);
    const start={x:d.points[0][0],y:d.points[0][1]};
    if(!prior?.ends.some(p=>connectionPoint(p,start)) ||
        [...prior.pins,...prior.markers].some(p=>connectionPoint(p,start)))
        return null;
    const extension=drawingPath(d.points);
    const k=old.segments.findIndex(s=>drawingCovers(s,start.x,start.y));
    if(k<0) return null;
    const oldEnd=old.segments[k], first=extension[0], retained=old.segments.slice();
    if((oldEnd[0]===oldEnd[2])===(first[0]===first[2])){
        const [x,y]=oldEnd[0]===start.x && oldEnd[1]===start.y?oldEnd.slice(2):oldEnd;
        if(drawingCovers(oldEnd,first[2],first[3]) || drawingCovers(first,x,y)) return null;
        retained[k]=[x,y,first[2],first[3]];
        extension.shift();
    }
    const wire=next.wires.find(w=>w.id===d.id);
    const chain=connectionChain([...retained,...extension]);
    if(!chain) return null;
    const path=chain.points;
    if(drawingEqual(path[0],d.points[d.points.length-1])) path.reverse();
    wire.segments=wireKey(drawingPath(path));
    const projected=connectionBindings(next,wire,true);
    const [x,y]=d.points[d.points.length-1];
    if(!projected || !projected.ends.some(p=>p.x===x && p.y===y) ||
        !drawingEqual(prior.markers,projected.markers) ||
        !prior.pins.every(p=>projected.pins.some(q=>drawingEqual(p,q)))) return null;
    const added=projected.pins.filter(p=>!prior.pins.some(q=>connectionPin(p,q)));
    if(added.length!==(d.pin?1:0) || d.pin && (!connectionPin(added[0],d.pin) ||
        added[0].x!==x || added[0].y!==y)) return null;
    if(scene.wires.some(w=>w.id!==d.id && connectionCross(wire.segments,w.segments))) return null;
    return {id:d.id,net:d.net,net_label:old.label,segments:old.segments,pins:prior.pins,free_end:[start.x,start.y],
        markers:prior.markers,new_contact:added[0]??null,expected_segments:wire.segments,expected_points:path,
        scope:"One declared open end. No touching other wires. Confirm observed contacts with the netlist and schematic rules."};
};

const connectionMarkerMove=(d,scene,next)=>{
    const marker=scene.markers.find(m=>m.id===d.id);
    const wire=scene.wires.find(w=>w.id===d.wire_id);
    if(!marker || !wire || marker.net!==d.net || wire.net!==d.net ||
        !["netport","netflag"].includes(marker.type) || !marker.label_matches ||
        ![0,90,180,270].includes(marker.rotation) || typeof marker.mirror!=="boolean") return null;
    const neighbors={...scene,markers:scene.markers.filter(m=>m!==marker)};
    const binding=connectionBindings(neighbors,wire);
    if(!binding || !binding.ends.some(e=>connectionPoint(e,marker)) ||
        !binding.ends.some(e=>connectionPoint(e,d)) ||
        binding.pins.some(p=>connectionPoint(p,marker) || connectionPoint(p,d)) ||
        scene.wires.some(w=>w!==wire && connectionCross(w.segments,wire.segments))) return null;
    const dest=next.markers.find(m=>m.id===marker.id);
    Object.assign(dest,{x:d.x,y:d.y,rotation:d.rotation,mirror:d.mirror});
    if(drawingEqual(dest,marker)) return null;
    return {id:d.id,marker,wire_id:wire.id,segments:wire.segments,pins:binding.pins,
        scope:"One observed port or flag origin, constrained to either free endpoint on the same explicit wire. No net, direction, flag class or external-page modification requested. Verify network semantics separately."};
};

// The ordinary component.modify patch has no net field. Require the native
// object returned by get(id) to identify this placement and expose the staged
// net setter. Nothing is staged while inspecting a plan.
const markerIdentity=(row,p)=>row?.getState_PrimitiveId?.()===p.id &&
    row.getState_ComponentType?.()===p.type && row.getState_Net?.()===p.net &&
    row.getState_X?.()===p.x && row.getState_Y?.()===p.y &&
    row.getState_Rotation?.()===p.rotation && row.getState_Mirror?.()===p.mirror;
const markerEditable=row=>typeof row?.toAsync==="function" &&
    typeof row.setState_Net==="function" && typeof row.done==="function";
const connectionRename=(d,scene,next)=>{
    const old=d.net.toUpperCase(), dest=d.new_net.toUpperCase(), rows=[], owners=[];
    const selected=new Set(d.wire_ids), declared=new Set(d.marker_ids??[]);
    for(const item of [...scene.wires,...scene.markers]){
        const selectedRow=item.type ? declared.has(item.id) : selected.has(item.id);
        if(item.type && (!["netport","netflag"].includes(item.type) || !item.label_matches ||
            ![0,90,180,270].includes(item.rotation) || typeof item.mirror!=="boolean")) return null;
        const folded=item.net.trim().toUpperCase();
        if(!/^[A-Z0-9_+.-]{1,128}$/.test(folded) &&
            (folded.includes(old) || folded.includes(dest))) return null;
        if(folded===dest || folded===old && item.net!==d.net || (item.net===d.net)!==selectedRow) return null;
    }
    const free={...scene,markers:[]}, witnesses=new Map();
    for(const id of d.wire_ids){
        const w=next.wires.find(r=>r.id===id);
        if(!w || w.net!==d.net || w.segments.length>256 ||
            scene.wires.some(other=>other.id!==id && connectionCross(w.segments,other.segments))) return null;
        const binding=connectionBindings(free,w);
        if(!binding) return null;
        for(const m of scene.markers){
            if(!connectionHit(w.segments,m)) continue;
            if(!declared.has(m.id) || witnesses.has(m.id) ||
                !binding.ends.some(e=>connectionPoint(e,m)) || binding.pins.some(p=>connectionPoint(p,m)) ||
                scene.markers.some(other=>other!==m && connectionPoint(other,m))) return null;
            witnesses.set(m.id,w.id);
        }
        rows.push({id,segments:w.segments,pins:binding.pins,net_label:w.label});
        w.net=d.new_net;
    }
    for(const id of declared){
        const marker=scene.markers.find(m=>m.id===id);
        if(!marker || !witnesses.has(id) || !scene.netHandles?.has(id)) return null;
        owners.push({...marker,wire_id:witnesses.get(id)});
        next.markers.find(m=>m.id===id).net=d.new_net;
    }
    return {id:rows[0].id,net:d.net,new_net:d.new_net,wires:rows,markers:owners,
        scope:"Every explicit isolated wire and matching witnessed marker on one single-page schematic. Check aliases, global nets and generated netlist separately. Wires first, then markers. Host propagation or interruption can stop the edits partway."};
};
const inspectConnection=async d=>{
    const unavailable={issue:"connection_unavailable"}, rename=d.kind==="rename_net";
    const conflict={issue:rename?"net_scope":"connection_conflict"};
    try{
        if(d.kind!=="move_net_marker" && typeof eda.sch_PrimitiveWire?.modify!=="function" ||
            ["move_connected_part","move_net_marker"].includes(d.kind) && typeof parts?.modify!=="function")
            return unavailable;
        if(rename && !await connectionScope()) return conflict;
        const source=await eda.sys_FileManager.getDocumentSource();
        const scene=await connectionScene(source,d);
        if(!scene) return unavailable;
        const next=JSON.parse(JSON.stringify(scene));
        const before=rename ? connectionRename(d,scene,next) :
            d.kind==="move_net_marker" ? connectionMarkerMove(d,scene,next) :
            d.kind==="branch_wire" ? connectionBranch(d,scene,next) :
            d.kind==="extend_wire" ? connectionExtend(d,scene,next) :
            d.kind==="reroute_wire" ? connectionReroute(d,scene,next) : await connectionMove(d,scene,next);
        if(!before) return conflict;
        if(!samePageSource(source,await eda.sys_FileManager.getDocumentSource())) return unavailable;
        return {before,source,scene,next};
    }catch{ return unavailable; }
};

// Every native step is checked against a new source/getter sample, including
// unselected objects. A missing reply or a changed tab stops the sequence.
// An uncertain step is never retried, undone or followed by a save.
const commitGroup=async({id,steps,source,matches,save,verify,creating=false})=>{
    let confirmed=0, phase="dispatch";
    const created=[];
    const progress=()=>({confirmed_steps:confirmed,planned_steps:steps.length,
        ...(creating?{primitive_ids:created}: {})});
    const uncertain=()=>({id,state:"unknown",verified:false,saved:false,phase,...progress()});
    const guarded=async()=>await matches(false) && samePageSource(source,await eda.sys_FileManager.getDocumentSource()) &&
        await matches(false) && Date.now()<query.expires*1000;
    try{
        if(!await matches()) return {state:"rejected",applied:false,saved:false,verified:false};
        for(const step of steps){
            phase=step.phase;
            if(confirmed && !await guarded()) return uncertain();
            const key=(await step.write())?.primitiveId;
            if((creating?!connectionText(key):key!==step.id) || !await matches(false)) return uncertain();
            const now=await eda.sys_FileManager.getDocumentSource();
            if(!now || samePageSource(now,source) || !await step.verify(now,key) ||
                !samePageSource(now,await eda.sys_FileManager.getDocumentSource()) || !await matches(false)) return uncertain();
            source=now;
            if(creating){
                id??=key;
                created.push(key);
            }
            confirmed++;
        }
        const final=async(snapshot)=>samePageSource(snapshot,source) && await verify(snapshot);
        const result=await finishPageChange({id,verify:final,matches,save});
        return {...result,...progress()};
    }catch{ return uncertain(); }
};

const commitConnection=async(d,before,matches,save)=>{
    const inspected=await inspectConnection(d);
    if(inspected.issue || !drawingEqual(before,inspected.before))
        return {state:"rejected",applied:false,saved:false,verified:false};
    const {scene,next}=inspected, rename=d.kind==="rename_net";
    const id=before.id, routes=rename ? d.wire_ids : d.wires?.map(w=>w.id)??[d.id];
    const steps=[];
    const observed=async source=>{
        const current=await connectionScene(source,d);
        if(!drawingEqual(scene,current) || d.kind==="branch_wire" && current.markers.length &&
            current.independentMarkers!==true) return false;
        // A wire change can invalidate native component wrappers, even when
        // the marker fields did not change. Use the most recent readback.
        if(rename && current.netHandles) for(const [key,live] of current.netHandles)
            scene.netHandles.set(key,live);
        return true;
    };
    if(d.kind==="move_net_marker"){
        const {x,y,rotation,mirror}=d;
        steps.push({phase:"marker",id,write:()=>parts.modify(id,{x,y,rotation,mirror}),
            verify:source=>{
                scene.markers=next.markers;
                return observed(source);
            }});
        return commitGroup({id,steps,source:inspected.source,matches,save,verify:observed});
    }
    if(d.kind==="move_connected_part"){
        const {x,y,rotation}=d;
        const patch={x,y,rotation};
        if(d.mirror!=null) patch.mirror=d.mirror;
        steps.push({phase:"component",id,write:()=>parts.modify(id,patch),
            verify:source=>{
                scene.devices=next.devices;
                scene.pins=next.pins;
                return observed(source);
            }});
    }
    for(const [i,key] of routes.entries()){
        const row=scene.wires.find(w=>w.id===key);
        const changed=next.wires.find(w=>w.id===key);
        const patch=rename?{net:d.new_net}:d.kind==="branch_wire"?{line:before.expected_segments}:
            d.kind==="extend_wire"?{line:drawingPath(before.expected_points)}:
            {line:drawingPath(d.kind==="reroute_wire"?d.points:d.wires[i].points)};
        // Omitting net in a line update clears the existing native NET.
        // Always resubmit the name witnessed on this exact wire.
        if(!rename) patch.net=row.net;
        if(patch.line?.length===1) patch.line=patch.line[0];
        steps.push({phase:"wire",id:key,write:()=>eda.sch_PrimitiveWire.modify(key,patch),
            verify:source=>{
                Object.assign(row,changed);
                return observed(source);
            }});
    }
    if(rename) for(const key of d.marker_ids??[]){
        const row=scene.markers.find(m=>m.id===key);
        steps.push({phase:"marker_net",id:key,write:async()=>{
            const handle=scene.netHandles.get(key);
            if(!markerIdentity(handle,row)) return null;
            const staged=handle.toAsync();
            if(!markerIdentity(staged,row) || !markerEditable(staged)) return null;
            staged.setState_Net(d.new_net);
            const reply=await staged.done();
            return reply?.getState_PrimitiveId?.()===key ? {primitiveId:key} : null;
        },verify:source=>{
            row.net=d.new_net;
            return observed(source);
        }});
    }
    const verify=async source=>drawingEqual(next,await connectionScene(source,d));
    return commitGroup({id,steps,source:inspected.source,matches,save,verify});
};



// Audit each marker once per scene. Only its electrical origin and a witnessed
// canonical label are used. Never infer connectivity from a symbol's artwork.
const independentPinWireMarkers=async(scene,records)=>{
    const {markers,wires,pins}=scene;
    if(markers.length>128 || markers.length*(pins.length+wires.reduce((n,w)=>n+w.segments.length,0))>1000000 ||
        typeof parts.get!=="function" || typeof eda.sch_PrimitiveAttribute?.getAll!=="function")return false;
    const owned=new Map(markers.map(m=>[m.id,new Map()]));
    const metadata=new Set(["Device","Symbol","Relevance","Description","3D Model","3D Model Title","3D Model Transform"]);
    for(const {type,id,data} of records){
        const attrs=owned.get(data.parentId);
        if(!attrs)continue;
        if(type!=="ATTR" || !connectionText(id) || attrs.has(data.key) ||
            !netLabelKey(data.key) && !metadata.has(data.key) ||
            data.key==="Relevance" && data.value!=="[]" || attrs.size>=10)return false;
        attrs.set(data.key,{id,value:data.value,visible:data.valueVisible});
    }
    const at=new Set(),spellings=new Map();
    for(const {net} of [...wires,...markers]){
        if(!connectionText(net))continue;
        const key=net.trim().toUpperCase();
        spellings.set(key,spellings.has(key)&&spellings.get(key)!==net?null:net);
    }
    for(const m of markers){
        if(!["netflag","netport"].includes(m.type) || !m.label_matches || !connectionText(m.net) ||
            m.net.trim()!==m.net || /[\u0000-\u001f\u007f-\u009f]/.test(m.net) ||
            spellings.get(m.net.toUpperCase())!==m.net || ![0,90,180,270].includes(m.rotation))return false;
        const key=JSON.stringify([m.x,m.y]);
        if(at.has(key) || pins.some(p=>connectionPoint(p,m)))return false;
        at.add(key);
        const touching=wires.filter(w=>connectionHit(w.segments,m));
        if(touching.length>1 || touching.some(w=>w.net!==m.net || !w.label ||
            !connectionEnds(w.segments)?.some(e=>connectionPoint(e,m))))return false;
        const handle=await parts.get(m.id),attrs=owned.get(m.id);
        if(!markerIdentity(handle,m))return false;
        if(attrs.has("Name") && typeof handle.getState_Name==="function" && handle.getState_Name()!==m.net)return false;
        for(const [field,getter,listed] of [["Device","getState_Component",m.device_id],["Symbol","getState_Symbol",m.symbol_id]]){
            const source=attrs.get(field);
            if(source && (!connectionText(source.value) || source.value!==handle[getter]?.()?.uuid ||
                listed!=null && source.value!==listed))return false;
        }
        const rows=await eda.sch_PrimitiveAttribute.getAll(m.id);
        if(!Array.isArray(rows)||rows.length!==attrs.size || !await markerLabelsLive(m,rows))return false;
        const seen=new Set();
        for(const row of rows){
            const source=attrs.get(row?.key);
            if(!source || seen.has(row.key) || row.primitiveId!==source.id || row.parentPrimitiveId!==m.id ||
                typeof source.visible==="boolean" && typeof row.valueVisible==="boolean" && source.visible!==row.valueVisible ||
                row.value!==source.value && !(metadata.has(row.key)&&source.value===null&&row.value===""))return false;
            seen.add(row.key);
        }
    }
    return true;
};
// The caller chooses both part instances, printed numbers and every bend.
// Project placed getters only. A library pin offset is never a route endpoint.
// Multiples of 0.5 in the original coordinate range are exactly representable.
const projectedPinAxis=v=>Number.isFinite(v) && v>=-2147483648 && v<=2147483647 && Number.isInteger(v*2);
const projectTerminals=(d,scene,created=null,diagnostic={})=>{
    if(scene.markers.length && (scene.independentMarkers!==true || scene.markers.some(m=>m.net.toUpperCase()===d.net.toUpperCase()))){
        diagnostic.marker=true;return null;
    }
    if(scene.wires.some(w=>w.id!==created &&
        w.net.trim().toUpperCase()===d.net.toUpperCase())) return null;
    const terminals=[], pins=[];
    for(const ref of [d.from,d.to]){
        const owner=scene.devices.find(c=>c.id===ref.component_id);
        const found=scene.pins.filter(p=>p.component_id===ref.component_id && p.number===ref.number);
        const pin=found[0];
        if(!owner || found.length!==1 || pin.no_connect || ref.pin_id!=null && ref.pin_id!==pin.pin_id ||
            ![pin.x,pin.y].every(projectedPinAxis))
            return null;
        const anchor={component_id:owner.id,pin_id:pin.pin_id};
        terminals.push({...anchor,number:pin.number,no_connect:false,point:[pin.x,pin.y],
            designator:owner.designator,device_id:owner.device_id,symbol_id:owner.symbol_id,
            unit:owner.unit,unique_id:owner.unique_id,origin:[owner.x,owner.y],
            mirror:owner.mirror,rotation:owner.rotation});
        pins.push(anchor);
    }
    const [a,b]=terminals.map(t=>t.point);
    const via=d.via??[];
    if(via.some(p=>p.length!==2 || !p.every(v=>Number.isInteger(v) && projectedPinAxis(v)))) return null;
    if(d.first_axis && (via.length || a[0]===b[0] || a[1]===b[1])) return null;
    const bends=d.first_axis?[d.first_axis==="x"?[b[0],a[1]]:[a[0],b[1]]]:via;
    const points=[a,...bends,b], segments=drawingPath(points);
    if(points.length>16 || !connectionEnds(segments) || segments.some(([x,,u],i)=>
        i && (x===u)===(segments[i-1][0]===segments[i-1][2]))) return null;
    if(scene.markers.some(m=>connectionHit(segments,m))){diagnostic.marker=true;return null;}
    const bindings=connectionBindings(scene,{segments});
    if(bindings?.pins.length!==2 || !pins.every(p=>bindings.pins.some(q=>connectionPin(p,q)))) return null;
    return {terminals,wire:{kind:"add_wire",points,net:d.net,pins}};
};
const inspectPinWire=async d=>{
    const blocked={issue:"pin_route_conflict"};
    try{
        const source=await eda.sys_FileManager.getDocumentSource();
        const scene=await connectionScene(source,d);
        const projection=scene && projectTerminals(d,scene);
        if(!projection) return blocked;
        const inspected=await inspectDrawing(projection.wire);
        if(inspected.issue) return inspected;
        if(inspected.before.same_net_wires!==0 || !samePageSource(source,await eda.sys_FileManager.getDocumentSource())) return blocked;
        return {source,scene,before:{...inspected.before,...projection,
            scope:"Two witnessed pins and a new explicitly named wire in one single-page schematic. Review generated segments, aliases and electrical rules."}};
    }catch{ return blocked; }
};
const verifyPinWire=async(d,id,before,source,prior)=>{
    const scene=await connectionScene(source,d,id);
    const projection=scene && projectTerminals(d,scene,id);
    if(!projection || !drawingEqual(projection.terminals,before.terminals) ||
        !drawingEqual(projection.wire,before.wire)) return false;
    const index=scene.wires.findIndex(w=>w.id===id);
    if(index<0) return false;
    const [wire]=scene.wires.splice(index,1);
    return wire.net===d.net && drawingEqual(wire.segments,wireKey(drawingPath(before.wire.points))) &&
        drawingEqual(scene,prior);
};

// A pin state can change only through the observed placement-local object.
// Its number, sibling pins and every wire must remain unchanged.
const sameNativePin=(handle,p)=>!!p && handle?.getState_PrimitiveId?.()===p.pin_id &&
    handle.getState_PinNumber?.()===p.number && handle.getState_X?.()===p.x &&
    handle.getState_Y?.()===p.y && handle.getState_NoConnected?.()===p.no_connect;
const connectionSelectPin=(scene,d)=>{
    const owner=scene.devices.find(c=>c.id===d.component_id);
    const own=scene.pins.filter(p=>p.component_id===d.component_id);
    const p=own.find(p=>p.pin_id===d.pin_id);
    const live=scene.pinHandle;
    if(!owner || !p || p.no_connect===d.marked || p.number!==d.number ||
        own.filter(t=>t.number===d.number).length!==1 ||
        scene.pins.some(t=>p!==t && connectionPoint(p,t)) ||
        scene.markers.some(t=>connectionPoint(p,t)) ||
        scene.wires.some(w=>connectionHit(w.segments,p)) ||
        typeof live?.setState_NoConnected!=="function" || typeof live.done!=="function" ||
        typeof live.getState_NoConnected!=="function" || live.getState_NoConnected()!==p.no_connect)
        return null;
    return {id:owner.id,pin:p,designator:owner.designator,
        scope:"One isolated native pin. Verify no-connect marker and schematic rules on this page."};
};
const connectionLabels=(scene,d)=>{
    const occupied=new Set(), rows=[];
    for(const component of scene.devices){
        const name=component.designator;
        if(!/^[a-zA-Z]+(?:[1-9][0-9]*|\?)$/.test(name)) return null;
        if(name.endsWith("?")) continue;
        if(occupied.has(name.toUpperCase())) return null;
        occupied.add(name.toUpperCase());
    }
    for(const item of d.items){
        const part=scene.devices.find(p=>p.id===item.id);
        if(!part || part.designator!==item.from || occupied.has(item.to.toUpperCase()))
            return null;
        occupied.add(item.to.toUpperCase());
        rows.push({id:item.id,attribute_id:part.designator_id,from:item.from,to:item.to,
            device_id:part.device_id,unit:part.unit});
    }
    return {id:rows[0].id,items:rows,
        scope:"Ordinary parts of one single-page schematic. Sequential edits may stop partway. Check designator visibility, BOM and PCB links."};
};

const inspectPinOrLabel=async d=>{
    const flag=d.kind==="set_no_connect", conflict={issue:flag?"pin_flag_conflict":"reference_conflict"};
    try{
        if(!flag && typeof eda.sch_PrimitiveAttribute?.modify!=="function") return conflict;
        const source=await eda.sys_FileManager.getDocumentSource();
        const scene=await connectionScene(source,d);
        if(!scene) return conflict;
        const before=flag?connectionSelectPin(scene,d):connectionLabels(scene,d);
        if(!before || !samePageSource(source,await eda.sys_FileManager.getDocumentSource())) return conflict;
        return {before,scene,source};
    }catch{ return conflict; }
};
const commitPinOrLabel=async(d,before,matches,save)=>{
    const plan=await inspectPinOrLabel(d);
    if(plan.issue || !drawingEqual(before,plan.before))
        return {state:"rejected",applied:false,saved:false,verified:false};
    const {scene,source}=plan;
    const observed=async snapshot=>{
        const actual=await connectionScene(snapshot,d);
        return drawingEqual(scene,actual) && (d.kind!=="set_no_connect" ||
            actual.pinHandle.getState_NoConnected()===d.marked &&
            (!scene.pinAttribute || drawingEqual(scene.pinAttribute,actual.pinAttribute)));
    };
    const steps=[];
    if(d.kind==="set_no_connect"){
        const pin=scene.pinHandle;
        steps.push({id:d.pin_id,phase:"no_connect",
            write:async()=>{
                const staged=pin.toAsync();
                if(!sameNativePin(staged,before.pin) || typeof staged.setState_NoConnected!=="function" ||
                    typeof staged.done!=="function" || staged.isAsync?.()!==true) return null;
                staged.setState_NoConnected(d.marked);
                const reply=await staged.done();
                return reply?.getState_PrimitiveId?.()===d.pin_id ? {primitiveId:d.pin_id} : null;
            },
            verify:snapshot=>{
                plan.before.pin.no_connect=d.marked;
                return observed(snapshot);
            }});
    }else{
        for(const {id,to} of d.items){
            const part=scene.devices.find(p=>p.id===id);
            // A whole-part modify materializes inherited library defaults and
            // may add a PCB layer field. Write only the exact Designator ATTR.
            const attr=part.designator_id;
            steps.push({id,phase:"designator",write:async()=>{
                    const r=await eda.sch_PrimitiveAttribute.modify(attr,{value:to});
                    if(r?.primitiveId!==attr || r.parentPrimitiveId!==id || r.key!=="Designator" ||
                        r.value!==to) return null;
                    return {primitiveId:id};
                },
                verify:snapshot=>{
                    part.designator=to;
                    return observed(snapshot);
                }});
        }
    }
    return commitGroup({id:before.id,steps,source,matches,save,verify:observed});
};

// Native flag names are a second witness, not a net-name heuristic. A user
// mapping to an unrecognized symbol cannot authorize deletion or a saved add.
const flagSymbols=new Map([
    ["Power","Power-5V"],["Ground","Ground-GND"],
    ["AnalogGround","Ground-AGND"],["ProtectGround","Ground-PGND"]
]);
const flagWitness=async(scene,id,net)=>{
    const m=scene.markers.find(p=>p.id===id);
    if(m?.type!=="netflag" || !m.label_matches || m.net!==net || m.labels?.length!==2 ||
        ![0,90,180,270].includes(m.rotation)) return null;
    const row=await parts.get(id);
    if(!markerIdentity(row,m) || row.getState_Name?.()!==net) return null;
    const symbol=row.getState_Symbol?.(), device=row.getState_Component?.();
    const identification=[...flagSymbols].find(([,name])=>name===symbol?.name && name===device?.name)?.[0];
    if(!identification || !connectionText(symbol.uuid) || !connectionText(device.uuid) ||
        !connectionText(m.unit) || m.unit!==row.getState_SubPartName?.() ||
        m.symbol_id!==symbol.uuid || m.device_id!=null && m.device_id!==device.uuid) return null;
    const fields=new Map([["Symbol",symbol.uuid],["Device",device.uuid],["Relevance","[]"],
        ["Name",net],["Global Net Name",net],["Description",null],["3D Model",null],
        ["3D Model Title",null],["3D Model Transform",null]]);
    const live=await eda.sch_PrimitiveAttribute.getAll(id);
    if(!Array.isArray(live) || live.length!==fields.size) return null;
    const attrs=new Map();
    for(const a of live){
        // The four empty native description and model values are null in
        // source and empty strings in getAll. All other values must match.
        const expected=fields.get(a?.key);
        if(!connectionText(a?.primitiveId) || attrs.has(a.primitiveId) ||
            a.parentPrimitiveId!==id || !fields.has(a.key) ||
            a.value!==expected && !(expected===null && a.value==="")) return null;
        attrs.set(a.primitiveId,a);
    }
    const owned=[], ids=new Set([id]);
    let owner=false;
    for(const raw of scene.protectedRows){
        const [type,key,d]=JSON.parse(raw);
        if(key===id){
            if(type!=="COMPONENT" || !drawingUnlocked(d) || d.partId!==m.unit) return null;
            owner=true;
        }else if(d.parentId===id){
            const a=attrs.get(key);
            if(type!=="ATTR" || !drawingUnlocked(d) || !a || !fields.has(d.key) ||
                d.key!==a.key || d.value!==fields.get(d.key)) return null;
            fields.delete(d.key);
            ids.add(key);
        }else continue;
        owned.push(raw);
    }
    if(!owner || fields.size) return null;
    return {ids,owned,marker:{...m,identification,device_id:device.uuid}};
};

// Only a flag's own component and witnessed child attributes may appear or
// disappear. Native creation moves the attached wire's two attribute z-indices
// down together by one. It must not alter their flags, text or ownership.
const flagFrame=(scene,wire,flag)=>{
    const neighbors=[], order=[];
    for(const raw of scene.protectedRows){
        const [type,id,d]=JSON.parse(raw);
        if(flag?.ids.has(id)) continue;
        if((id===wire || d.lineGroup===wire || d.parentId===wire) && !drawingUnlocked(d)) return null;
        if(type==="ATTR" && d.parentId===wire &&
            (d.key==="NET" && connectionText(d.value) || d.key==="Relevance") &&
            Number.isSafeInteger(d.zIndex)){
            order.push({id,key:d.key,z:d.zIndex});
            delete d.zIndex;
            neighbors.push(JSON.stringify([type,id,d]));
        }else neighbors.push(raw);
    }
    const rest={...scene,protectedRows:neighbors.sort(),markers:scene.markers.filter(m=>m.id!==flag?.marker.id)};
    return {rest,order:order.sort(connectionOrder)};
};
const flagContact=(scene,d,point)=>{
    const wire=scene.wires.find(w=>w.id===d.wire_id);
    if(!wire?.label || wire.net!==d.net || wire.segments.length>256 ||
        scene.wires.some(w=>w!==wire && connectionCross(w.segments,wire.segments))) return null;
    const binding=connectionBindings(scene,wire,true);
    if(!binding?.ends.some(e=>connectionPoint(e,point)) ||
        [...binding.pins,...binding.markers].some(p=>connectionPoint(p,point))) return null;
    const network=[...scene.wires,...scene.markers].filter(p=>p.net?.trim().toUpperCase()===d.net.toUpperCase());
    if(network.some(p=>p.net!==d.net || (p.type?!p.label_matches:!p.label))) return null;
    return {wire_id:wire.id,net:d.net,segments:wire.segments,net_label:wire.label,
        endpoint:[point.x,point.y],pins:binding.pins,markers:binding.markers,
        other_same_net_objects:network.length-1};
};
const inspectNetFlag=async d=>{
    const add=d.kind==="add_net_flag", conflict={issue:"connection_conflict"};
    const unavailable={issue:"connection_unavailable"};
    try{
        if(typeof parts?.[add?"createNetFlag":"delete"]!=="function" ||
            typeof parts?.get!=="function" || typeof eda.sch_PrimitiveAttribute?.getAll!=="function")
            return unavailable;
        if(!await connectionScope()) return conflict;
        const source=await eda.sys_FileManager.getDocumentSource();
        const seen=await connectionScene(source,d);
        if(!seen) return unavailable;
        const prior=add?null:await flagWitness(seen,d.id,d.net);
        if(add?!flagSymbols.has(d.identification):!prior) return conflict;
        const frame=flagFrame(seen,d.wire_id,prior);
        if(!frame) return conflict;
        const binding=flagContact(frame.rest,d,prior?.marker??d);
        if(!binding || !samePageSource(source,await eda.sys_FileManager.getDocumentSource())) return conflict;
        const marker=prior?.marker??null;
        const before={...binding,marker,identification:marker?.identification??d.identification,
            rotation:marker?.rotation??d.rotation??0,mirror:marker?.mirror??d.mirror??false,
            scope:"One single-page schematic. Only the selected native flag and its attributes may be added or removed. Check global names, PCB and netlist separately."};
        return {source,before,scene:{frame}};
    }catch{return unavailable;}
};
const verifyNetFlag=async(d,id,source,sample)=>{
    if(!connectionText(id) || !sample || !await connectionScope()) return false;
    const live=await connectionScene(source,d);
    if(!live) return false;
    const add=d.kind==="add_net_flag";
    const flag=add?await flagWitness(live,id,d.net):null;
    if(add){
        const m=flag?.marker;
        if(!m || m.identification!==d.identification || !connectionPoint(m,d) ||
            m.rotation!==(d.rotation??0) || m.mirror!==(d.mirror??false)) return false;
        // Freeze the newly observed symbol and generated IDs through save.
        const placement={marker:m,owned:flag.owned};
        if(sample.placement && !drawingEqual(sample.placement,placement)) return false;
        sample.placement=placement;
    }else{
        const children=await eda.sch_PrimitiveAttribute.getAll(id);
        if(await parts.get(id)!==undefined || !Array.isArray(children) || children.length) return false;
    }
    const frame=flagFrame(live,d.wire_id,flag);
    if(!frame || !drawingEqual(frame.rest,sample.frame.rest)) return false;
    const old=sample.frame.order;
    if(drawingEqual(old,frame.order)) return true;
    return old.length===2 && old.some(a=>a.key==="NET") && old.some(a=>a.key==="Relevance") &&
        drawingEqual(frame.order,old.map(a=>({...a,z:a.z+(add?-1:1)})));
};
