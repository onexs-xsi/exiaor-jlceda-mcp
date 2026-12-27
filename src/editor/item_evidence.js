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
const textItemMatches=(r,o)=>r?.type==="TEXT" && !r.data.parentId && !r.data.partId &&
    r.data.value===o.text && r.data.x===o.x && r.data.y===-o.y &&
    (r.data.rotation??0)===(o.rotation??0);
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
            for(const [key,value] of [["Device",before.device_id],["Symbol",before.symbol_id],
                ["Unique ID",before.unique_id],["Designator",before.designator]]){
                const fields=[...attrs.values()].filter(a=>a.key===key);
                if(typeof value!=="string" || !value.trim() || fields.length!==1 || fields[0].value!==value) return null;
            }
            const [placed,children]=await Promise.all([parts.getAll("part",false),eda.sch_PrimitiveAttribute.getAll(c.id)]);
            if(!Array.isArray(placed) || !Array.isArray(children) || children.length!==attrs.size) return null;
            const matches=placed.filter(p=>p?.primitiveId===c.id), item=matches[0];
            if(matches.length!==1 || item.componentType!=="part" || !drawingUnlocked(item) || item.parentPrimitiveId ||
                item.uniqueId!==before.unique_id || item.designator!==before.designator ||
                item.component?.uuid!==before.device_id || item.symbol?.uuid!==before.symbol_id ||
                (item.subPartName??"")!==(before.unit??"") || !partGeometryMatches(target,item)) return null;
            for(const a of children){
                if(!a || !attrs.has(a.primitiveId) || attrs.get(a.primitiveId).key!==a.key ||
                    a.parentPrimitiveId!==c.id || !drawingUnlocked(a))return null;
                attrs.delete(a.primitiveId);
            }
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
    if(c.kind==="add_text"){
        const prev=drawingRecords(before);
        return prev && !prev.byId.has(id) && textItemMatches(r,c);
    }
    const old=editItem(before,id);
    if(!old || !r || old.type!==r.type) return false;
    if(c.kind==="replace_text")
        return r.type==="TEXT" && old.data.value!==c.text &&
            drawingEqual(r.data,{...old.data,value:c.text});
    if(c.kind!=="update_part" || r.type!=="COMPONENT" ||
        old.data.partId!==r.data.partId || !itemField(r,"Device",oldPart.device_id)) return false;
    return partGeometryMatches(r,{x:c.x??oldPart.x,y:c.y??oldPart.y,
        rotation:c.rotation??oldPart.rotation,mirror:c.mirror??oldPart.mirror}) &&
        partFields(c).every(([k,v])=>itemField(r,k,v));
};
