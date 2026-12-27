// Reconcile the visible tab with its explicitly addressed native source record.
// Source writes are asynchronous. Only read operations are polled after dispatch.
const replacementAddress = async (directory=null) => {
    const sch=eda.dmt_Schematic;
    const parents=await sch.getAllSchematicsInfo();
    if(!Array.isArray(parents) || parents.some(s=>!s) || !connectionText(page.parentSchematicUuid) ||
        page.parentProjectUuid!=null && page.parentProjectUuid!==uuid) return null;
    const selected=parents.filter(s=>s.uuid===page.parentSchematicUuid);
    const parent=selected[0];
    if(selected.length!==1 || !connectionText(parent.name) || parent.parentProjectUuid!==uuid ||
        parents.filter(s=>s.name===parent.name).length!==1) return null;
    const all=await sch.getAllSchematicPagesInfo();
    if(!Array.isArray(all) || all.some(s=>!s) || all.filter(s=>s.uuid===page.uuid).length!==1) return null;
    const pages=all.filter(s=>
        s.parentSchematicUuid===parent.uuid && s.name===page.name);
    if(!connectionText(page.name) || pages.length!==1 || pages[0].uuid!==page.uuid ||
        pages[0].parentProjectUuid!=null && pages[0].parentProjectUuid!==uuid) return null;
    if(directory){
        const members=all.filter(p=>p.parentSchematicUuid===parent.uuid);
        if(members.some(p=>!connectionText(p.uuid) || !connectionText(p.name) ||
            p.parentProjectUuid!=null && p.parentProjectUuid!==uuid) ||
            new Set(members.map(p=>p.uuid)).size!==members.length || new Set(members.map(p=>p.name)).size!==members.length)
            return null;
        for(const p of members) if(p.uuid!==page.uuid) directory.push({id:p.uuid,name:p.name});
        directory.sort(connectionOrder);
    }
    return {projectId:uuid,schematicName:parent.name,pageName:page.name};
};
// The batch getter explicitly omits unloaded sheets. Prove that the exact
// original library device and symbol have at most one unit, then probe the
// printed designator in each sibling's addressed source (no tab activation).
const replacementSingleOriginal=async old=>{
    const p=await parts.get(old.id);
    if(!p || p.primitiveId!==old.id || p.uniqueId!==old.unique_id || p.designator!==old.designator ||
        p.component?.uuid!==old.device_id || !connectionText(p.symbol?.uuid)) return false;
    const refs=[p.component,p.symbol],sys=await eda.lib_LibrariesList.getSystemLibraryUuid();
    if(!connectionText(sys)) return false;
    const current=refs.every(r=>r.libraryUuid===sys)?null:await eda.lib_LibrariesList.getProjectLibraryUuid();
    if(refs.some(r=>!connectionText(r.libraryUuid) || r.libraryUuid!==sys && r.libraryUuid!==current)) return false;
    const [device,symbol]=await Promise.all([eda.lib_Device.get(p.component.uuid,p.component.libraryUuid),
        eda.lib_Symbol.get(p.symbol.uuid,p.symbol.libraryUuid)]);
    if(device?.uuid!==old.device_id || device.libraryUuid!==p.component.libraryUuid ||
        symbol?.uuid!==p.symbol.uuid || symbol.libraryUuid!==p.symbol.libraryUuid ||
        device.association?.symbol?.uuid!==symbol.uuid || device.association.symbol.libraryUuid!==symbol.libraryUuid)
        return false;
    const lists=[device.subPartNames,symbol.subPartNames];
    if(lists.some(a=>!Array.isArray(a) || a.length>1 || a.some(n=>typeof n!=="string")))return false;
    const named=lists.flat().filter(Boolean);
    return named.length?named.every(n=>n===old.unit):old.unit==null || old.unit==="";
};
const replacementSiblings=async(address,directory,old,observed)=>{
    if(!directory.length) return true;
    if(directory.length>24) return false;
    const loaded=observed??await parts.getAll("part",true);
    if(!Array.isArray(loaded) || loaded.length>50000 || loaded.some(p=>p?.componentType!=="part"))return false;
    const peers=loaded.filter(p=>p.uniqueId===old.unique_id || p.designator===old.designator);
    if(peers.length!==1 || peers[0].primitiveId!==old.id || peers[0].uniqueId!==old.unique_id ||
        peers[0].designator!==old.designator)return false;
    for(let i=0;i<directory.length;i+=4){
        const checked=await Promise.all(directory.slice(i,i+4).map(p=>eda.sch_SourcePrimitiveComponent.get({
            ...address,pageName:p.name,designator:old.designator
        })));
        if(checked.some(r=>r?.ok!==false || r.error?.code!=="PRIMITIVE_NOT_FOUND")) return false;
    }
    return true;
};
const replacementPins = pins => {
    if(!Array.isArray(pins) || !pins.length || pins.length>512) return null;
    const rows=[], numbers=new Set(), ids=new Set();
    for(const p of pins){
        // Check raw local coordinates before any arithmetic. null and ""
        // would otherwise project onto the same point as a genuine zero.
        const n=Number.isSafeInteger(p?.pinNumber)?String(p.pinNumber):p?.pinNumber;
        if(!connectionText(n) || numbers.has(n.trim()) ||
            !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
        numbers.add(n.trim());
        // Source and library pin IDs need only be unique within each list.
        if(p.pinId!=null){
            if(!connectionText(p.pinId) || ids.has(p.pinId)) return null;
            ids.add(p.pinId);
        }
        rows.push([n,p.x,p.y]);
    }
    return rows.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
};
const instanceAt = async (id,address) => {
    const [visible,record]=await Promise.all([
        parts.get(id),
        eda.sch_SourcePrimitiveComponent.get({...address,primitiveId:id})
    ]);
    const source=record?.value;
    if(record?.ok!==true || !source || visible?.componentType!=="part" ||
        source.primitiveId!==id || visible.primitiveId!==id ||
        ["x","y","rotation","mirror","designator","subPartName"].some(k=>source[k]!==visible[k]) ||
        !connectionText(visible.designator) || !connectionText(visible.uniqueId) ||
        !connectionText(visible.component?.uuid) ||
        typeof visible.addIntoBom!=="boolean" || typeof visible.addIntoPcb!=="boolean" ||
        source.properties?.["Unique ID"]!==visible.uniqueId ||
        source.properties.Device!==visible.component.uuid ||
        source.properties["Supplier Part"]!==visible.supplierId ||
        source.properties["Add into BOM"]!==(visible.addIntoBom?"yes":"no") ||
        source.properties["Convert to PCB"]!==(visible.addIntoPcb?"yes":"no")) return null;
    const native=await parts.getAllPinsByPrimitiveId(id);
    const pins=replacementPins(native);
    if(!pins || !drawingEqual(pins,replacementPins(source.pins)) ||
        native.some(p=>p.noConnected!==false)) return null;
    return {id,designator:visible.designator,unique_id:visible.uniqueId,part:visible.supplierId,
        device_id:visible.component.uuid,unit:visible.subPartName,footprint:visible.footprint?.name??null,
        x:visible.x,y:visible.y,rotation:visible.rotation,mirror:visible.mirror,
        bom:visible.addIntoBom,pcb:visible.addIntoPcb,pins};
};
// Native replacement may rebuild the selected component, its local pin IDs
// and its properties. Keep every other record and live terminal in this call.
// Only the directly contacted routes enter the preview.
const replacementEvidence = async instance => {
    const source=await eda.sys_FileManager.getDocumentSource();
    if(!source) return null;
    const scene=await connectionScene(source,{kind:"replace_part",id:instance.id});
    const evidence=replacementSceneEvidence(instance,scene);
    if(!evidence || !samePageSource(source,await eda.sys_FileManager.getDocumentSource())) return null;
    return evidence;
};
const replacementSceneEvidence = (instance,scene) => {
    if(!scene) return null;
    const owner=scene.devices.find(p=>p.id===instance.id);
    const own=scene.pins.filter(p=>p.component_id===instance.id);
    if(!owner || ["x","y","rotation","mirror","unique_id","designator","device_id","unit"]
        .some(k=>owner[k]!==(instance[k]??null)) || own.some(p=>p.no_connect) ||
        !drawingEqual(instance.pins,replacementPins(own.map(p=>({pinNumber:p.number,x:p.x,y:p.y}))))) return null;
    // A shared designator/UID can denote siblings of one physical part.
    // A pin stacked on a pin or flag is ambiguous even without a wire.
    const at=p=>JSON.stringify([p.x,p.y]);
    const points=new Set(own.map(at));
    if(scene.devices.some(d=>d!==owner && (d.designator===owner.designator || d.unique_id===owner.unique_id)) ||
        points.size!==own.length || scene.markers.some(m=>points.has(at(m))) ||
        scene.pins.some(p=>p.component_id!==instance.id && points.has(at(p)))) return null;
    const rows=[], named=new Set();
    for(const raw of scene.protectedRows){
        const [type,id,data]=JSON.parse(raw);
        if(type==="ATTR" && netLabelCandidate(data.key) && !(data.key==="NET" && data.value===""))
            named.add(data.parentId);
        if(type==="COMPONENT" && id===instance.id){
            if(!drawingUnlocked(data)) return null;
            continue;
        }
        if(type==="ATTR" && data.parentId===instance.id){
            if(!drawingUnlocked(data)) return null;
            if(!["NET","Global Net Name"].includes(data.key)) continue;
        }
        rows.push(raw);
    }
    const contacts=[], routes=[];
    let work=0, spans=0;
    for(const wire of scene.wires){
        if((work+=wire.segments.length*instance.pins.length)>3000000) return null;
        const prior=contacts.length;
        for(const [n,x,y] of instance.pins) for(const s of wire.segments){
            if(!drawingCovers(s,x,y)) continue;
            contacts.push([n,wire.id,wire.net,...s]);
            if(contacts.length>512) return null;
        }
        if(prior===contacts.length) continue;
        if((spans+=wire.segments.length)>2048 ||
            (work+=wire.segments.length*(scene.pins.length+scene.markers.length))>3000000 ||
            (wire.net!=="" || named.has(wire.id)) && !wire.label) return null;
        const bindings=connectionBindings(scene,wire,true);
        if(!bindings) return null;
        routes.push({wire_id:wire.id,net:wire.net,label:wire.label,segments:wire.segments,...bindings});
    }
    contacts.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
    const proof={rows,wires:scene.wires,markers:scene.markers,
        devices:scene.devices.filter(p=>p!==owner),
        pins:scene.pins.filter(p=>p.component_id!==instance.id)};
    return {contacts,routes,proof};
};
// The host replacement operation accepts a library and a name, not the
// requested device UUID. Check every page until the response establishes an
// end. A repeated page, ambiguous name or exhausted budget cannot prove it.
const uniqueReplacement=async t=>{
    const seen=new Set(), size=30;
    let match=false;
    for(let pageNo=1;pageNo<=6;pageNo++){
        const rows=await eda.lib_Device.search(t.name,t.library_id,undefined,undefined,size,pageNo);
        if(!Array.isArray(rows) || rows.length>size) return false;
        for(const item of rows){
            if(!connectionText(item?.uuid) || item.libraryUuid!==t.library_id ||
                !connectionText(item.name) || seen.has(item.uuid)) return false;
            seen.add(item.uuid);
            if(item.name!==t.name) continue;
            const units=item.subPartNames;
            const codes=[item.property?.supplierId,item.otherProperty?.["Supplier Part"]];
            if(match || item.uuid!==t.device_id || codes.some(code=>code!=null && code!==t.part) ||
                units!=null && (!Array.isArray(units) || units.length>1 ||
                    units.length===1 && (typeof units[0]!=="string" ||
                        units[0] && t.unit && units[0]!==t.unit))) return false;
            match=true;
        }
        if(rows.length<size) return match;
    }
    return false;
};
const replacementSymbolVerified=(t,geometry)=>!!geometry &&
    (geometry.uuid==null || geometry.uuid===t.symbol_id) &&
    (geometry.libraryUuid==null || geometry.libraryUuid===t.library_id) &&
    (!t.unit || geometry.subPartName==null || geometry.subPartName==="" || geometry.subPartName===t.unit);
const projectReplacement=(instance,local)=>{
    const rot=[[1,0],[0,1],[-1,0],[0,-1]][instance.rotation/90];
    if(!rot) return null;
    const [a,b]=rot;
    return local.map(([n,x,y])=>[n,instance.x+(instance.mirror?-1:1)*(a*x-b*y),instance.y+b*x+a*y]);
};
const inspectReplacement = async c => {
    const directory=[],address=await replacementAddress(directory);
    const conflict={issue:"replacement_conflict"};
    if(!address || typeof eda.sch_SourcePrimitiveComponent?.replace!=="function") return conflict;
    const instance=await instanceAt(c.id,address);
    if(!instance || instance.part!==c.current_part || !connectionText(instance.footprint)) return conflict;
    if(directory.length){
        if(!await replacementSingleOriginal(instance).catch(()=>false))return {issue:"replacement_original_units"};
    }
    // Native replace has no unit selector. Never authorize a multi-unit
    // candidate based on a selected unit that only add_part can request.
    const lib=await inspectPart({kind:"add_part",device_id:c.device_id,expected_part:c.expected_part});
    if(lib.issue) return lib;
    const t=lib.before;
    if(!connectionText(t.name) || t.footprint!==instance.footprint) return {issue:"replacement_geometry"};
    if(!await uniqueReplacement(t)) return conflict;
    const geometry=await eda.lib_Symbol.getGeometry(t.symbol_id,t.library_id,t.unit??undefined);
    if(!replacementSymbolVerified(t,geometry)) return conflict;
    const local=replacementPins(geometry.pins);
    if(!local || !drawingEqual(local.map(([n])=>n),t.pin_numbers)) return {issue:"replacement_geometry"};
    const projected=projectReplacement(instance,local);
    if(!projected) return conflict;
    if(!drawingEqual(instance.pins,projected)) return {issue:"replacement_geometry"};
    const evidence=await replacementEvidence(instance);
    if(!evidence) return conflict;
    const end=[];
    if(!await replacementSiblings(address,directory,instance).catch(()=>false) ||
        !drawingEqual(address,await replacementAddress(end)) || !drawingEqual(directory,end))
        return {issue:"replacement_sibling_scope"};
    const {contacts,routes,proof}=evidence;
    return {proof,before:{address,instance,candidate:t,contacts,routes,sibling_pages:directory.map(p=>p.id),
        scope:"Native asynchronous source replacement. Page geometry and terminals only. The editor may reset instance fields. Check properties, PCB linkage and netlist. All pending edits on this page can be saved."}};
};
const replacePart = async (c,before,matches) => {
    const rejected={state:"rejected",applied:false,verified:false,saved:false};
    const test=await inspectReplacement(c);
    if(test.issue || !drawingEqual(test.before,before) || !await matches()) return rejected;
    const {address,instance:old,candidate,contacts}=before;
    const reply=await eda.sch_SourcePrimitiveComponent.replace({...address,primitiveId:c.id,
        libraryUuid:candidate.library_id,name:candidate.name});
    if(reply?.ok!==true){
        return reply?.ok===false && reply.error?.code==="REPLACE_REJECTED" ?
            {...rejected,declined:true}:{state:"unknown"};
    }
    const id=connectionText(reply.value?.primitiveId)?reply.value.primitiveId:null;
    const unclear={state:"unknown",id,source_accepted:true};
    if(!id || reply.value?.designator!==old.designator) return unclear;
    let scopeLost=false;
    const verify=async()=>{
        const directory=[];
        if(!await matches(false)) return false;
        if(!drawingEqual(await replacementAddress(directory),address) ||
            !drawingEqual(directory.map(p=>p.id),before.sibling_pages)){scopeLost=true;return false;}
        const after=await instanceAt(id,address);
        if(!after || after.part!==c.expected_part || after.device_id===old.device_id ||
            candidate.unit && after.unit!==candidate.unit ||
            ["x","y","rotation","mirror","designator","unique_id","footprint","bom","pcb","pins"]
                .some(k=>!drawingEqual(old[k],after[k]))) return false;
        if(!await verifyPart({kind:"add_part",expected_part:c.expected_part},id,candidate)) return false;
        if(id!==old.id && (await parts.getAll(undefined,false)).some(t=>t.primitiveId===old.id)) return false;
        const evidence=await replacementEvidence(after);
        if(!evidence || !drawingEqual(evidence.contacts,contacts) || !drawingEqual(evidence.proof,test.proof)) return false;
        scopeLost=!await replacementSiblings(address,directory,after).catch(()=>false);
        return !scopeLost;
    };
    for(let i=0;i<10;i++){
        if(!await matches(false)) return unclear;
        if(await verify()){
            const outcome=await finishPageChange({id,verify,matches,save:true});
            return {...outcome,source_accepted:true};
        }
        if(scopeLost) return unclear;
        if(i<9) await new Promise(resolve=>setTimeout(resolve,300));
    }
    return unclear;
};
