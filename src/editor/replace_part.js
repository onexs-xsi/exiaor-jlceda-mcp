// Reconcile the visible tab with its explicitly addressed native source record.
// Source writes are asynchronous. Only read operations are polled after dispatch.
const replacementAddress = async () => {
    const sch=eda.dmt_Schematic;
    const parents=await sch.getAllSchematicsInfo();
    const parent=parents.find(s=>s.uuid===page.parentSchematicUuid);
    if(!parent?.name || parent.parentProjectUuid!==uuid ||
        parents.filter(s=>s.name===parent.name).length!==1) return null;
    const pages=(await sch.getAllSchematicPagesInfo()).filter(s=>
        s.parentSchematicUuid===parent.uuid && s.name===page.name);
    if(!page.name || pages.length!==1 || pages[0].uuid!==page.uuid) return null;
    return {projectId:uuid,schematicName:parent.name,pageName:page.name};
};
const replacementPins = pins => {
    if(!Array.isArray(pins) || !pins.length || pins.length>512) return null;
    const rows=pins.map(p=>[String(p.pinNumber??""),p.x,p.y]);
    if(rows.some(([n,x,y])=>!n.trim()||!Number.isFinite(x)||!Number.isFinite(y)) ||
        new Set(rows.map(([n])=>n)).size!==rows.length) return null;
    return rows.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
};
const instanceAt = async (id,address) => {
    const [visible,record]=await Promise.all([
        parts.get(id),
        eda.sch_SourcePrimitiveComponent.get({...address,primitiveId:id})
    ]);
    const source=record?.value;
    if(!record?.ok || !source || visible?.componentType!=="part" ||
        source.primitiveId!==id || visible.primitiveId!==id ||
        ["x","y","rotation","mirror","designator","subPartName"].some(k=>source[k]!==visible[k]) ||
        !visible.designator || !visible.uniqueId || !visible.component?.uuid ||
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
const replacementContacts = async pins => {
    const wires=await eda.sch_PrimitiveWire.getAll();
    if(!Array.isArray(wires)) return null;
    const contacts=[];
    let work=0;
    for(const w of wires){
        const segments=wireGroups(w.line);
        if(!segments || !w.primitiveId || (work+=segments.length*pins.length)>3000000) return null;
        for(const [n,x,y] of pins) for(const s of segments){
            if(!drawingCovers(s,x,y)) continue;
            if(s[0]!==s[2] && s[1]!==s[3]) return null;
            contacts.push([n,w.primitiveId,w.net??null,...wireKey([s])[0]]);
            if(contacts.length>512) return null;
        }
    }
    return contacts.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
};
const inspectReplacement = async c => {
    const address=await replacementAddress();
    const conflict={issue:"replacement_conflict"};
    if(!address || typeof eda.sch_SourcePrimitiveComponent?.replace!=="function") return conflict;
    const instance=await instanceAt(c.id,address);
    if(!instance || instance.part!==c.current_part || !instance.footprint) return conflict;
    const lib=await inspectPart({...c,kind:"add_part"});
    if(lib.issue) return lib;
    const t=lib.before;
    if(!t.name || t.footprint!==instance.footprint) return {issue:"replacement_geometry"};
    // The replacement API accepts only a name and library. Resolve that name
    // independently to defend against selecting a different catalog device.
    const found=await eda.lib_Device.search(t.name,t.library_id,undefined,undefined,30,1);
    const exact=found?.filter(v=>v.libraryUuid===t.library_id&&v.name===t.name);
    if(exact?.length!==1 || exact[0].uuid!==t.device_id) return conflict;
    const geometry=await eda.lib_Symbol.getGeometry(t.symbol_id,t.library_id,t.unit??undefined);
    const rot=[[1,0],[0,1],[-1,0],[0,-1]][instance.rotation/90];
    if(!rot || !Array.isArray(geometry?.pins)) return conflict;
    const [a,b]=rot;
    const projected=replacementPins(geometry.pins.map(p=>({pinNumber:p.pinNumber,
        x:instance.x+(instance.mirror?-1:1)*(a*p.x-b*p.y),y:instance.y+b*p.x+a*p.y})));
    if(!drawingEqual(instance.pins,projected)) return {issue:"replacement_geometry"};
    const contacts=await replacementContacts(instance.pins);
    if(!contacts) return conflict;
    return {before:{address,instance,candidate:t,contacts,
        scope:"Native asynchronous source replacement. The editor may reset instance fields. Check properties, PCB linkage and netlist. All pending edits on this page can be saved."}};
};
const replacePart = async (c,before,matches) => {
    const rejected={state:"rejected",applied:false,verified:false,saved:false};
    const test=await inspectReplacement(c);
    if(test.issue || !drawingEqual(test.before,before) || !await matches()) return rejected;
    const {address,instance:old,candidate,contacts}=before;
    const reply=await eda.sch_SourcePrimitiveComponent.replace({...address,primitiveId:c.id,
        libraryUuid:candidate.library_id,name:candidate.name});
    if(!reply?.ok){
        return reply?.error?.code==="REPLACE_REJECTED" ? {...rejected,declined:true}:{state:"unknown"};
    }
    const id=reply.value?.primitiveId;
    const unclear={state:"unknown",id,source_accepted:true};
    if(!id || reply.value?.designator!==old.designator) return unclear;
    const verify=async()=>{
        if(!await matches(false) || !drawingEqual(await replacementAddress(),address)) return false;
        const after=await instanceAt(id,address);
        if(!after || after.part!==c.expected_part || after.device_id===old.device_id ||
            ["x","y","rotation","mirror","designator","unique_id","footprint","bom","pcb","pins"]
                .some(k=>!drawingEqual(old[k],after[k]))) return false;
        if(!await verifyPart({kind:"add_part",expected_part:c.expected_part},id,candidate)) return false;
        if(id!==old.id && (await parts.getAll(undefined,false)).some(t=>t.primitiveId===old.id)) return false;
        return drawingEqual(await replacementContacts(after.pins),contacts);
    };
    for(let i=0;i<10;i++){
        if(!await matches(false)) return unclear;
        if(await verify()){
            if(!await matches(false)) return unclear;
            const saved=await eda.sch_Document.save()===true;
            if(!saved) return {...unclear,state:"save_failed",saved:false,verified:false};
            return await verify()?{state:"verified",id,applied:true,verified:true,saved:true,source_accepted:true}:unclear;
        }
        if(i<9) await new Promise(resolve=>setTimeout(resolve,300));
    }
    return unclear;
};
