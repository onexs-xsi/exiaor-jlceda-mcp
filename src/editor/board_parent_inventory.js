// Independently close the component inventory of one active sheet. This
// does not certify the netlist's electrical scope or authorize an import.
const boardInventorySource=body=>{
    if(typeof body!=="string" || !body.trim() || body.length>16*1024*1024)return null;
    const rows=body.trimEnd().split("\n");
    if(rows.length>120000)return null;
    const components=new Map(),attributes=new Map(),seen=new Set();
    const keys=new Set(["Designator","Unique ID","Device","Symbol","Footprint","Convert to PCB"]);
    for(const [i,line] of rows.entries()){
        const raw=line.trimEnd();
        if(!raw)continue;
        if(i!==rows.length-1 && !raw.endsWith("|"))return null;
        const [outer,inner]=sourceFields(raw);
        const h=sourceHeaderObject(outer);
        if(!boardRef(h.type) || h.type==="DOCHEAD")return null;
        if(h.type!=="COMPONENT" && h.type!=="ATTR")continue;
        if(!boardRef(h.id) || seen.has(h.id))return null;
        seen.add(h.id);
        const d=sourceHeaderObject(inner.replace(/\|$/,""));
        if(h.type==="COMPONENT"){
            components.set(h.id,d);
        }else if(keys.has(d.key)){
            if(!boardRef(d.parentId) || !Object.hasOwn(d,"value"))return null;
            if(!attributes.has(d.parentId))attributes.set(d.parentId,new Map());
            const attrs=attributes.get(d.parentId);
            if(attrs.has(d.key))return null;
            attrs.set(d.key,d.value);
        }
    }
    return {components,attributes};
};
const boardInventoryNumbers=(list,key)=>{
    if(!Array.isArray(list) || !list.length || list.length>30000)return null;
    const numbers=new Set();
    for(const pin of list){
        const number=boardNumber(pin?.[key]);
        if(!number || number.trim()!==number || numbers.has(number))return null;
        numbers.add(number);
    }
    return [...numbers].sort();
};
const boardParentInventory=async(q,tree,body,doc,parts,same)=>{
    try{
        if(await same()!==true || !boardRef(uuid) || uuid!==q.project_id || doc.projectId!==uuid ||
            !boardRef(q.board_id) || !boardRef(q.schematic_id) || !boardRef(q.page_id) ||
            !boardRef(tree.board_name) || tree.sibling_pages?.length!==1 ||
            tree.sibling_pages[0]!==q.page_id || doc.schematicId!=null && doc.schematicId!==q.schematic_id ||
            !boardObject(doc.components) || !Array.isArray(parts) || !parts.length || parts.length>6000)return false;
        // boardRead brackets both passes with the project directory and the
        // native active page source. Check the target board's parent count,
        // not the number of unrelated siblings elsewhere in the project.
        const sch=eda.dmt_Schematic, api=eda.sch_PrimitiveComponent;
        const [parents,pages,currentPage,live]=await Promise.all([
            sch.getAllSchematicsInfo(),sch.getAllSchematicPagesInfo(),
            sch.getCurrentSchematicPageInfo(),api.getAll(undefined,false)
        ]);
        if(await same()!==true)return false;
        const sheet=p=>p?.uuid===q.page_id && p.parentSchematicUuid===q.schematic_id &&
            (p.parentProjectUuid==null || p.parentProjectUuid===uuid);
        const unique=rows=>Array.isArray(rows) && rows.length<=8192 &&
            rows.every(r=>boardRef(r?.uuid)) && new Set(rows.map(r=>r.uuid)).size===rows.length;
        if(!unique(parents) || !unique(pages) || !sheet(currentPage) ||
            parents.length!==tree.schematic_count || parents.some(p=>p.parentProjectUuid!==uuid) ||
            pages.some(p=>!boardRef(p.parentSchematicUuid)))return false;
        const owners=parents.filter(p=>p.parentBoardName===tree.board_name);
        const siblings=pages.filter(p=>p.parentSchematicUuid===q.schematic_id);
        if(owners.length!==1 || owners[0].uuid!==q.schematic_id || siblings.length!==1 || !sheet(siblings[0]))return false;
        const listed=owners[0].page;
        if(listed!=null && (!Array.isArray(listed) || listed.length!==1 ||
            listed[0]?.uuid!==q.page_id ||
            listed[0].parentSchematicUuid!=null && listed[0].parentSchematicUuid!==q.schematic_id))return false;

        const source=boardInventorySource(body);
        if(!source || !Array.isArray(live) || live.length>30000 || live.length!==source.components.size)return false;
        const rows=Object.values(doc.components),netlist=new Map(),observed=new Map(),refs=new Set();
        if(rows.length!==parts.length)return false;
        for(const row of rows){
            const uid=boardRef(row?.props?.["Unique ID"]),ref=boardRef(row?.props?.Designator);
            if(!uid || uid.trim()!==uid || !ref || ref.trim()!==ref || netlist.has(uid) ||
                refs.has(ref.toUpperCase()) || !boardObject(row.pinInfoMap))return false;
            refs.add(ref.toUpperCase());
            netlist.set(uid,row);
        }
        for(const p of parts){
            if(!netlist.has(p?.unique_id) || observed.has(p.unique_id) ||
                p.identity_conflict!==false || p.uid_in_netlist!==true || p.pins_known!==true)return false;
            observed.set(p.unique_id,p);
        }
        const jobs=[];
        let pinCount=0;
        for(const c of live){
            const id=c?.primitiveId,d=source.components.get(id),attrs=source.attributes.get(id);
            if(!d || !source.components.delete(id))return false;
            if(c.componentType!=="part"){
                if(!["netflag","netport","sheet"].includes(c.componentType) ||
                    ["Device","Symbol","Unique ID","Designator"].every(k=>boardRef(attrs?.get(k))))return false;
                continue;
            }
            const uid=c.uniqueId,ref=c.designator,fp=c.footprint;
            const part=observed.get(uid),net=netlist.get(uid);
            if(!part || !net || !observed.delete(uid) || net.props.Designator!==ref || part.designator!==ref ||
                !Number.isFinite(c.x) || !Number.isFinite(c.y) || !Number.isFinite(d.y) ||
                d.x!==c.x || -d.y!==c.y ||
                attrs?.get("Unique ID")!==uid || attrs.get("Designator")!==ref ||
                !boardRef(c.component?.uuid) || c.component.uuid!==attrs.get("Device") ||
                !boardRef(c.symbol?.uuid) || c.symbol.uuid!==attrs.get("Symbol") ||
                c.getState_UniqueId()!==uid || c.getState_Designator()!==ref ||
                c.addIntoPcb!==true || c.getState_AddIntoPcb()!==true ||
                !boardRef(fp?.uuid) || !boardRef(fp.libraryUuid) ||
                part.footprint?.id!==fp.uuid || part.footprint.library_id!==fp.libraryUuid)return false;
            // A default footprint can be stored as null in the sheet. The
            // placed reference and a direct native attribute must still agree.
            const stored=attrs.get("Footprint");
            if(stored!=null && stored!=="" && stored!==fp.uuid ||
                attrs.has("Convert to PCB") && attrs.get("Convert to PCB")!=="yes")return false;
            const numbers=boardInventoryNumbers(Object.values(net.pinInfoMap),"number");
            if(!numbers || (pinCount+=numbers.length)>30000 ||
                JSON.stringify(numbers)!==JSON.stringify(boardInventoryNumbers(part.pins,"number")))return false;
            jobs.push({id,fp:fp.uuid,numbers});
        }
        if(source.components.size || observed.size)return false;
        const check=async({id,fp,numbers})=>{
            const [pins,attrs]=await Promise.all([
                api.getAllPinsByPrimitiveId(id),eda.sch_PrimitiveAttribute.getAll(id)
            ]);
            if(!Array.isArray(attrs) || attrs.length>2048 ||
                !Array.isArray(pins) || pins.length!==numbers.length ||
                pins.some(p=>p?.parentPrimitiveId!=null && p.parentPrimitiveId!==id))return false;
            const matches=(key,value)=>{
                const found=attrs.filter(a=>a?.key===key);
                return found.length===1 && found[0].parentPrimitiveId===id && found[0].value===value;
            };
            return matches("Footprint",fp) && matches("Convert to PCB","yes") &&
                JSON.stringify(numbers)===JSON.stringify(boardInventoryNumbers(pins,"pinNumber"));
        };
        for(let i=0;i<jobs.length;i+=8){
            if(await same()!==true)return false;
            const ok=await Promise.all(jobs.slice(i,i+8).map(check));
            if(!ok.every(Boolean))return false;
        }
        return await same()===true;
    }catch{return false;}
};
