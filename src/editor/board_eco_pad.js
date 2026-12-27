// A component pin is addressed by its PCB owner and exact serialized local ID.
// Only the component-pin handle can submit this edit.
const ecoPadCheck=ok=>{if(!ok)boardStop("eco_target");};
const ecoPadSourceId=(lines,owner,part,number,net)=>{
    const matches=[],uid=[],footprint=[];
    for(const raw of lines){
        if(!raw.trim())continue;
        const line=raw.trimEnd(),r=pcbRecord(line);
        ecoPadCheck(r);
        if(!["PAD_NET","ATTR","COMPONENT"].includes(r.header.type))continue;
        const d=sourceHeaderObject(sourceFields(line.slice(0,-1))[1]);
        if(r.header.type==="PAD_NET"){
            const m=pcbPadMapping(r.header.id,d);
            if(m.component_id===owner && m.source_number===number)matches.push(m);
        }else if(r.header.type==="ATTR" && d.parentId===owner){
            if(d.key==="Unique ID")uid.push(d.value);
            if(d.key==="Footprint")footprint.push(d.value);
        }else if(r.header.type==="COMPONENT" && r.header.id===owner){
            ecoPadCheck(d.attrs?.["Unique ID"]===part.unique_id &&
                (d.attrs.Footprint==null || d.attrs.Footprint==="" || d.attrs.Footprint===part.footprint?.id));
        }
    }
    ecoPadCheck(matches.length===1 && boardRef(matches[0].source_local_id) &&
        matches[0].source_net===net && uid.length<=1 && (!uid.length || uid[0]===part.unique_id) &&
        footprint.length<=1 && (!footprint.length || footprint[0]==="" || footprint[0]===part.footprint?.id));
    return owner+matches[0].source_local_id;
};
const ecoPadFields=(pin,id,number,net)=>pin && pin.getState_PrimitiveId()===id &&
    boardNumber(pin.getState_PadNumber())===number && pin.getState_Net()===net &&
    pin.getState_PrimitiveLock()===false;
const ecoPadMatches=(pin,owner,id,number,net)=>ecoPadFields(pin,id,number,net) &&
    pin.getState_PrimitiveType()==="ComponentPad" && pin.getState_ParentComponentPrimitiveId()===owner;
// Compare the two native representations directly, without unit conversion or
// rounding. Flattening polygons, normalizing hole dimensions or using a bbox
// would discard information used to corroborate the ownerless global Pad.
const ecoPadGeometry=pin=>{
    const x=pin.getState_X(),y=pin.getState_Y(),layer=pin.getState_Layer(),
        shape=pin.getState_Pad(),hole=pin.getState_Hole();
    ecoPadCheck(Number.isFinite(x) && Number.isFinite(y) && Number.isSafeInteger(layer) && layer>0 &&
        Array.isArray(shape));
    const positive=v=>Number.isFinite(v) && v>0;
    if(shape[0]==="POLYGON"){
        let count=0,numbers=0;
        const visit=(v,depth)=>{
            if(++count>8192 || depth>8)return false;
            if(Number.isFinite(v)){++numbers;return true;}
            if(typeof v==="string")return v.length>0 && v.length<=32;
            if(!Array.isArray(v) || !v.length || v.length>8192)return false;
            for(const item of v)if(!visit(item,depth+1))return false;
            return true;
        };
        ecoPadCheck(shape.length===2 && Array.isArray(shape[1]) && visit(shape[1],0) && numbers>=6);
    }else{
        ecoPadCheck(positive(shape[1]) && positive(shape[2]) && (
            ["ELLIPSE","OVAL"].includes(shape[0]) && shape.length===3 ||
            shape[0]==="RECT" && (shape.length===3 || shape.length===4 && Number.isFinite(shape[3]) && shape[3]>=0) ||
            shape[0]==="NGON" && shape.length===3 && Number.isInteger(shape[2]) && shape[2]>=3));
    }
    ecoPadCheck(hole===null || Array.isArray(hole) && positive(hole[1]) &&
        (hole[0]==="ROUND" && (hole.length===2 || hole.length===3 && positive(hole[2])) ||
         hole[0]==="SLOT" && hole.length===3 && positive(hole[2])));
    return JSON.stringify([x,y,layer,shape,hole]);
};
const ecoPadIsolated=async pin=>{
    const contacts=await pin.getConnectedPrimitives(false);
    ecoPadCheck(Array.isArray(contacts) && contacts.length===0);
};
// getConnectedPrimitives(false) does not enumerate neighboring pads. Look for
// contact or overlap of inscribed copper disks/rings, independent of rotation.
// Bounding boxes and the unmodeled remainder of a pad cannot prove contact.
const ecoPadCopperCore=p=>{
    const s=p.getState_Pad?.(),h=p.getState_Hole?.();
    if(p.getState_PadType?.()!==0 || typeof p.getState_SpecialPad!=="function")return null;
    const special=p.getState_SpecialPad();
    if(special!==undefined && !(Array.isArray(special) && special.length===0))return null;
    if(!Array.isArray(s) || !["ELLIPSE","RECT","OVAL"].includes(s[0]) ||
        ![s[1],s[2]].every(n=>Number.isFinite(n) && n>0))return null;
    const outer=Math.min(s[1],s[2])/2;
    if(h===null)return p.getState_Layer()===12?null:{outer,inner:0};
    if(!Array.isArray(h) || h[0]!=="ROUND" || !(h.length===2 || h.length===3 && h[1]===h[2]) ||
        !Number.isFinite(h[1]) || h[1]<=0 || p.getState_HoleOffsetX?.()!==0 ||
        p.getState_HoleOffsetY?.()!==0 || p.getState_Metallization?.()!==true || outer<=h[1]/2)return null;
    return {outer,inner:h[1]/2};
};
const ecoPadCheckNeighbors=(target,all)=>{
    const x=target.getState_X(),y=target.getState_Y(),layer=target.getState_Layer();
    const copper=n=>n===1 || n===2 || n===12 || Number.isInteger(n) && n>=15 && n<=44;
    ecoPadCheck(copper(layer));
    const core=p=>{try{return ecoPadCopperCore(p);}catch{return null;}};
    const a=core(target);
    for(const p of all){
        if(p===target)continue;
        const otherLayer=p.getState_Layer?.();
        if(!copper(otherLayer) || layer!==otherLayer && layer!==12 && otherLayer!==12)continue;
        const px=p.getState_X?.(),py=p.getState_Y?.();
        if(!Number.isFinite(px) || !Number.isFinite(py))continue;
        const d=Math.hypot(px-x,py-y);
        // Coincident centers cannot be cleared using only inscribed copper,
        // especially for slotted/offset drills or custom per-layer shapes.
        ecoPadCheck(d!==0);
        if(!a)continue;
        const b=core(p);
        if(!b)continue;
        const eps=32*Number.EPSILON*Math.max(1,Math.abs(x),Math.abs(y),Math.abs(px),Math.abs(py),a.outer,b.outer);
        ecoPadCheck(!(d<=a.outer+b.outer+eps && d+a.outer+eps>=b.inner && d+b.outer+eps>=a.inner));
    }
};
const ecoPadLookup=async(component,id,number,net,otherNet)=>{
    const owner=component.getState_PrimitiveId();
    const names=boardList(await eda.pcb_Net.getAllNetsName(),60000);
    const folded=s=>s.trim().toUpperCase();
    ecoPadCheck(names.every(n=>boardText(n)!==null) && folded(net)!==folded(otherNet) &&
        [net,otherNet].every(n=>names.includes(n) && names.filter(v=>folded(v)===folded(n)).length===1));
    const local=boardList(await component.getAllPins(),30000).filter(p=>
        p.getState_PrimitiveId()===id || boardNumber(p.getState_PadNumber())===number);
    const all=boardList(await eda.pcb_PrimitivePad.getAll(),30000);
    const global=all.filter(p=>p.getState_PrimitiveId()===id);
    ecoPadCheck(local.length===1 && global.length===1 && ecoPadMatches(local[0],owner,id,number,net));
    const pad=global[0],kind=pad.getState_PrimitiveType();
    ecoPadCheck(["Pad","ComponentPad"].includes(kind) && ecoPadFields(pad,id,number,net));
    if("getState_ParentComponentPrimitiveId" in pad){
        ecoPadCheck(typeof pad.getState_ParentComponentPrimitiveId==="function" &&
            pad.getState_ParentComponentPrimitiveId()===owner);
    }else ecoPadCheck(kind==="Pad");
    const geometry=ecoPadGeometry(local[0]);
    ecoPadCheck(ecoPadGeometry(pad)===geometry);
    ecoPadCheckNeighbors(pad,all);
    await ecoPadIsolated(local[0]);
    // This private digest is also compared at final lookup and after dispatch.
    return {pin:local[0],nets:await boardDigest(JSON.stringify([[...names].sort(),geometry]))};
};
const ecoPadProjection=(part,number,net)=>{
    const target=part.pins.filter(p=>p.number===number),physical=target.find(p=>p.kind==="physical_pad"),
        declared=target.find(p=>p.kind==="pads_terminal");
    ecoPadCheck(target.length===2 && physical?.net===net && declared?.net===net &&
        physical.source_assignment?.status==="agrees" && physical.source_assignment.number===number &&
        physical.source_assignment.net===net);
    return {...part,pins:boardSort(part.pins.map(p=>p===physical?{...p,net:null,
        source_assignment:{...p.source_assignment,net:null}}:p===declared?{...p,net:null}:p))};
};
// Preserve native part-table content as well as the set of named signals.
// Terminal wrapping and presentation order are immaterial to a net assignment.
const ecoPadReport=async(observation,ref,number,net)=>{
    const parsed=parseBoardPads(await eda.pcb_Net.getNetlist("PADS"),boardStop);
    ecoPadCheck(await boardDigest(parsed.revision_input)===observation.native_digest);
    const lines=parsed.revision_input.split("\n"),start=lines.indexOf("*NET*");
    const terminals=parsed.rows.filter(r=>r.kind==="terminal" && r.designator===ref && r.pin_number===number);
    ecoPadCheck(start>=0 && terminals.length===1 && terminals[0].net===net);
    const signals=lines.slice(start+1).filter(l=>l.startsWith("*SIGNAL*")).sort();
    const others=boardSort(parsed.rows.filter(r=>r!==terminals[0]));
    return boardDigest(JSON.stringify([lines.slice(0,start),signals,others]));
};
