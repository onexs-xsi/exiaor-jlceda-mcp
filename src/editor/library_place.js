// Only the exact project-worker search item may be passed to create(). No
// lookup by supplier code or name, including for a device without a C-number.
const created={device_id:q.device_id,symbol_id:q.symbol_id,footprint_id:q.footprint_id};
const linkedDevice=q.operation==="link_project_device";
const parts=eda.sch_PrimitiveComponent;
const placeGrid=v=>Number.isInteger(v*2) && v*2>=-2147483648 && v*2<=2147483647;
const placedPoint=t=>{
    ensure(placeGrid(t.pin_x) && placeGrid(t.pin_y));
    const [a,b]=[[1,0],[0,1],[-1,0],[0,-1]][q.rotation/90];
    const x=q.x+(q.mirror?-1:1)*(a*t.pin_x-b*t.pin_y);
    const y=q.y+b*t.pin_x+a*t.pin_y;
    ensure(placeGrid(x) && placeGrid(y));
    return {number:t.number,x,y};
};

// Compare the actual unit ID rather than treating the label returned by
// the library and the key returned on the page as interchangeable.
const unitEvidence=sym=>{
    if(!nonblank(sym.unit) || sym.asset.subPartNames?.length!==1)return null;
    const {body}=sourceDocument(sym.raw,q.symbol_id,"SYMBOL");
    const pins=[];
    let id;
    for(const line of body.trimEnd().split("\n")){
        if(!line.trim())continue;
        const [a,b]=sourceFields(line.trimEnd().replace(/\|$/,""));
        const h=sourceHeaderObject(a),d=sourceHeaderObject(b);
        if(h.type==="PART"){
            if(id || !nonblank(h.id) || d.title!==sym.unit)return null;
            id=h.id;
        }
        if(h.type==="PIN")pins.push(d.partId);
    }
    return id && pins.length===sym.rows.length && pins.every(p=>p===id)?id:null;
};
// Project workers can refresh document envelopes when an instance is placed.
// The complete recorded digest remains mandatory before dispatch. Afterwards
// independently compare the full drawing records, geometry and references.
const placementContent=async(hit,sym,fp)=>{
    const drawing=(sample,kind)=>{
        const {body}=sourceDocument(sample.raw,created[kind+"_id"],kind.toUpperCase());
        let nested=false;
        const records=[];
        for(const line of body.trimEnd().split("\n")){
            if(!line.trim())continue;
            const [a,b]=sourceFields(line.trimEnd().replace(/\|$/,""));
            const h=sourceHeaderObject(a),d=sourceHeaderObject(b);
            if(h.type==="DOCHEAD"){
                ensure(!nested && records.length===1 && records[0][0].type==="META" &&
                    d.uuid===created[kind+"_id"] && d.docType===kind.toUpperCase());
                nested=true;
                continue;
            }
            delete h.ticket;
            delete h.firstTicket;
            records.push([h,d]);
        }
        return [sample.asset.name,sample.asset.type,sample.asset.libraryUuid,sample.unit,
            sample.geometry,records];
    };
    return libraryHash([hit.uuid,hit.name,hit.libraryUuid,hit.symbol,hit.footprint,hit.otherProperty,
        hit.supplierId,drawing(sym,"symbol"),drawing(fp,"footprint")]);
};
const projectDevice=async(afterDispatch=false)=>{
    // Linked definitions have their own names and native primitive IDs, not
    // the body1 / pinN layout of definitions generated for a new device.
    const seen=linkedDevice?await observeLink():await collect(q.tab,created);
    ensure(!seen.issue);
    const hit=linkedDevice?seen.device:seen.added.device;
    // The user-visible selector and project-worker metadata have distinct
    // roles. Do not adopt a hit from another library for native placement.
    ensure(hit.libraryUuid===uuid && hit.symbol?.libraryUuid===uuid && hit.footprint?.libraryUuid===uuid);
    association(hit,"symbol");
    association(hit,"footprint");
    const props=hit.otherProperty;
    const template=props?.Designator,part=props?.["Supplier Part"]||null;
    ensure(typeof template==="string" && /^[A-Z]{1,8}\?$/.test(template));
    ensure(part===null || typeof part==="string" && /^C[0-9]{1,31}$/.test(part));
    ensure(!props.Symbol || props.Symbol===q.symbol_id);
    ensure(!props.Footprint || props.Footprint===q.footprint_id);
    await checkDevice(hit,template,part);
    const sym=linkedDevice?seen.sym:await snapshotAsset("symbol");
    const fp=linkedDevice?seen.fp:await snapshotAsset("footprint");
    const readback_sha256=await readbackHash(hit,sym,fp);
    ensure(sym.rows.length===q.terminal_count && fp.rows.length===q.terminal_count);
    const content=await placementContent(hit,sym,fp),unit_id=unitEvidence(sym);
    if(!afterDispatch){
        // Both the exact new envelope and the unchanged drawing content must
        // come from one verified placement. No fallback to a nearby revision.
        const repeat=q.previous_placement_plan_id!==undefined;
        ensure(readback_sha256===(repeat?q.previous_post_library_sha256:q.readback_sha256));
        if(repeat)ensure(content===q.previous_library_content_sha256);
        if(linkedDevice)ensure(seen.assets_sha256===(repeat?q.previous_post_assets_sha256:q.assets_sha256));
    }
    if(linkedDevice){
        return {hit,unit:sym.unit,unit_id,content,layout:seen.mapping,definition:[template,part],
            assets_sha256:seen.assets_sha256,readback_sha256};
    }
    const {body}=sourceDocument(sym.raw,q.symbol_id,"SYMBOL");
    const order=new Map();
    let box;
    for(const line of body.trimEnd().split("\n")){
        if(!line.trim())continue;
        const [a,b]=sourceFields(line.trimEnd().replace(/\|$/,""));
        const h=sourceHeaderObject(a),d=sourceHeaderObject(b);
        if(h.type==="RECT"){
            ensure(!box && h.id==="body1" && d.dotX2===-d.dotX1 && d.dotY2===-d.dotY1);
            box=[d.dotX2-d.dotX1,d.dotY2-d.dotY1];
        }
        if(h.type==="ATTR" && d.key==="Pin Number"){
            ensure(!order.has(d.parentId));
            order.set(d.parentId,d.value);
        }
    }
    ensure(box && order.size===sym.rows.length);
    const pins=new Map(sym.rows.map(p=>[p.pinNumber,p])),pads=new Map(fp.rows.map(p=>[p.padNumber,p]));
    ensure(pins.size===order.size && pads.size===order.size);
    const layout=sym.rows.map((_,i)=>{
        const number=order.get("pin"+(i+1)),pin=pins.get(number),pad=pads.get(number);
        ensure(pin && pad && pads.delete(number));
        return {number,name:pin.pinName,direction:pin.direction,pin_x:pin.x,pin_y:pin.y,
            pin_rotation:pin.rotation,length:pin.length,pad_x:pad.x,pad_y:pad.y,pad_width:pad.width,pad_height:pad.height};
    });
    return {hit,unit:sym.unit,unit_id,content,layout,definition:[template,part,...box],readback_sha256};
};

// A clear origin does not imply free contacts. Refuse an accidental electrical
// attachment even when only one of the live or source channels reports it.
const isolatedSites=async (source,pins,skip)=>{
    const evidence=pageEvidence(source);
    ensure(evidence && (skip || await pagePositionAvailable(evidence,q)));
    const probes=pins.map(p=>[p.x,p.y,p.x,p.y]);
    ensure(evidence.wirePathStatus(probes,null,true)==="clear");
    const [rows,wires]=await Promise.all([parts.getAll(undefined,false),eda.sch_PrimitiveWire.getAll()]);
    ensure(evidence.matchesComponents(rows) && Array.isArray(wires));
    let count=0;
    for(const wire of wires){
        const groups=wireGroups(wire?.line);
        ensure(groups && (count+=groups.length)*probes.length<=2000000 &&
            !groups.some(g=>probes.some(p=>drawingTouches(p,g))));
    }
    const key=(x,y)=>JSON.stringify([x,y]),sites=new Set(pins.map(p=>key(p.x,p.y)));
    const others=rows.filter(row=>row.primitiveId!==skip && row.componentType!=="sheet");
    ensure(others.length<=2000 && !others.some(row=>row.componentType!=="part" && sites.has(key(row.x,row.y))));
    const items=others.filter(row=>row.componentType==="part");
    let total=0;
    for(let start=0;start<items.length;start+=8){
        ensure(await sameAnchor(q.tab));
        const lists=await Promise.all(items.slice(start,start+8).map(p=>parts.getAllPinsByPrimitiveId(p.primitiveId)));
        for(const list of lists){
            ensure(Array.isArray(list) && list.length && (total+=list.length)<=50000);
            const ids=new Set();
            for(const p of list){
                ensure(nonblank(p?.primitiveId) && !ids.has(p.primitiveId) &&
                    Number.isFinite(p.x) && Number.isFinite(p.y) && !sites.has(key(p.x,p.y)));
                ids.add(p.primitiveId);
            }
        }
    }
    return rows;
};
const inspectPlacement=async writing=>{
    try{
        if(writing)ensure(q.tab===current.tabId && version===q.version && Date.now()<q.expires*1000);
        else q.tab=current.tabId;
        ensure(await sameAnchor(q.tab));
        const source=await eda.sys_FileManager.getDocumentSource();
        const guard=guardSource(source);
        ensure((!writing || guard===q.guard) && drawingRecords(source,true));
        let bound;
        try{bound=await projectDevice();}catch{return {issue:"created_device_changed"};}
        let pins;
        try{
            pins=bound.layout.map(placedPoint);
            ensure(new Set(pins.map(p=>JSON.stringify([p.x,p.y]))).size===pins.length);
            await isolatedSites(source,pins,null);
        }catch{return {issue:"position_unavailable"};}
        ensure(await anchored(q.tab,guard));
        if(writing){
            ensure(drawingEqual(pins,q.pins));
            return {source,bound,pins};
        }
        const {definition,layout,readback_sha256,assets_sha256}=bound;
        return {tab:q.tab,guard,source,definition,layout,pins,readback_sha256,assets_sha256,
            library_content_sha256:bound.content};
    }catch{return {issue:"page_changed"};}
};
