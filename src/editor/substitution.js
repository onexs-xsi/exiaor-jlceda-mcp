return readPage(async () => {
    const stamp = async () => {
        const raw=await eda.sys_FileManager.getDocumentSource();
        return typeof raw==="string" && raw ? guardSource(raw) : null;
    };
    const samePage = async () => {
        const now=await active();
        return now?.parentProjectUuid===uuid && now.uuid===page.uuid && now.tabId===current.tabId && now.documentType===1;
    };
    const initial=await stamp();
    if (!initial) return {issue:"no_source"};
    if (!(await samePage())) return {issue:"page_changed"};
    const parts=eda.sch_PrimitiveComponent;
    const placed=await parts.get(query.id);
    if (placed?.primitiveId!==query.id || placed.componentType!=="part") return {issue:"part_missing"};
    const system=await eda.lib_LibrariesList.getSystemLibraryUuid();
    if (!system) return {issue:"system_library_unavailable"};
    const device=await eda.lib_Device.get(query.device_id,system);
    if (device?.uuid!==query.device_id || device.libraryUuid!==system) return {issue:"device_missing"};
    const prop=device.property ?? {};
    if (prop.supplierId!==query.expected_part) return {issue:"device_changed"};
    const units=device.subPartNames ?? [];
    if (!Array.isArray(units) || units.length>1024) return {issue:"substitution_size"};
    if (query.sub_part!=null && !units.includes(query.sub_part)) return {issue:"unknown_sub_part"};
    const unit=query.sub_part ?? (units.length===1?units[0]:null);
    const reasons=[];
    const sym=device.association?.symbol, fp=device.association?.footprint;
    const systemSymbol=sym?.libraryUuid===system && !!sym.uuid;
    const systemFootprint=fp?.libraryUuid===system && !!fp.uuid;
    const attempt=async get=>{try {return await get();} catch {return null;}};
    let geometry=null, padData=null;
    if (!systemSymbol) reasons.push("no_system_symbol_association");
    else if (unit==null && units.length>1) reasons.push("select_candidate_sub_part");
    else {
        geometry=await attempt(()=>eda.lib_Symbol.getGeometry(sym.uuid,system,unit??undefined));
        if (!Array.isArray(geometry?.pins) || (geometry.uuid && geometry.uuid!==sym.uuid) ||
            (unit!=null && geometry.subPartName!=null && geometry.subPartName!==unit)) {
            geometry=null; reasons.push("candidate_symbol_geometry_unavailable");
        }
    }
    if (systemFootprint) {
        padData=await attempt(()=>eda.lib_Footprint.getGeometry(fp.uuid,system));
        if (!Array.isArray(padData?.pads) || (padData.uuid && padData.uuid!==fp.uuid)){
            padData=null;reasons.push("candidate_pad_geometry_unavailable");
        }
    } else reasons.push("no_system_footprint_geometry");
    if (!(await samePage())) return {issue:"page_changed"};
    const pins=await parts.getAllPinsByPrimitiveId(query.id);
    if (!Array.isArray(pins)) return {issue:"no_pin_data"};
    if (pins.length+(geometry?.pins.length??0)>4096 || (padData?.pads.length??0)>10000) return {issue:"substitution_size"};
    const point=(x,y)=>Number.isFinite(x)&&Number.isFinite(y)?[x,y]:null;
    const number=v=>v==null?"":String(v);
    const anchor=point(placed.x,placed.y);
    // Native library pin X/Y is the connection point relative to the symbol anchor.
    const orientation=()=>{
        if (!anchor || !Number.isFinite(placed.rotation) || typeof placed.mirror!=="boolean") return null;
        const deg=((placed.rotation%360)+360)%360;
        const quarter=[[1,0],[0,1],[-1,0],[0,-1]];
        return quarter[deg/90] ?? [Math.cos(deg*Math.PI/180),Math.sin(deg*Math.PI/180)];
    };
    const basis=orientation(), flip=placed.mirror?-1:1;
    const projectPin=xy=>{
        if (!xy || !basis) return null;
        const [c,s]=basis;
        const [x,y]=xy;
        return point(anchor[0]+flip*(c*x-s*y),anchor[1]+s*x+c*y);
    };
    const offset=p=>p&&anchor?point(p[0]-anchor[0],p[1]-anchor[1]):null;
    const unproject=delta=>delta&&basis?point(basis[0]*flip*delta[0]+basis[1]*delta[1],
        -basis[1]*flip*delta[0]+basis[0]*delta[1]):null;
    const reference=r=>r==null?null:{name:r.name??null,id:r.uuid??null,library_id:r.libraryUuid??null};
    const namedRef=async (ref,allowed,api)=>{
        const result=reference(ref);
        if (result && allowed && !result.name){
            const linked=await attempt(()=>api.get(ref.uuid,system));
            if (linked?.uuid===ref.uuid && linked.libraryUuid===system) result.name=linked.name??null;
        }
        return result;
    };
    const [symbolRef,footprintRef]=await Promise.all([namedRef(sym,systemSymbol,eda.lib_Symbol),
        namedRef(fp,systemFootprint,eda.lib_Footprint)]);
    const live=pins.map(p=>{
        const at=point(p.x,p.y),relative=offset(at);
        return {id:p.primitiveId??null,number:number(p.pinNumber),name:p.pinName??null,
            direction:p.pinType??null,rotation:p.rotation??null,no_connect:p.noConnected??null,at,relative,local:unproject(relative)};
    });
    const proposed=geometry?.pins.map(p=>{
        const local=point(p.x,p.y),at=projectPin(local);
        return {id:p.pinId??null,number:number(p.pinNumber),name:p.pinName??null,direction:p.direction??null,
            rotation:p.rotation??null,local,at,relative:offset(at)};
    })??null;
    if (live.some(p=>!p.at)) reasons.push("missing_placed_pin_positions");
    if (proposed?.some(p=>!p.at)) reasons.push("unprojectable_candidate_pins");
    const result={
        placed:{id:placed.primitiveId,designator:placed.designator??null,name:placed.name??null,part:placed.supplierId??null,
            device:reference(placed.component),symbol:reference(placed.symbol),footprint:reference(placed.footprint),
            unit:placed.subPartName??null,manufacturer:placed.manufacturer??null,model:placed.manufacturerId??null,
            bom:placed.addIntoBom??null,pcb:placed.addIntoPcb??null,at:anchor,rotation:placed.rotation??null,mirror:placed.mirror??null},
        candidate:{id:device.uuid,library_id:system,designator:prop.designator??null,name:device.name??null,part:prop.supplierId,
            symbol:symbolRef,footprint:footprintRef,unit,units,manufacturer:prop.manufacturer??null,
            model:prop.manufacturerId??null,bom:prop.addIntoBom??null,pcb:prop.addIntoPcb??null},
        live,proposed,pad_numbers:padData?.pads.map(p=>number(p.padNumber))??null,reasons,contacts:[],
        observed_at:new Date().toISOString()
    };
    if (["summary","pins","contacts"].includes(query.view)) {
        const locations=new Map();
        for (const pin of [...live,...(proposed??[])]) {
            if (pin.at) locations.set(JSON.stringify(pin.at),pin.at);
        }
        const probes=[...locations.values()];
        let work=0;
        const push=(at,contact)=>{result.contacts.push({at,...contact});};
        const [wires,components]=await Promise.all([eda.sch_PrimitiveWire.getAll(),parts.getAll(undefined,false)]);
        if (!Array.isArray(wires)||!Array.isArray(components)) return {issue:"invalid_data"};
        if (wires.length>25000 || components.length>2000) return {issue:"substitution_size"};
        let skipped=0,segmentCount=0,otherPinCount=0;
        for (const wire of wires) {
            if (!Array.isArray(wire.line) || wire.line.length%4!==0){skipped++;continue;}
            segmentCount+=wire.line.length/4;
            work+=probes.length*wire.line.length/4;
            if (work>3000000 || segmentCount>50000) return {issue:"substitution_size"};
            for(let i=0;i<wire.line.length;i+=4){
                const [ax,ay,bx,by]=wire.line.slice(i,i+4);
                if (![ax,ay,bx,by].every(Number.isFinite)){skipped++;continue;}
                const dx=bx-ax,dy=by-ay,length=Math.hypot(dx,dy);
                for (const xy of probes){
                    const [x,y]=xy;
                    const exactEnd=(x===ax&&y===ay)||(x===bx&&y===by);
                    const eps=64*Number.EPSILON*Math.max(1,Math.abs(x),Math.abs(y),Math.abs(ax),Math.abs(ay),Math.abs(bx),Math.abs(by));
                    const t=length===0?0:Math.max(0,Math.min(length,((x-ax)*dx+(y-ay)*dy)/length));
                    if (!exactEnd && (length===0 || Math.hypot(x-ax-t*dx/length,y-ay-t*dy/length)>eps)) continue;
                    push(xy,{kind:exactEnd?"wire_endpoint":"wire_segment",id:wire.primitiveId,net:wire.net??null,
                        segment:i/4,match:exactEnd?"exact":"within_numeric_precision"});
                    if (result.contacts.length>30000) return {issue:"substitution_size"};
                }
            }
        }
        const others=components.filter(p=>p.componentType==="part" && p.primitiveId!==placed.primitiveId);
        let missingGroups=0;
        for (let i=0;i<others.length;i+=8) {
            if (!(await samePage())) return {issue:"page_changed"};
            const batch=others.slice(i,i+8);
            const lists=await Promise.all(batch.map(p=>attempt(()=>parts.getAllPinsByPrimitiveId(p.primitiveId))));
            for (const [k,group] of lists.entries()){
                if (!Array.isArray(group)){missingGroups++;continue;}
                otherPinCount+=group.length;
                work+=group.length*probes.length;
                if (work>3000000 || otherPinCount>50000) return {issue:"substitution_size"};
                for (const pin of group) {
                    if (!point(pin.x,pin.y)){skipped++;continue;}
                    for (const xy of probes){
                        const dx=xy[0]-pin.x,dy=xy[1]-pin.y;
                        const eps=64*Number.EPSILON*Math.max(1,Math.abs(pin.x),Math.abs(pin.y),Math.abs(xy[0]),Math.abs(xy[1]));
                        if(Math.hypot(dx,dy)>eps) continue;
                        push(xy,{kind:"other_part_pin",id:pin.primitiveId??null,component_id:batch[k].primitiveId,
                            number:number(pin.pinNumber),match:dx===0&&dy===0?"exact":"within_numeric_precision"});
                        if (result.contacts.length>30000) return {issue:"substitution_size"};
                    }
                }
            }
        }
        if(skipped || missingGroups) reasons.push("some_page_contact_geometry_unavailable");
        result.contact_scope={wires:wires.length,other_parts:others.length,unreadable_pin_groups:missingGroups,skipped_geometry:skipped};
    }
    if (!(await samePage())) return {issue:"page_changed"};
    if (await stamp()!==initial) return {issue:"substitution_changed"};
    return result;
});
