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
const partFields=c=>[
    ["Designator",c.designator],["Name",c.name],
    ["Add into BOM",c.bom==null?null:c.bom?"yes":"no"],
    ["Convert to PCB",c.pcb==null?null:c.pcb?"yes":"no"],
    ...Object.entries(c.properties??{})
].filter(([,v])=>v!=null);
const partGeometryMatches=(r,w)=>r.data.x===w.x && r.data.y===-w.y &&
    r.data.rotation===w.rotation && r.data.isMirror===w.mirror;
const itemEditMatches=(c,id,before,after,oldPart)=>{
    const rows=drawingRecords(after);
    if(!rows) return false;
    if(c.kind.startsWith("remove_")){
        return !rows.byId.has(id) && !rows.rows.some(r=>r.data.parentId===id);
    }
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
