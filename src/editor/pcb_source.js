// A PAD_NET record names an electrical terminal within a component and carries
// a footprint-local ID. Compare the complete concatenation from the source
// against the independently observed instance ID; never split a getter ID.
const pcbPadNumber=v=>typeof v==="string"?v:Number.isSafeInteger(v)&&v>=0?String(v):null;
const pcbPadMapping=(id,d)=>{
    let k=id;
    try{if(typeof k==="string")k=JSON.parse(k);}catch{k=null;}
    const valid=Array.isArray(k)&&k.length===4&&k[0]==="PAD_NET";
    return {component_id:valid&&typeof k[1]==="string"?k[1]:null,
        source_number:valid?pcbPadNumber(k[2]):null,source_local_id:valid&&typeof k[3]==="string"?k[3]:null,
        source_net:typeof d?.padNet==="string"?d.padNet:null};
};
const pcbPadTerminalIndex=()=>{
    const numbers=new Map(),byInstance=new Map(),nativeIds=new Map(),nativeNumbers=new Map();
    const key=(owner,value)=>JSON.stringify([owner,value]);
    const named=v=>typeof v==="string" && v.trim()!=="";
    const add=(map,k,m)=>{if(!map.has(k))map.set(k,[]);map.get(k).push(m);};
    const increment=(map,k)=>map.set(k,(map.get(k)??0)+1);
    const full=m=>named(m.component_id)&&named(m.source_local_id)?m.component_id+m.source_local_id:null;
    const sourceRows=id=>byInstance.get(id)??[];
    const nativeCount=id=>nativeIds.get(id)??0;
    const sourceNumberCount=(owner,n)=>numbers.get(key(owner,n))??0;
    const nativeNumberCount=(owner,n)=>nativeNumbers.get(key(owner,n))??0;
    return {full,sourceRows,nativeCount,sourceNumberCount,nativeNumberCount,add(m){
        if(!named(m.component_id))return;
        if(named(m.source_number))increment(numbers,key(m.component_id,m.source_number));
        if(full(m)!==null)add(byInstance,full(m),m);
    },register(id,owner,n){
        if(named(id))increment(nativeIds,id);
        if(named(owner)&&named(n))increment(nativeNumbers,key(owner,n));
    },resolve(id,owner,number,net,via=false){
        const rows=sourceRows(id);
        if(!named(id)||nativeCount(id)!==1)return {status:"native_id_missing_or_ambiguous",row:null};
        if(rows.length!==1)return {status:rows.length?"source_instance_id_ambiguous":"no_source_match",row:null};
        const row=rows[0];
        if(!via&&row.component_id!==owner)return {status:"source_owner_conflict",row:null};
        const expected=via?row.source_local_id:number;
        const status=expected===null||row.source_number===null?"number_unknown":
            row.source_number!==expected?"number_conflict":!named(expected)?"unnumbered_native_pad":
            sourceNumberCount(row.component_id,expected)!==1||!via&&nativeNumberCount(owner,expected)!==1?"number_ambiguous":
            typeof net!=="string"||row.source_net===null?"net_unknown":row.source_net!==net?"net_conflict":
            via?"component_via_id_net_agree":"owner_id_number_net_agree";
        return {row,status};
    }};
};

// A round board pad can report only the first ELLIPSE dimension in mm,
// rounded to three decimals. This check corroborates an independent mil
// dimension. Never derive mil geometry from the lossy tuple alone.
const pcbMixedEllipseWidth = (width,mil) => {
    if (![width,mil].every(n=>Number.isFinite(n)&&n>0)) return null;
    const mm=mil*0.0254;
    if (Math.abs(width-mm)<=64*Number.EPSILON*Math.max(width,mm)) return "matching_mixed_ellipse";
    if (width===Math.round(mm*1000)/1000) return "matching_rounded_mixed_ellipse";
    return null;
};

// Separate the record envelope without assuming that a string inside the header cannot contain "||".
const pcbRecord = line => {
    if (!line.endsWith("|")) return null;
    for (let cut=line.indexOf("||");cut!==-1;cut=line.indexOf("||",cut+2)) {
        let header;
        try {header=JSON.parse(line.slice(0,cut));} catch {continue;}
        if (!header || typeof header.type!=="string") return null;
        return {header,raw:line.slice(cut),body:()=>JSON.parse(line.slice(cut+2,-1))};
    }
    return null;
};
// The editor terminates records with a pipe before the next record. It
// can omit that separator at EOF. Accept this only for a complete JSON body.
const pcbRows = source => {
    const rows=source.trimEnd().split("\n"),last=rows.length-1;
    if (!rows[last].endsWith("|")) {
        rows[last]+="|";
        try {
            const item=pcbRecord(rows[last]);
            if (!item) return null;
            item.body();
        } catch {return null;}
    }
    return rows;
};

const pcbSourcePads = (source, candidates) => {
    const found=new Map();
    try {
        const rows=pcbRows(source);
        if (!rows) return null;
        let bound=false;
        for (const raw of rows) {
            if (!raw.trim()) continue;
            const record=pcbRecord(raw.trimEnd());
            if (!record) return null;
            const {header,body}=record;
            if (header.type==="DOCHEAD") {
                if (bound) return null;
                const meta=body();
                if (meta?.docType!=="PCB" || meta.uuid!==pcb.uuid) return null;
                bound=true;
                continue;
            }
            if (!bound) return null;
            if (header.type!=="PAD" || !candidates.has(header.id)) continue;
            if (!found.has(header.id)) found.set(header.id,[]);
            found.get(header.id).push(body());
        }
        return bound?found:null;
    } catch {return null;}
};

// Existing board-change plans consume just the independently located source dimensions.
const pcbPadDimensions = (source, candidates) => {
    const records=pcbSourcePads(source,candidates);
    if(!records) return null;
    const found=new Map();
    for(const [id,rows] of records){
        if(rows.length!==1 || !rows[0]) return null;
        const row=candidates.get(id),rawPad=rows[0],shape=rawPad.defaultPad;
        const usable=!rawPad.parentId && !rawPad.parentComponentId &&
            row.x===rawPad.centerX && row.y===rawPad.centerY && row.layer===rawPad.layerId &&
            row.number===rawPad.num && row.plated===rawPad.plated &&
            ["ELLIPSE","RECT","OBLONG"].includes(shape?.padType) &&
            [shape.width,shape.height].every(v=>Number.isFinite(v) && v>0);
        found.set(id,usable?{type:shape.padType,width:shape.width,height:shape.height}:null);
    }
    return found;
};

// The shape getter can mix units. Compare to source dimensions, never derive a size from a guess.
const pcbInspectPadDimensions = (row, records, ambiguous) => {
    const unavailable=reason=>({status:"unavailable",reason});
    const conflict=reason=>({status:"conflict",reason});
    if(ambiguous) return unavailable("duplicate_native_id");
    if(!records) return unavailable("source_unavailable");
    const hits=records.get(row.id);
    if(!hits) return unavailable("no_direct_pad_record");
    if(hits.length!==1) return unavailable("duplicate_source_id");
    const p=hits[0],shape=p?.defaultPad;
    if(!p || [p.parentId,p.parentComponentId].some(v=>v!=null && v!=="")) return unavailable("not_a_direct_pad");
    if(["ComponentPad","COMPONENT_PAD"].includes(row.kind)) return conflict("owner_mismatch");
    if(!["Pad","PAD"].includes(row.kind)) return unavailable("native_pad_kind_unverified");
    if(!Number.isSafeInteger(p.layerId) || ![p.centerX,p.centerY].every(Number.isFinite) ||
        typeof p.plated!=="boolean" || typeof row.plated!=="boolean") return unavailable("identity_fields_incomplete");
    if(row.layer!==p.layerId) return conflict("layer_mismatch");
    if(row.x!==p.centerX || row.y!==p.centerY) return conflict("center_mismatch");
    if(row.plated!==p.plated) return conflict("plating_mismatch");
    const number=n=>typeof n==="string"?n:Number.isSafeInteger(n) && n>=0?String(n):null;
    if(number(row.number)===null || number(p.num)===null) return unavailable("number_unverified");
    if(number(row.number)!==number(p.num)) return conflict("number_mismatch");
    const types=["ELLIPSE","RECT","OBLONG","OVAL"];
    if(!Array.isArray(row.shape) || !types.includes(row.shape[0]) || !types.includes(shape?.padType))
        return unavailable("shape_unverified");
    // The native OBLONG enum's public string is OVAL. Only corroborate a
    // three-value OVAL tuple against the same explicit board-source tag.
    if(row.shape[0]==="OVAL"&&row.shape.length!==3 ||
        row.shape[0]!==shape.padType&&[row.shape[0],shape.padType].every(t=>t==="OVAL"||t==="OBLONG"))
        return unavailable("shape_unverified");
    if(row.shape[0]!==shape.padType) return conflict("shape_mismatch");
    const [width,height]=row.shape.slice(1,3);
    if(![width,height,shape.width,shape.height].every(v=>Number.isFinite(v) && v>0))
        return unavailable("dimensions_unverified");
    const close=(a,b)=>Math.abs(a-b)<=64*Number.EPSILON*Math.max(Math.abs(a),Math.abs(b));
    const nativeUnits=close(width,shape.width) && close(height,shape.height);
    const mixedEllipse=shape.padType==="ELLIPSE" && close(height,shape.height) &&
        pcbMixedEllipseWidth(width,shape.width);
    if(!nativeUnits && (!mixedEllipse ||
        (mixedEllipse==="matching_rounded_mixed_ellipse" && shape.width!==shape.height)))
        return unavailable("dimension_encoding_unverified");
    return {status:"matched",reason:nativeUnits?"matching_source_dimensions":mixedEllipse,
        dimensions:{type:shape.padType,width:shape.width,height:shape.height}};
};
