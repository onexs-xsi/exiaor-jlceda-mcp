return readPage(async () => {
    const changed={issue:"instance_changed"}, incomplete={issue:"instance_incomplete"};
    const text=s=>typeof s==="string" && s.trim() && s.length<=512 ? s : null;
    const scalar=x=>Number.isFinite(x)?x:null;
    const flag=x=>typeof x==="boolean"?x:null;
    const attempt=async fn=>{try{return await fn();}catch{return null;}};
    const sameTab=async()=>{
        const now=await active();
        return now?.parentProjectUuid===uuid && now.uuid===page.uuid &&
            now.documentType===1 && now.tabId===current.tabId;
    };
    const source=async()=>{
        const raw=await eda.sys_FileManager.getDocumentSource();
        const {meta,head,body}=sourceDocument(raw,page.uuid,"SCH_PAGE");
        for(const k of ["client","version","updateTime"]) delete head[k];
        return {header:JSON.stringify([meta,head]),body};
    };
    const before=await attempt(source);
    if(!before) return {issue:"no_source"};
    // Read direct page attributes only. A device's default associations may
    // differ from the placed item's selected symbol and footprint.
    let placement;
    const attrs=[], fields=new Map();
    try {
        const lines=before.body.trimEnd().split("\n");
        for(const [i,raw] of lines.entries()){
            const line=raw.trimEnd();
            if(!line) continue;
            if(!line.endsWith("|") && i!==lines.length-1) return incomplete;
            const [outer,inner]=sourceFields(line);
            const h=sourceHeaderObject(outer);
            if(!text(h.type) || h.type==="DOCHEAD") return incomplete;
            if(h.id===query.id){
                if(h.type!=="COMPONENT" || placement) return incomplete;
                placement=sourceHeaderObject(inner.replace(/\|$/,""));
            }
            if(h.type!=="ATTR") continue;
            const d=sourceHeaderObject(inner.replace(/\|$/,""));
            if(d.parentId!==query.id) continue;
            if(attrs.length>=2048) return {issue:"instance_size"};
            const key=text(d.key);
            const v=d.value;
            if(key){
                if(!fields.has(key)) fields.set(key,[]);
                fields.get(key).push(v);
            }
            const show=key && !/^3D Model/i.test(key) &&
                (typeof v==="string" && v.length<=512 && !/^\s*data:/i.test(v) ||
                 Number.isSafeInteger(v) || typeof v==="boolean");
            attrs.push({id:text(h.id),key,value:show?v:null,status:show?"present":"value_omitted"});
        }
    } catch { return incomplete; }
    const attribute=key=>{
        const values=fields.get(key)??[];
        if(values.length>1) return {status:"ambiguous",id:null};
        const v=values[0];
        if(!values.length) return {status:"absent",id:null};
        if(v==null || v==="") return {status:"empty",id:null};
        return {status:text(v)?"present":"invalid",id:text(v)};
    };
    const reference=r=>r?{id:text(r.uuid),library_id:text(r.libraryUuid),name:text(r.name)}:null;
    const parts=eda.sch_PrimitiveComponent;
    const row=(p,kind)=>{
        const pad=kind==="pad", live=kind==="live";
        const n=pad?p?.padNumber:p?.pinNumber;
        const label=typeof n==="string"?text(n)?.trim():Number.isSafeInteger(n)?String(n):null;
        const blank=typeof n==="string" && !n.trim();
        const data={id:text(live?p?.primitiveId:pad?p?.padId:p?.pinId),
            number:label??null,number_status:label?"present":blank?"unnumbered":"invalid",
            x:scalar(p?.x),y:scalar(p?.y),rotation:scalar(p?.rotation)};
        if(pad) return {...data,width:scalar(p?.width),height:scalar(p?.height),plated:flag(p?.plated)};
        return {...data,name:text(p?.pinName),...(live?{no_connect:flag(p?.noConnected)}:{length:scalar(p?.length)})};
    };
    const observe=async()=>{
        if(!await sameTab()) return {issue:"page_changed"};
        const c=await parts.get(query.id);
        if(c?.primitiveId!==query.id || c.componentType!=="part") return {issue:"part_missing"};
        if(!placement || !Number.isFinite(c.x) || !Number.isFinite(c.y) ||
            c.x!==placement.x || c.y!==-placement.y || !Number.isFinite(placement.y) ||
            !Number.isFinite(c.rotation) || c.rotation!==placement.rotation ||
            typeof c.mirror!=="boolean" || c.mirror!==placement.isMirror) return incomplete;
        for(const [key,value] of [["Unique ID",c.uniqueId],["Designator",c.designator]]){
            const a=attribute(key);
            if(!["absent","empty"].includes(a.status) && (a.status!=="present" || a.id!==value)) return incomplete;
        }
        const instance={id:query.id,designator:text(c.designator),unique_id:text(c.uniqueId),
            name:text(c.name),unit:text(c.subPartName),part:text(c.supplierId),manufacturer:text(c.manufacturer),
            model:text(c.manufacturerId),x:c.x,y:c.y,rotation:c.rotation,mirror:c.mirror,
            bom:flag(c.addIntoBom),pcb:flag(c.addIntoPcb)};
        const [pins,library]=await Promise.all([
            attempt(()=>parts.getAllPinsByPrimitiveId(query.id)),
            attempt(()=>eda.lib_LibrariesList.getProjectLibraryUuid())
        ]);
        if(!await sameTab()) return {issue:"page_changed"};
        if(Array.isArray(pins) && pins.length>4096) return {issue:"instance_size"};
        const project_library_id=text(library);
        const link=(key,r)=>{
            const a=attribute(key), reported=reference(r);
            const agrees=a.id && reported?.id?a.id===reported.id:null;
            const lookup_id=a.status==="absent"?reported?.id??null:a.id;
            const status=!lookup_id?(["absent","empty"].includes(a.status)?"missing_reference":"invalid_reference"):
                !project_library_id?"project_library_unavailable":"unavailable";
            const reported_library=!reported?.library_id || !project_library_id?"unknown":
                reported.library_id===project_library_id?"project":"non_project";
            return {page_attribute:a,reported,reported_library,id_agreement:agrees,lookup_id,status};
        };
        const device=link("Device",c.component),symbol=link("Symbol",c.symbol),footprint=link("Footprint",c.footprint);
        const a=footprint.page_attribute,liveFootprint=footprint.reported?.id;
        const fromGetter=["absent","empty"].includes(a.status) && !!liveFootprint;
        footprint.association_basis=a.status==="present"?(liveFootprint?
            (footprint.id_agreement?"page_and_getter":"conflicting"):"page_attribute"):
            fromGetter?"getter_only":"unavailable";
        footprint.project_item=null;
        if(fromGetter){
            footprint.lookup_id=liveFootprint;
            footprint.status=project_library_id?"unavailable":"project_library_unavailable";
        }else if(footprint.association_basis==="conflicting"){
            footprint.lookup_id=null;
            footprint.status="identity_mismatch";
        }
        // A getter may pair a project object ID with another library's UUID.
        // Never send that pair to a catalog. Resolve only in this project.
        const get=(ref,fn)=>ref.lookup_id && project_library_id?
            attempt(()=>fn(ref.lookup_id,project_library_id)):null;
        const readFootprint=async()=>{
            const id=footprint.lookup_id,lib=project_library_id;
            if(!id||!lib)return null;
            const item=await attempt(()=>eda.lib_Footprint.get(id,lib));
            if(!item)return null;
            if(item.uuid!==id || item.libraryUuid!==lib){
                footprint.status="identity_mismatch";
                return null;
            }
            footprint.project_item={id,library_id:lib};
            if(!await sameTab())return null;
            return attempt(()=>eda.lib_Footprint.getGeometry(id,lib));
        };
        const [dev,sym,fp]=await Promise.all([
            get(device,(id,lib)=>eda.lib_Device.get(id,lib)),
            get(symbol,(id,lib)=>eda.lib_Symbol.getGeometry(id,lib,instance.unit??undefined)),
            readFootprint()
        ]);
        let project_device=null;
        if(dev){
            if(dev.uuid!==device.lookup_id || dev.libraryUuid!==project_library_id) device.status="identity_mismatch";
            else {
                device.status="present";
                project_device={id:dev.uuid,name:text(dev.name),part:text(dev.property?.supplierId),
                    symbol:reference(dev.association?.symbol),footprint:reference(dev.association?.footprint),
                    unit_count:Array.isArray(dev.subPartNames)?dev.subPartNames.length:null};
            }
        }
        const geometry=(ref,item,key,kind)=>{
            if(!item) return null;
            if(item.uuid!==ref.lookup_id || item.libraryUuid!=null && item.libraryUuid!==project_library_id)
                ref.status="identity_mismatch";
            else if(!Array.isArray(item[key])) ref.status="invalid_geometry";
            else {
                ref.status="present";
                return item[key].map(p=>row(p,kind));
            }
            return null;
        };
        if(sym?.pins?.length>4096 || fp?.pads?.length>10000) return {issue:"instance_size"};
        let symbol_pins=geometry(symbol,sym,"pins","symbol");
        if(symbol_pins){
            // A missing unit argument can select the first unit on the host.
            const units=project_device?.symbol?.id===symbol.lookup_id && Array.isArray(dev.subPartNames)?
                dev.subPartNames:[];
            if((sym.subPartName!=null && sym.subPartName!=="" && sym.subPartName!==instance.unit) ||
                (units.length>1 && (!instance.unit || sym.subPartName!==instance.unit)) ||
                (instance.unit && units.some(text) && units.filter(n=>n===instance.unit).length!==1)){
                symbol.status="unit_unresolved";
                symbol_pins=null;
            }
        }
        return {instance,project_library_id,project_device,references:{device,symbol,footprint},
            pins:Array.isArray(pins)?pins.map(p=>row(p,"live")):null,
            symbol_pins,pads:geometry(footprint,fp,"pads","pad")};
    };
    const first=await observe();
    if(first.issue) return first;
    const second=await observe();
    if(second.issue || JSON.stringify(first)!==JSON.stringify(second)) return changed;
    const after=await attempt(source);
    if(after?.header!==before.header || after.body!==before.body) return changed;
    return {...first,attributes:attrs,observed_at:new Date().toISOString()};
});
