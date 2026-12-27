// The desktop page source encodes Y opposite to the schematic primitives API.
// Read only the current SCH_PAGE snapshot. This is not a history-log parser.
const pageEvidence = source => {
    if (typeof source!=="string" || !source) return null;
    const components=new Map(), wires=new Set(), spans=new Map(), names=new Map();
    const pinMarks=[], separateMarks=[];
    const at=new Map(), ids=new Set(), seen=new Set(), owners=new Set();
    const key=(x,y)=>JSON.stringify([x,y]);
    const add=(map,id,value)=>{
        if(!map.has(id)) map.set(id,[]);
        map.get(id).push(value);
    };
    const shape=segments=>{
        if(!Array.isArray(segments) || !segments.length) return null;
        const rows=[];
        for(const s of segments){
            if(!Array.isArray(s) || s.length!==4 || !s.every(Number.isFinite)) return null;
            const [x,y,u,v]=s;
            if(x===u && y===v) return null;
            rows.push(JSON.stringify([key(x,y),key(u,v)].sort()));
        }
        return JSON.stringify(rows.sort());
    };
    const dotWires=new Map();
    let unmodeledElectrical=false;
    try {
        const {body}=sourceDocument(source,page.uuid,"SCH_PAGE");
        const rows=body.trimEnd().split("\n");
        for(const [i,raw] of rows.entries()){
            const line=raw.trimEnd();
            if(!line) continue;
            if(!line.endsWith("|") && i!==rows.length-1) return null;
            const [outer,inner]=sourceFields(line);
            const h=JSON.parse(outer);
            const d=JSON.parse(inner.replace(/\|$/,""));
            if(!h || typeof h.type!=="string" || !d || typeof d!=="object" || Array.isArray(d))
                return null;
            if(h.type==="DOCHEAD") return null;
            const id=h.id;
            if(typeof id==="string" && id) seen.add(id);
            if(h.type.startsWith("BUS") || ["_NETLABEL_","NETLABEL","JUNCTION","PORT","NO_CONNECT"].includes(h.type) ||
                h.type==="ATTR" && d.key==="_NETLABEL_") unmodeledElectrical=true;
            if(h.type==="NO_CONNECT") separateMarks.push(d);
            if(!["COMPONENT","WIRE","LINE","ATTR"].includes(h.type)) continue;
            if(typeof id!=="string" || !id || ids.has(id)) return null;
            ids.add(id);
            if(typeof d.parentId==="string") owners.add(d.parentId);
            if(h.type==="COMPONENT"){
                if(!Number.isFinite(d.x) || !Number.isFinite(d.y)) return null;
                components.set(id,d);
                const origin=key(d.x,-d.y);
                at.set(origin,(at.get(origin)??0)+1);
            }
            if(h.type==="WIRE"){
                if(d.dots==null || Array.isArray(d.dots) && d.dots.length===0) wires.add(id);
                else dotWires.set(id,d.dots);
            }
            if(h.type==="LINE" && typeof d.lineGroup==="string"){
                const {startX:x,startY:y,endX:u,endY:v}=d;
                add(spans,d.lineGroup,[x,y,u,v].every(Number.isFinite)?[x,-y,u,-v]:null);
            }
            if(h.type==="ATTR" && d.key==="NET" && d.value!=="" && d.value!==null)
                add(names,d.parentId,d.value);
            if(h.type==="ATTR" && d.key==="NO_CONNECT") pinMarks.push(d);
        }
    } catch { return null; }
    return {
        pinMarks,separateMarks,
        hasId:id=>seen.has(id),
        wireAbsent:id=>!seen.has(id) && !spans.has(id) && !owners.has(id),
        // A device's pins can be far from its placement origin. Check every
        // component ID before treating the live pin inventory as complete.
        matchesComponents:rows=>{
            if(!Array.isArray(rows) || rows.length!==components.size) return false;
            const pending=new Set(components.keys());
            for(const c of rows){
                if(!pending.delete(c?.primitiveId) || typeof c.componentType!=="string" ||
                    !c.componentType.trim()) return false;
                if(c.componentType==="sheet") continue;
                const d=components.get(c.primitiveId);
                if(d.x!==c.x || -d.y!==c.y || !Number.isFinite(c.rotation) ||
                    d.rotation!==c.rotation || typeof c.mirror!=="boolean" || d.isMirror!==c.mirror)
                    return false;
            }
            return true;
        },
        emptyAt:(x,y)=>Number.isFinite(x) && Number.isFinite(y) && !at.has(key(x,y)),
        // Check all source WIREs, including ones not yet visible through getAll().
        // Exempt only an independently verified bound wire. Never exempt its neighbors.
        wirePathStatus:(target,except=null,pose=false)=>{
            if(pose && unmodeledElectrical || !pose && dotWires.size) return "unavailable";
            let queried=0;
            const touches=s=>(pose && (queried+=target.length)>2000000) || target.some(t=>drawingTouches(t,s));
            for(const [id,paths] of dotWires){
                if(spans.has(id) || !Array.isArray(paths) || !paths.length) return "unavailable";
                for(const path of paths){
                    if(!Array.isArray(path) || path.length<4 || path.length%2 || !path.every(Number.isFinite)) return "unavailable";
                    for(let i=2;i<path.length;i+=2){
                        const s=[path[i-2],-path[i-1],path[i],-path[i+1]];
                        if(touches(s)) return queried>2000000?"unavailable":"occupied";
                    }
                }
            }
            for(const id of wires){
                if(id===except) continue;
                const lines=spans.get(id);
                if(!lines?.length || lines.some(s=>!s)) return "unavailable";
                if(lines.some(touches)) return queried>2000000?"unavailable":"occupied";
            }
            // A grouped line whose parent is absent cannot be classified. An
            // independent graphic line, or a line of an identified non-wire, is not a WIRE.
            for(const [parent,lines] of spans){
                if(parent && !seen.has(parent) && lines.some(s=>!s || touches(s)))
                    return "unavailable";
            }
            return "clear";
        },
        hasComponent:(id,c)=>{
            const part=components.get(id);
            // A matching ID cannot disambiguate another source object at the
            // same origin that has not reached the live component list yet.
            return !!part && at.get(key(c.x,c.y))===1 &&
                part.x===c.x && -part.y===c.y && part.rotation===c.rotation &&
                typeof part.isMirror==="boolean" && part.isMirror===c.mirror;
        },
        hasWire:(id,segments,net)=>{
            if(!wires.has(id) || typeof net!=="string" || !net || !names.has(id) ||
                names.get(id).some(value=>value!==net)) return false;
            const expected=shape(segments);
            return !!expected && expected===shape(spans.get(id));
        }
    };
};

// Check both observations. A just-created part can be visible in the live list
// before the editor includes it in the page source.
const pagePositionAvailable = async (evidence,change) => {
    if(!evidence?.emptyAt(change.x,change.y)) return false;
    const rows=await eda.sch_PrimitiveComponent.getAll(undefined,false);
    return Array.isArray(rows) && rows.every(row=>row?.componentType==="sheet" ||
        Number.isFinite(row?.x) && Number.isFinite(row.y) &&
        (row.x!==change.x || row.y!==change.y));
};
