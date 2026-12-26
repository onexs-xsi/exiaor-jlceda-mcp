// An attribute is addressed by its existing owner and exact native key. A
// standalone graphic is addressed by shape and primitive ID. Neither resolver
// searches in the symbol library or substitutes another type of primitive.
const artworkApi=shape=>shape==="attribute"?eda.sch_PrimitiveAttribute:
    shape==="text"?eda.sch_PrimitiveText:drawingApi("edit_"+shape);
const textStyles=[["font_size","fontSize","fontSize"],["bold","bold","fontWeight"],
    ["italic","italic","italic"],["underline","underLine","underline"]];
const artworkTargets=d=>d.kind==="adjust_annotations" ?
    d.items.map(item=>({...item,shape:"attribute"})) : d.items;

const artworkPatch=item=>{
    const {x,y,rotation}=item;
    switch(item.shape){
        case "attribute": {
            const changes={};
            for(const [key,v] of Object.entries({x,y,rotation,keyVisible:item.key_visible,valueVisible:item.value_visible}))
                if(v!=null) changes[key]=v;
            return changes;
        }
        case "rectangle": return {topLeftX:x,topLeftY:y,width:item.width,height:item.height};
        case "circle": return {centerX:x,centerY:y,radius:item.radius};
        case "polygon": return {line:item.points.flat()};
        case "arc": return {startX:item.start[0],startY:item.start[1],referenceX:item.reference[0],
            referenceY:item.reference[1],endX:item.end[0],endY:item.end[1]};
        case "text": {
            const patch={x,y,rotation};
            if(item.text!=null) patch.content=item.text;
            for(const [key,native] of textStyles) if(item[key]!=null) patch[native]=item[key];
            return patch;
        }
    }
};


const artworkLabel=async(item,records)=>{
    const wire=item.key==="NET", id=item.parent_id;
    const parent=records.byId.get(id);
    if(parent?.type!==(wire?"WIRE":"COMPONENT") || !drawingUnlocked(parent.data)) return null;
    if(wire && records.rows.some(row=>row.type==="LINE" && row.data.lineGroup===id &&
        !drawingUnlocked(row.data))) return null;
    const owner=await (wire?eda.sch_PrimitiveWire:parts).get(id);
    if(!owner || owner.primitiveId!==id || !wire && owner.componentType!=="part") return null;
    const candidates=records.rows.filter(row=>row.type==="ATTR" &&
        row.data.parentId===id && row.data.key===item.key);
    if(candidates.length!==1 || !connectionText(candidates[0].id)) return null;
    const record=candidates[0];
    const value=wire?owner.net:item.key==="Designator"?owner.designator:owner.name;
    if(!connectionText(value) || record.data.value!==value) return null;
    const list=await artworkApi("attribute").getAll(id);
    if(!Array.isArray(list)) return null;
    const found=list.filter(p=>p?.key===item.key);
    if(found.length!==1 || found[0].parentPrimitiveId!==id || found[0].primitiveId!==record.id) return null;
    return record;
};

// Coordinates in a native schematic record use the opposite Y axis. Compare
// both observations before dispatch and after each acknowledged mutation.
const artworkRead=(shape,row,record,request)=>{
    const {type,id,data:s}=record;
    if(!row || row.primitiveId!==id || !drawingUnlocked(s) ||
        !["",null,undefined,0].includes(s.partId)) return null;
    const omit=[];
    let fields;
    const point=(x,y,a,b)=>Number.isFinite(x) && Number.isFinite(y) && x===a && y===-b;
    const turn=n=>Number.isFinite(n) && n===(s.rotation??0);
    const label=t=>connectionText(t) && t===s.value && t.length<=1024;
    switch(shape){
        case "attribute": {
            const {x,y,rotation,keyVisible,valueVisible,key,value,parentPrimitiveId}=row;
            if(type!=="ATTR" || s.key!==key || parentPrimitiveId!==s.parentId || !label(value) ||
                ![keyVisible,valueVisible].every(v=>v===null || typeof v==="boolean") ||
                keyVisible!==(s.keyVisible??null) || valueVisible!==(s.valueVisible??null) ||
                !(point(x,y,s.x,s.y) || x===null && y===null && s.x===null && s.y===null) ||
                !(turn(rotation) || rotation===null && s.rotation==null)) return null;
            fields={x,y,rotation,key,value,keyVisible,valueVisible,parentPrimitiveId};
            omit.push("x","y","rotation","keyVisible","valueVisible");
            break;
        }
        case "text": {
            const {x,y,rotation,content}=row;
            if(type!=="TEXT" || s.parentId || !point(x,y,s.x,s.y) || !turn(rotation) || !label(content)) return null;
            fields={x,y,rotation,content};
            omit.push("x","y","rotation","value");
            for(const [key,native,sourceKey] of textStyles){
                if(request?.[key]==null) continue;
                const value=row[native]??null;
                if(value!==(s[sourceKey]??null) || value!=null &&
                    (key==="font_size"?!Number.isFinite(value):typeof value!=="boolean")) return null;
                fields[native]=value;
                omit.push(sourceKey);
            }
            break;
        }
        case "arc": {
            const {startX,startY,referenceX,referenceY,endX,endY}=row;
            if(type!=="ARC" || s.parentId || s.lineGroup || !point(startX,startY,s.startX,s.startY) ||
                !point(referenceX,referenceY,s.referX,s.referY) || !point(endX,endY,s.endX,s.endY)) return null;
            fields={startX,startY,referenceX,referenceY,endX,endY};
            omit.push("startX","startY","referX","referY","endX","endY");
            break;
        }
        case "circle": {
            const {centerX,centerY,radius}=row;
            if(type!=="CIRCLE" || s.parentId || !point(centerX,centerY,s.centerX,s.centerY) ||
                !(radius>0) || radius!==s.radius) return null;
            fields={centerX,centerY,radius};
            omit.push("centerX","centerY","radius");
            break;
        }
        case "rectangle": {
            const {topLeftX,topLeftY,width,height,cornerRadius}=row;
            if(type!=="RECT" || s.parentId || row.bindSchematicPageUuid!==null ||
                row.rotation!==0 || !turn(row.rotation) || !Number.isFinite(cornerRadius) ||
                !point(topLeftX,topLeftY,Math.min(s.dotX1,s.dotX2),Math.min(s.dotY1,s.dotY2)) ||
                !(width>0 && height>0) || width!==Math.abs(s.dotX1-s.dotX2) ||
                height!==Math.abs(s.dotY1-s.dotY2)) return null;
            fields={topLeftX,topLeftY,width,height,cornerRadius};
            omit.push("dotX1","dotX2","dotY1","dotY2");
            break;
        }
        case "polygon": {
            if(!["POLY","POLYGON"].includes(type) || s.parentId || s.lineGroup ||
                !Array.isArray(row.line) || row.line.length<6 || row.line.length%2 ||
                row.line.length>128 || !row.line.every(Number.isFinite)) return null;
            const path=s.dots;
            if(!Array.isArray(path) || path.length!==row.line.length ||
                !path.every((v,i)=>row.line[i]===(i%2?-v:v))) return null;
            fields={line:[...row.line]};
            omit.push("dots");
            break;
        }
        default:return null;
    }
    const stable={...s};
    for(const key of omit) delete stable[key];
    return {data:{id,shape,...fields},stable};
};

const artworkScene=async(d,source)=>{
    const records=drawingRecords(source);
    if(!records) return null;
    const selected=new Map(), items=[];
    for(const target of artworkTargets(d)){
        const api=artworkApi(target.shape);
        if(typeof api?.get!=="function" || typeof api.modify!=="function") return null;
        const record=target.shape==="attribute" ?
            await artworkLabel(target,records):records.byId.get(target.id);
        if(!record || selected.has(record.id) || record.data.parentId && target.shape!=="attribute") return null;
        const read=artworkRead(target.shape,await api.get(record.id),record,target);
        if(!read) return null;
        selected.set(record.id,read.stable);
        items.push(read.data);
    }
    // Preserve unrelated content and every unrequested style field.
    // An added or lost row also stops the group.
    const fixed=records.rows.map(({type,id,data})=>
        JSON.stringify([type,id,selected.has(id)?selected.get(id):data])).sort();
    return {items,fixed};
};

const inspectArtwork=async d=>{
    const blocked={issue:"artwork_conflict"};
    try{
        const source=await eda.sys_FileManager.getDocumentSource();
        const scene=await artworkScene(d,source);
        if(!scene || !scene.items.length || !samePageSource(source,await eda.sys_FileManager.getDocumentSource())) return blocked;
        const patches=artworkTargets(d).map(artworkPatch);
        for(const [i,patch] of patches.entries()){
            const row=scene.items[i];
            if(drawingEqual(row,{...row,...patch})) return blocked;
            if(row.shape==="rectangle" && row.cornerRadius*2>Math.min(patch.width,patch.height)) return blocked;
            if(row.shape==="attribute" && (patch.keyVisible || patch.valueVisible) &&
                (patch.x??row.x)===null) return blocked;
        }
        const id=d.items[0].parent_id??scene.items[0].id;
        const before={id,items:scene.items,scope:"Active page. Sequential native edits may stop partway. Check each primitive and the current page before continuing."};
        return {before,source,scene,patches};
    }catch{ return blocked; }
};
// Every new ID must be fresh. Require a one-row addition and matching native
// geometry before the next dispatch. The rest of the page stays host-local.
const newGraphicRows=records=>records.rows.map(({type,id,data})=>JSON.stringify([type,id,data])).sort();
// Deleting an arc must remove exactly its own standalone source record.
// Keep the comparison of all other records local to this editor invocation.
const inspectArcRemoval=async d=>{
    const blocked={issue:"artwork_conflict"};
    try{
        const api=artworkApi("arc");
        if(!["get","getAll","delete"].every(k=>typeof api?.[k]==="function"))
            return {issue:"drawing_unavailable"};
        const source=await eda.sys_FileManager.getDocumentSource();
        const records=drawingRecords(source), record=records?.byId.get(d.id);
        if(!record || record.type!=="ARC" || records.rows.some(r=>r.data.parentId===d.id ||
            r.data.lineGroup===d.id || r.data.partId===d.id)) return blocked;
        const item=artworkRead("arc",await api.get(d.id),record,d);
        if(!item || !samePageSource(source,await eda.sys_FileManager.getDocumentSource()))return blocked;
        const scene=newGraphicRows({rows:records.rows.filter(r=>r!==record)});
        return {before:item.data,scene};
    }catch{return blocked;}
};

const inspectNewGraphics=async d=>{
    const blocked={issue:"artwork_conflict"};
    try{
        const source=await eda.sys_FileManager.getDocumentSource();
        const records=drawingRecords(source);
        if(!records || !records.rows.length) return blocked;
        const known=new Set(records.byId.keys());
        for(const shape of new Set(d.items.map(s=>s.shape))){
            const api=artworkApi(shape);
            if(typeof api?.create!=="function" || typeof api.get!=="function") return blocked;
            const rows=await api.getAll();
            if(!Array.isArray(rows)) return blocked;
            for(const row of rows){
                if(!connectionText(row?.primitiveId)) return blocked;
                known.add(row.primitiveId);
            }
        }
        if(!samePageSource(source,await eda.sys_FileManager.getDocumentSource())) return blocked;
        const before={items:d.items,planned_steps:d.items.length,
            scope:"Standalone graphic primitives only. No electrical connectivity or layout clearance checks. Native creation may stop partway. Inspect confirmed IDs before continuing."};
        return {source,before,known,fixed:newGraphicRows(records)};
    }catch{ return blocked; }
};
const createGraphic=item=>{
    const api=artworkApi(item.shape);
    switch(item.shape){
        case "text": return api.create(item.x,item.y,item.text,item.rotation,
            undefined,undefined,item.font_size,item.bold,item.italic,item.underline);
        case "arc": return api.create(...item.start,...item.reference,...item.end);
        case "rectangle": return api.create(item.x,item.y,item.width,item.height,0,0);
        case "circle": return api.create(item.x,item.y,item.radius);
        case "polygon": return api.create(item.points.flat());
    }
};
const commitNewGraphics=async(d,before,matches,save)=>{
    const plan=await inspectNewGraphics(d);
    if(plan.issue || !drawingEqual(before,plan.before))
        return {state:"rejected",applied:false,saved:false,verified:false};
    const {source,fixed,known}=plan;
    const ids=[];
    const verify=async snapshot=>{
        const records=drawingRecords(snapshot);
        if(!records || records.rows.length!==fixed.length+ids.length) return false;
        const old={rows:records.rows.filter(r=>!ids.includes(r.id))};
        if(!drawingEqual(fixed,newGraphicRows(old))) return false;
        for(const [i,id] of ids.entries()){
            const item=d.items[i], record=records.byId.get(id);
            if(!record) return false;
            const row=await artworkApi(item.shape).get(id);
            const observed=artworkRead(item.shape,row,record,item);
            const expected={id,shape:item.shape,...artworkPatch(item)};
            if(item.shape==="rectangle") expected.cornerRadius=0;
            if(!observed || !drawingEqual(observed.data,expected)) return false;
        }
        return true;
    };
    const steps=d.items.map(item=>({phase:item.shape,write:()=>createGraphic(item),
        verify:(snapshot,id)=>{
            if(known.has(id)) return false;
            known.add(id);
            ids.push(id);
            return verify(snapshot);
        }}));
    return commitGroup({steps,source,matches,save,verify,creating:true});
};

const commitArtwork=async(d,before,matches,save)=>{
    const plan=await inspectArtwork(d);
    if(plan.issue || !drawingEqual(before,plan.before))
        return {state:"rejected",applied:false,saved:false,verified:false};
    const {source,scene,patches}=plan;
    const verify=async snapshot=>drawingEqual(scene,await artworkScene(d,snapshot));
    const steps=scene.items.map((row,i)=>{
        const api=artworkApi(row.shape);
        const patch=patches[i];
        return {id:row.id,phase:row.shape,
            // A host implementation may normalize its argument in place.
            // Never derive the expected value from a mutable host parameter.
            write:()=>api.modify(row.id,JSON.parse(JSON.stringify(patch))),
            verify:snapshot=>{
                Object.assign(row,patch);
                return verify(snapshot);
            }};
    });
    return commitGroup({id:before.id,steps,source,matches,save,verify});
};
