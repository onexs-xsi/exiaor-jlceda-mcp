// These definitions are inert until the caller has bound its lease and active tab.
const pcbCategory = c => c.kind === "remove" ? c.primitive : ({
    add_outline_rect:"outline_polyline", add_text:"silkscreen_text", add_npth_pad:"npth_pad",
    move_component:"component", add_track:"copper_line", add_via:"through_via", add_pour_rect:"copper_pour"
})[c.kind];

const pcbApi = category => {
    switch (category) {
    case "outline_polyline": return eda.pcb_PrimitivePolyline;
    case "silkscreen_text": return eda.pcb_PrimitiveString;
    case "npth_pad": return eda.pcb_PrimitivePad;
    case "component": return eda.pcb_PrimitiveComponent;
    case "copper_line": return eda.pcb_PrimitiveLine;
    case "through_via": return eda.pcb_PrimitiveVia;
    case "copper_pour": return eda.pcb_PrimitivePour;
    }
};
const pcbEqual = (a, b) => {
    if (a === b) return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b))
        return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b,k) && pcbEqual(a[k],b[k]));
};
const pcbCorners = rect => {
    const {min, max} = rect;
    return [min.x, min.y, "L", max.x, min.y, max.x, max.y, min.x, max.y, min.x, min.y];
};
// A closed line path may be returned starting at another corner or walking in reverse.
// Require four straight sides and an explicit closing endpoint.
const pcbRectMatches = (path, rect) => {
    if (Array.isArray(path) && path.length===1 && Array.isArray(path[0])) path=path[0];
    if (!Array.isArray(path) || path[2] !== "L") return false;
    const points = [];
    for (let i = 0; i < path.length;) {
        if (i > 0 && path[i] === "L") i++;
        const x = path[i++], y = path[i++];
        if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
        points.push(x, y);
    }
    if (points.length !== 10 || points[0] !== points[8] || points[1] !== points[9]) return false;
    const corners = [[rect.min.x,rect.min.y], [rect.max.x,rect.min.y],
        [rect.max.x,rect.max.y], [rect.min.x,rect.max.y]];
    const start = corners.findIndex(([x,y]) => x === points[0] && y === points[1]);
    if (start < 0) return false;
    return [1,-1].some(step => [1,2,3].every(i => {
        const [x,y] = corners[(start + 4 + i * step) % 4];
        return x === points[2*i] && y === points[2*i+1];
    }));
};
const pcbReadRect = async (item,category,path,rect) => {
    if (pcbRectMatches(path,rect)) return true;
    const single=Array.isArray(path) && path.length===1 && Array.isArray(path[0]) ? path[0] : path;
    if (!Array.isArray(single) || single.length!==7 || single[0]!=="R" || !single.slice(1).every(Number.isFinite) ||
        single[3]<=0 || single[4]<=0 || single[5]%90!==0 || single[6]!==0) return false;
    const polygon=category==="outline_polyline"?item.getState_Polygon():item.getState_ComplexPolygon();
    const center=await polygon.getCenter();
    const rotated=single[5]%180!==0;
    return center?.x===(rect.min.x+rect.max.x)/2 && center.y===(rect.min.y+rect.max.y)/2 &&
        single[rotated?4:3]===rect.max.x-rect.min.x && single[rotated?3:4]===rect.max.y-rect.min.y;
};
const pcbIsCopper = n => n === 1 || n === 2 || (n >= 15 && n <= 44);
const pcbSourceType = category => ({outline_polyline:"POLY", silkscreen_text:"STRING", npth_pad:"PAD",
    component:"COMPONENT", copper_line:"LINE", through_via:"VIA", copper_pour:"POUR"})[category];
// In a live snapshot the editor can insert a new primitive in the middle
// and renumber every later ticket. Ignore only tickets proved to equal their
// 1-based row position on both sides. Preserve the order and content of peers.
const pcbDefaultNetKind = (header, body, name) => {
    if (!["NET","RULE_SELECTOR"].includes(header.type) ||
        !Object.keys(header).every(k=>["type","id","ticket"].includes(k))) return null;
    let id=header.id;
    if (typeof id==="string") {
        try {id=JSON.parse(id);} catch {return null;}
    }
    const net=["NET",name];
    if (header.type==="NET" && pcbEqual(id,net) && pcbEqual(body(),{
        netType:null,specialColor:null,retLine:true,differentialName:null,
        isPositiveNet:false,equalLengthGroupName:null
    })) return "net";
    if (header.type==="RULE_SELECTOR" && pcbEqual(id,["RULE_SELECTOR",net])) {
        const d=body();
        // The editor can materialize this exact default selector on reopen.
        const rule=d?.ruleKeyValue;
        if ((pcbEqual(rule,{}) || pcbEqual(rule,{NET_LENGTH_TOLERANCE:["default",null]})) &&
            Number.isSafeInteger(d?.ruleOrder) && d.ruleOrder>=0 && pcbEqual(d,{
                ruleOrder:d.ruleOrder,ruleKeyValue:rule,copperValue:{},innerPlaneValue:{},parent:null
            })) return "selector";
    }
    return null;
};
const pcbPadMatchesSource = (c,d) => d?.layerId===12 && d.num===c.number &&
    d.centerX===c.at.x && d.centerY===c.at.y && d.padAngle===0 && d.plated===false &&
    (d.netName==="" || d.netName===null) && d.padType==="NORMAL" &&
    d.hole?.holeType==="ROUND" && d.hole.width===c.hole_diameter && d.hole.height===c.hole_diameter &&
    d.defaultPad?.padType==="ELLIPSE" && d.defaultPad.width===c.pad_diameter &&
    d.defaultPad.height===c.pad_diameter && Array.isArray(d.specialPad) && d.specialPad.length===0 &&
    !d.parentId && !d.parentComponentId;

const pcbStandaloneUnlocked = d => !!d && d.locked===false && (d.groupId===0 || d.groupId==="0") &&
    [d.partitionId,d.parentId,d.parentComponentId].every(v=>v==null || v==="");

// The getter can be current while the serialized document is incomplete or
// describes a different object. Never save on ID presence alone.
const pcbCreatedMatches = (c,d) => {
    if (!pcbStandaloneUnlocked(d)) return false;
    const net = value => d.netName===value || (value==="" && d.netName===null);
    switch (c.kind) {
    case "add_outline_rect":
        return d.layerId===11 && d.polyType==="NORMAL" && net("") &&
            d.width===c.line_width && pcbRectMatches(d.path,c.rect);
    case "add_text":
        return d.layerId===c.layer && d.x===c.at.x && d.y===c.at.y && d.text===c.text &&
            d.fontFamily==="default" && d.fontSize===c.font_size && d.strokeWidth===c.line_width &&
            Number.isFinite(d.angle) && (d.angle-c.rotation)%360===0 &&
            d.origin==="LEFT_BOTTOM" && d.mirror===c.mirror && d.reverse===false && d.expansion===0;
    case "add_npth_pad":
        return pcbPadMatchesSource(c,d) && d.padOffsetX===0 && d.padOffsetY===0 && d.relativeAngle===0;
    case "add_track":
        return d.layerId===c.layer && net(c.net) && d.width===c.line_width &&
            d.startX===c.start.x && d.startY===c.start.y && d.endX===c.end.x && d.endY===c.end.y;
    case "add_via":
        return net(c.net) && d.viaType==="NORMAL" && d.centerX===c.at.x && d.centerY===c.at.y &&
            d.holeDiameter===c.hole_diameter && d.viaDiameter===c.diameter &&
            Array.isArray(d.unusedInnerLayers) && d.unusedInnerLayers.length===0;
    case "add_pour_rect":
        return d.layerId===c.layer && net(c.net) && pcbRectMatches(d.path,c.rect) &&
            d.pourType?.pourType==="SOLID" && d.keepIsland===false;
    default:
        return false;
    }
};

// Only needed when the editor also removes the default empty NET and its
// selector. Unknown geometry or a missing copper net is inconclusive.
const pcbExcludesUnassigned = record => {
    const kind=record.header.type;
    const d=record.body();
    const named=value=>typeof value==="string" && value.trim().length>0;
    const referencesEmpty=value=>{
        if (!value || typeof value!=="object") return false;
        if (Array.isArray(value) && value.length===2 && value[0]==="NET" && !named(value[1])) return true;
        return Object.entries(value).some(([key,item])=>
            (["netName","net","padNet"].includes(key) && !named(item)) || referencesEmpty(item));
    };
    switch (kind) {
    case "POLY":
        return [3,4].includes(d?.layerId) || (d?.layerId===11 && d.polyType==="NORMAL") || named(d?.netName);
    case "STRING":
        return [3,4].includes(d?.layerId) || named(d?.netName);
    case "LINE": case "ARC": case "FILL":
        return [3,4,11].includes(d?.layerId) || named(d?.netName);
    case "PAD": case "VIA": case "POUR": case "POURED":
        return named(d?.netName);
    case "PAD_NET": return named(d?.padNet);
    case "FOOTPRINT_NET": return named(d?.net);
    case "NET": case "RULE_SELECTOR": {
        let key=record.header.id;
        if (typeof key==="string") {try {key=JSON.parse(key);} catch {return false;}}
        if (!Array.isArray(key) || key.length!==2 || key[0]!==kind) return false;
        if (kind==="NET") return named(key[1]);
        const owner=key[1];
        return Array.isArray(owner) && owner.length===2 && owner[0]==="NET" && named(owner[1]);
    }
    case "PRIMITIVE": {
        // Display/pick preferences share this record name with no geometric object.
        let key=record.header.id;
        if (typeof key==="string") {try {key=JSON.parse(key);} catch {return false;}}
        if (!Array.isArray(key) || key[0]!=="PRIMITIVE" || !named(key[1]) ||
            !d || typeof d!=="object" || Array.isArray(d)) return false;
        const fields=Object.keys(d);
        const color=typeof d.color==="string" && /^#[a-f\d]{6}$/i.test(d.color);
        if (key.length===3 && key[2]===0) {
            if (key[1]==="0-ALL") return fields.length===1 && typeof d.display==="boolean";
            return color && (fields.length===1 || (fields.length===2 && typeof d.display==="boolean")) &&
                ["0-DRC","0-PROHIBITEDREGION","0-BOARDSHAPE","0-PARTITION"].includes(key[1]);
        }
        if (key.length!==2) return false;
        if (color) return fields.length===1 &&
            ["CURSOR","BACKGROUND","GRID","BOLDGRID","COORDINATEAXIS","SELECTBOX"].includes(key[1]);
        return typeof d.display==="boolean" && typeof d.pick==="boolean" &&
            (fields.length===2 || (fields.length===3 && Number.isFinite(d.transparency) &&
                d.transparency>=0 && d.transparency<=1));
    }
    case "CANVAS": case "LAYER": case "LAYER_PHYS": case "ACTIVE_LAYER": case "META":
    case "RULE_TEMPLATE": case "RULE": case "SILK_OPTS": case "D3_ATTRIBUTE": case "PREFERENCE": case "PANELIZE":
        return !!d && typeof d==="object" && !referencesEmpty(d);
    default: return false;
    }
};

const pcbDelta = (c,id,before,after,evidence={}) => {
    if (typeof before!=="string" || typeof after!=="string") return false;
    const type=pcbSourceType(pcbCategory(c));
    const createsUnassigned=c.kind==="add_npth_pad" ||
        (["add_track","add_via"].includes(c.kind) && c.net==="");
    const removesPossibleDefault=c.kind==="remove" &&
        ["npth_pad","copper_line","through_via"].includes(c.primitive);
    const collect=src=>{
        let head=null,target=null,numbered=true,position=0;
        const attrs=new Map(),peers=[],defaults=new Map();
        const rows=pcbRows(src);
        if (!rows) return null;
        for (const raw of rows) {
            const line=raw.trimEnd();
            if (!line) continue;
            const record=pcbRecord(line);
            if (!record) return null;
            const {header,body}=record;
            if (header.type==="DOCHEAD") {
                if (head) return null;
                const data=body();
                if (data?.uuid!==pcb.uuid || data.docType!=="PCB") return null;
                for (const key of ["client","version","updateTime"]) delete data[key];
                head={header,data};
                continue;
            }
            if (!head) return null;
            if (header.ticket!==++position) numbered=false;
            if (header.type===type && header.id===id) {
                if (target) return null;
                target=body();
                if (!target || typeof target!=="object" || Array.isArray(target)) return null;
            } else if (c.kind==="move_component" && header.type==="ATTR" && body()?.parentId===id) {
                if (!header.id || attrs.has(header.id)) return null;
                attrs.set(header.id,body());
            } else {
                const kind=(createsUnassigned||removesPossibleDefault) ? pcbDefaultNetKind(header,body,"") : null;
                const stable={...header};
                delete stable.ticket;
                const value={line,canonical:JSON.stringify(stable)+record.raw};
                if (!kind) peers.push(value);
                else {
                    if (defaults.has(kind)) return null;
                    defaults.set(kind,value);
                }
            }
        }
        return head?{head,target,attrs,numbered,peers,defaults}:null;
    };
    try {
        const a=collect(before),b=collect(after);
        if (!a || !b || !pcbEqual(a.head,b.head) || a.peers.length!==b.peers.length) return false;
        const field=a.numbered&&b.numbered?"canonical":"line";
        if (a.peers.some((r,i)=>r[field]!==b.peers[i][field])) return false;
        // On the first unassigned pad the editor can add the default empty
        // net and its empty rule selector. Never accept a change to an old rule.
        const initialized=createsUnassigned && !a.defaults.size && b.defaults.size===2 && a.numbered && b.numbered;
        const removed=removesPossibleDefault && (a.target?.netName==="" || a.target?.netName===null) &&
            a.defaults.size===2 && !b.defaults.size && a.numbered && b.numbered &&
            b.peers.every(peer=>pcbExcludesUnassigned(pcbRecord(peer.line)));
        if (!initialized && !removed && (a.defaults.size!==b.defaults.size ||
            [...a.defaults].some(([k,v])=>b.defaults.get(k)?.[field]!==v[field]))) return false;
        evidence.initialized_unassigned_net=initialized;
        evidence.removed_unused_unassigned_net=removed;
        evidence.sequential_tickets=a.numbered&&b.numbered;
        if (c.kind==="remove") return pcbStandaloneUnlocked(a.target) && b.target===null;
        if (c.kind!=="move_component") return a.target===null && pcbCreatedMatches(c,b.target);
        if (!a.target || !b.target || a.attrs.size!==b.attrs.size) return false;
        const withoutPose=r=>Object.fromEntries(Object.entries(r).filter(([k])=>!["x","y","angle"].includes(k)));
        if (!pcbEqual(withoutPose(a.target),withoutPose(b.target))) return false;
        const old=a.target,newer=b.target;
        if (![old.x,old.y,old.angle,newer.x,newer.y,newer.angle].every(Number.isFinite) ||
            newer.x!==c.at.x || newer.y!==c.at.y || (newer.angle-c.rotation)%360!==0) return false;
        const turn=newer.angle-old.angle,rad=turn*Math.PI/180;
        if (newer.x===old.x && newer.y===old.y && turn%360===0) return false;
        const near=(p,q)=>Number.isFinite(p)&&Number.isFinite(q) &&
            Math.abs(p-q)<=Math.max(1,Math.abs(p),Math.abs(q),Math.abs(old.x),Math.abs(old.y))*128*Number.EPSILON;
        for (const [key,attr] of a.attrs) {
            const end=b.attrs.get(key);
            if (!end || !pcbEqual(withoutPose(attr),withoutPose(end))) return false;
            if (pcbEqual(attr,end)) continue;
            const rotated=Number.isFinite(attr.angle)&&Number.isFinite(end.angle)&&
                (end.angle-attr.angle-turn)%360===0;
            // Hidden attributes have no position. The editor rotates their
            // stored angle, but must not invent a location or change a field.
            if (attr.x===null && attr.y===null && end.x===null && end.y===null && rotated) continue;
            if (!Number.isFinite(attr.x) || !Number.isFinite(attr.y)) return false;
            const x=attr.x-old.x,y=attr.y-old.y;
            if (!near(end.x,newer.x+x*Math.cos(rad)-y*Math.sin(rad)) ||
                !near(end.y,newer.y+x*Math.sin(rad)+y*Math.cos(rad)) ||
                !(end.angle===attr.angle || rotated)) return false;
        }
        return true;
    } catch {return false;}
};
const pcbSnapshot = (category, p) => {
    if (!p) return null;
    const id = p.getState_PrimitiveId();
    const type = p.getState_PrimitiveType();
    const locked = p.getState_PrimitiveLock();
    const base = {id, type, locked};
    const at = () => ({x:p.getState_X(), y:p.getState_Y()});
    const layer = () => p.getState_Layer();
    // A native netless primitive can read back with a null net.
    // Missing fields must still fail verification.
    const netName = () => {
        const value=p.getState_Net();
        return value===null ? "" : value;
    };
    switch (category) {
    case "outline_polyline":
        if (type === "Polyline" && layer() === 11)
            return {...base, layer:11, net:netName(), path:p.getState_Polygon().getSource(), line_width:p.getState_LineWidth()};
        break;
    case "silkscreen_text":
        if (type === "String" && [3,4].includes(layer()))
            return {...base, layer:layer(), at:at(), text:p.getState_Text(), font:p.getState_FontFamily(),
                font_size:p.getState_FontSize(), line_width:p.getState_LineWidth(), rotation:p.getState_Rotation(),
                mirror:p.getState_Mirror(), align:p.getState_AlignMode(), reverse:p.getState_Reverse(), expansion:p.getState_Expansion()};
        break;
    case "npth_pad": {
        if (type !== "Pad" || layer() !== 12) break;
        const hole = p.getState_Hole();
        const net = netName();
        if (net==="" && p.getState_Metallization() === false && hole?.[0] === "ROUND")
            return {...base, layer:12, at:at(), number:p.getState_PadNumber(), hole, shape:p.getState_Pad(),
                net, plated:false, rotation:p.getState_Rotation(), offset_x:p.getState_HoleOffsetX(),
                offset_y:p.getState_HoleOffsetY(), hole_rotation:p.getState_HoleRotation(), pad_type:p.getState_PadType()};
        break;
    }
    case "component":
        if (type === "Component" && [1,2].includes(layer()))
            return {...base, layer:layer(), at:at(), rotation:p.getState_Rotation(), designator:p.getState_Designator() ?? null,
                footprint:p.getState_Footprint() ?? null};
        break;
    case "copper_line":
        if (type === "Line" && pcbIsCopper(layer()))
            return {...base, layer:layer(), net:netName(), line_width:p.getState_LineWidth(),
                start:{x:p.getState_StartX(),y:p.getState_StartY()}, end:{x:p.getState_EndX(),y:p.getState_EndY()}};
        break;
    case "through_via":
        if (type === "Via" && p.getState_ViaType() === 0)
            return {...base, at:at(), net:netName(), diameter:p.getState_Diameter(),
                hole_diameter:p.getState_HoleDiameter(), via_type:0};
        break;
    case "copper_pour":
        if (type === "Pour" && pcbIsCopper(layer()))
            return {...base, layer:layer(), net:netName(), path:p.getState_ComplexPolygon().getSource(),
                name:p.getState_PourName(), priority:p.getState_PourPriority(), fill:p.getState_PourFillMethod(),
                preserve_silos:p.getState_PreserveSilos(), line_width:p.getState_LineWidth()};
        break;
    }
    return null;
};

// Keep the two evidence sources independent: the native list may omit a direct
// record, and the serialized board cannot enumerate all footprint primitives.
const pcbVisitRecords = (source, visit) => {
    if (typeof source !== "string") return false;
    const rows=pcbRows(source);
    if (!rows) return false;
    let bound=false;
    for (const raw of rows) {
        if (!raw.trim()) continue;
        const record=pcbRecord(raw.trimEnd());
        if (!record) return false;
        if (record.header.type==="DOCHEAD") {
            const head=record.body();
            if (bound || head?.uuid!==pcb.uuid || head.docType!=="PCB") return false;
            bound=true;
        } else if (!bound || !visit(record)) return false;
    }
    return bound;
};

const pcbDirectRecord = (source,id,category) => {
    const type=pcbSourceType(category);
    let data=null;
    const complete=pcbVisitRecords(source,record=>{
        if (record.header.type!==type || record.header.id!==id) return true;
        if (data) return false;
        data=record.body();
        return pcbStandaloneUnlocked(data);
    });
    return complete?data:null;
};

const pcbPathAgrees = async (item,category,nativePath,sourcePath) => {
    const unwrap=p=>Array.isArray(p) && p.length===1 && Array.isArray(p[0])?p[0]:p;
    const path=unwrap(sourcePath),native=unwrap(nativePath);
    const usable=p=>Array.isArray(p) && p.length>=3 && p.every(t=>typeof t==="string" || Number.isFinite(t));
    const compound=p=>usable(p) || (Array.isArray(p) && p.length>0 && p.every(usable));
    if (!compound(path) || !compound(native)) return false;
    if (pcbEqual(path,native)) return true;
    // Establish a source rectangle from its explicit four sides. A compressed
    // getter rectangle also has to corroborate its center via the polygon API.
    if (!usable(path) || path[2]!=="L" || path.length>14) return false;
    const points=path.filter(Number.isFinite);
    if (points.length!==10) return false;
    const x=points.filter((_,i)=>i%2===0),y=points.filter((_,i)=>i%2===1);
    const rect={min:{x:Math.min(...x),y:Math.min(...y)},max:{x:Math.max(...x),y:Math.max(...y)}};
    return rect.min.x<rect.max.x && rect.min.y<rect.max.y && pcbRectMatches(path,rect) &&
        await pcbReadRect(item,category,native,rect);
};

const pcbRemovalAgrees = async (category,s,d,item) => {
    if (!pcbStandaloneUnlocked(d)) return false;
    const sameNet=typeof s.net==="string" && (d.netName===s.net || (s.net==="" && d.netName===null));
    const pair=(x,y,p)=>Number.isFinite(x) && Number.isFinite(y) && x===p?.x && y===p?.y;
    const sameAngle=(a,b)=>Number.isFinite(a) && Number.isFinite(b) && (a-b)%360===0;
    const positive=n=>Number.isFinite(n) && n>0;
    switch (category) {
    case "copper_line":
        return sameNet && d.layerId===s.layer && positive(d.width) && d.width===s.line_width &&
            ((pair(d.startX,d.startY,s.start) && pair(d.endX,d.endY,s.end)) ||
             (pair(d.startX,d.startY,s.end) && pair(d.endX,d.endY,s.start)));
    case "through_via":
        return sameNet && d.viaType==="NORMAL" && pair(d.centerX,d.centerY,s.at) &&
            positive(d.viaDiameter) && positive(d.holeDiameter) &&
            d.viaDiameter===s.diameter && d.holeDiameter===s.hole_diameter;
    case "npth_pad": {
        const h=d.hole,raw=s.hole,p=d.defaultPad,shape=s.shape;
        if (!sameNet || d.plated!==false || d.layerId!==12 || d.padType!=="NORMAL" || s.pad_type!==0 ||
            !pair(d.centerX,d.centerY,s.at) || !sameAngle(d.padAngle,s.rotation) ||
            ![d.padOffsetX,d.padOffsetY,s.offset_x,s.offset_y].every(v=>v===0) ||
            !sameAngle(d.relativeAngle,0) || !sameAngle(s.hole_rotation,0) ||
            !Array.isArray(d.specialPad) || d.specialPad.length!==0) return false;
        const number=n=>typeof n==="string"?n:Number.isSafeInteger(n) && n>=0?String(n):null;
        if (number(d.num)===null || number(d.num)!==number(s.number) ||
            h?.holeType!=="ROUND" || !positive(h.width) || h.width!==h.height ||
            !Array.isArray(raw) || raw[0]!=="ROUND" || raw[1]!==h.width ||
            !(raw.length===2 || (raw.length===3 && raw[2]===h.width))) return false;
        if (!p || !["ELLIPSE","RECT","OBLONG"].includes(p.padType) || !positive(p.width) || !positive(p.height) ||
            !Array.isArray(shape) || shape.length!==3 || shape[0]!==p.padType || shape[2]!==p.height) return false;
        return shape[1]===p.width || (p.padType==="ELLIPSE" && p.width===p.height && !!pcbMixedEllipseWidth(shape[1],p.width));
    }
    case "silkscreen_text": {
        const origins=["LEFT_TOP","LEFT_MIDDLE","LEFT_BOTTOM","CENTER_TOP","CENTER","CENTER_BOTTOM",
            "RIGHT_TOP","RIGHT_MIDDLE","RIGHT_BOTTOM"];
        return d.layerId===s.layer && pair(d.x,d.y,s.at) && typeof d.text==="string" && d.text===s.text &&
            sameAngle(d.angle,s.rotation) && typeof d.mirror==="boolean" && d.mirror===s.mirror &&
            typeof d.reverse==="boolean" && d.reverse===s.reverse && typeof d.fontFamily==="string" && d.fontFamily===s.font &&
            positive(d.fontSize) && d.fontSize===s.font_size && Number.isFinite(d.strokeWidth) && d.strokeWidth===s.line_width &&
            Number.isFinite(d.expansion) && d.expansion===s.expansion &&
            Number.isInteger(s.align) && s.align>=1 && s.align<=9 && d.origin===origins[s.align-1];
    }
    case "outline_polyline":
        return sameNet && d.layerId===11 && Number.isFinite(d.width) && d.width===s.line_width &&
            await pcbPathAgrees(item,category,s.path,d.path);
    case "copper_pour": {
        const fills={SOLID:"solid",GRID:"90grid",GRID45:"45grid"};
        const fill=d.pourType?.pourType;
        return sameNet && d.layerId===s.layer && typeof fill==="string" && Object.hasOwn(fills,fill) &&
            fills[fill]===s.fill &&
            typeof d.keepIsland==="boolean" && d.keepIsland===s.preserve_silos &&
            await pcbPathAgrees(item,category,s.path,d.path);
    }
    default: return false;
    }
};

// The segment test is identical for native getters and serialized LINE records.
const pcbSegmentSplitRisk = (a,b,p,s) => {
    const coords=[...a,...b,...p,...s];
    if (!coords.every(Number.isFinite)) return true;
    const eps=64*Number.EPSILON*Math.max(1,...coords.map(Math.abs));
    const same=(u,v)=>Math.hypot(u[0]-v[0],u[1]-v[1])<=eps;
    const axis=(u,v)=>{
        const length=Math.hypot(v[0]-u[0],v[1]-u[1]);
        const x=(v[0]-u[0])/length,y=(v[1]-u[1])/length;
        return {length,at:t=>(t[0]-u[0])*x+(t[1]-u[1])*y,
            side:t=>(t[1]-u[1])*x-(t[0]-u[0])*y};
    };
    const firstAxis=axis(a,b),other=axis(p,s);
    if (![firstAxis.length,other.length].every(n=>Number.isFinite(n)&&n>eps)) return true;
    const interior=(t,k)=>Math.abs(k.side(t))<=eps && k.at(t)>eps && k.at(t)<k.length-eps;
    const crosses=(x,y)=>(x>eps&&y < -eps)||(y>eps&&x < -eps);
    return (same(a,p)&&same(b,s)) || (same(a,s)&&same(b,p)) ||
        interior(a,other) || interior(b,other) || interior(p,firstAxis) || interior(s,firstAxis) ||
        (crosses(firstAxis.side(p),firstAxis.side(s)) && crosses(other.side(a),other.side(b)));
};
const pcbTrackSplitRisk = async (c,source) => {
    const a=[c.start.x,c.start.y],b=[c.end.x,c.end.y];
    try {
        const native=source??await eda.sys_FileManager.getDocumentSource();
        if (!await sameTab() || !pcbVisitRecords(native,record=>{
            if (record.header.type!=="LINE") return true;
            const d=record.body();
            return Number.isSafeInteger(d?.layerId) && (d.layerId!==c.layer ||
                !pcbSegmentSplitRisk(a,b,[d.startX,d.startY],[d.endX,d.endY]));
        })) return true;
        const lines=await eda.pcb_PrimitiveLine.getAll(undefined,c.layer);
        if (!Array.isArray(lines) || !await sameTab()) return true;
        return lines.some(line=>{
            const layer=line.getState_Layer();
            return !Number.isSafeInteger(layer) || (layer===c.layer && pcbSegmentSplitRisk(a,b,
                [line.getState_StartX(),line.getState_StartY()],[line.getState_EndX(),line.getState_EndY()]));
        });
    } catch {return true;}
};

const pcbPadHasNoOwner = async id => {
    const components = await eda.pcb_PrimitiveComponent.getAll();
    if (!Array.isArray(components) || !(await sameTab())) return false;
    const verified = await Promise.all(components.map(async component => {
        const owner = component.getState_PrimitiveId();
        const pins = await component.getAllPins();
        return typeof owner === "string" && owner.length > 0 && Array.isArray(pins) && pins.every(pin => {
            const pinId = pin.getState_PrimitiveId();
            return typeof pinId === "string" && pinId.length > 0 && pinId !== id &&
                pin.getState_ParentComponentPrimitiveId() === owner;
        });
    }));
    return verified.every(Boolean) && await sameTab();
};

const pcbThroughLayers = rows => {
    const seen=new Set();
    for (const layer of rows) {
        if (!layer || !Number.isInteger(layer.id)) return false;
        const {id,layerStatus,type,locked}=layer;
        if (!pcbIsCopper(id)) {
            if ((type==="SIGNAL" || type==="PLANE") && layerStatus!==0) return false;
            if (id!==12) continue;
        }
        if (seen.has(id) || ![0,1,2].includes(layerStatus)) return false;
        seen.add(id);
        if (layerStatus===0) {
            if (id===1 || id===2 || id===12) return false;
            continue;
        }
        if (locked!==false) return false;
        if (id!==12 && type!=="SIGNAL" && !(id>=15 && type==="PLANE")) return false;
    }
    return seen.has(1) && seen.has(2);
};

const inspectChange = async (c, source) => {
    if (!(await sameTab())) return {issue:"pcb_changed"};
    const category = pcbCategory(c);
    const api = pcbApi(category);
    if (!api) return {issue:"unsupported_change"};
    let before = null;
    if (c.id != null) {
        const item = await api.get(c.id);
        if (!item || Array.isArray(item) || item.getState_PrimitiveId() !== c.id) return {issue:"pcb_primitive_missing"};
        before = pcbSnapshot(category, item);
        if (!before) return {issue:"pcb_primitive_type"};
        if (before.locked !== false) return {issue:"pcb_primitive_locked"};
        if (c.kind==="move_component" && pcbEqual(c.at,before.at) &&
            Number.isFinite(before.rotation) && (before.rotation-c.rotation)%360===0)
            return {issue:"no_change"};
        if (c.kind === "remove") {
            if (!(await sameTab())) return {issue:"pcb_changed"};
            try {
                const native = source ?? await eda.sys_FileManager.getDocumentSource();
                const direct = pcbDirectRecord(native,c.id,category);
                if (!await pcbRemovalAgrees(category,before,direct,item))
                    return {issue:"pcb_ownership_unverified"};
                if (category==="npth_pad"){
                    if (!await pcbPadHasNoOwner(c.id)) return {issue:"pcb_ownership_unverified"};
                    const {padType:type,width,height}=direct.defaultPad;
                    before.default_pad_mil={type,width,height};
                    before.shape_units="raw_native_unverified";
                }
            } catch {
                return {issue:"pcb_ownership_unverified"};
            }
            before.scope = "direct_pcb";
            before.may_remove_unused_unassigned_net=before.net==="" && ["npth_pad","copper_line","through_via"].includes(category);
        }
    }
    const layer = before?.layer ?? c.layer ?? ({add_outline_rect:11, add_npth_pad:12})[c.kind];
    if (layer != null || category==="through_via") {
        if (!(await sameTab())) return {issue:"pcb_changed"};
        const rows = await eda.pcb_Layer.getAllLayers();
        if (!Array.isArray(rows)) return {issue:"pcb_layer_unavailable"};
        if (category==="through_via") {
            if (!pcbThroughLayers(rows))
                return {issue:"pcb_layer_unavailable"};
        } else {
            const unique = rows.filter(l => l?.id === layer);
            const target = unique.length===1 ? unique[0] : null;
            if (!target || ![1,2].includes(target.layerStatus) || target.locked !== false ||
                (["copper_line","copper_pour"].includes(category) && target.type!=="SIGNAL"))
                return {issue:"pcb_layer_unavailable"};
        }
    }
    if (c.net != null && c.net!=="") {
        if (!(await sameTab())) return {issue:"pcb_changed"};
        if (!(await eda.pcb_Net.getAllNetsName()).includes(c.net)) return {issue:"pcb_net_missing"};
    }
    if (c.kind==="add_track" && await pcbTrackSplitRisk(c,source)) return {issue:"pcb_track_split_risk"};
    return (await sameTab()) ? {before} : {issue:"pcb_changed"};
};

const applyChange = async (c, before, expires) => {
    const category = pcbCategory(c);
    const api = pcbApi(category);
    if (!api || !(await sameTab()) || (expires != null && Date.now() >= expires * 1000)) return null;
    let changed;
    switch (c.kind) {
    case "move_component":
        if (!before || before.id !== c.id || before.type !== "Component" || before.locked !== false) return null;
        changed = await api.modify(c.id, {x:c.at.x, y:c.at.y, rotation:c.rotation});
        break;
    case "remove":
        if (category === "component" || before?.scope !== "direct_pcb" || before.id !== c.id || before.locked !== false) return null;
        return (await api.delete(c.id)) === true ? {id:c.id} : null;
    case "add_track":
        changed = await api.create(c.net, c.layer, c.start.x, c.start.y, c.end.x, c.end.y, c.line_width, false);
        break;
    case "add_via":
        changed = await api.create(c.net, c.at.x, c.at.y, c.hole_diameter, c.diameter, 0, null, null, false);
        break;
    case "add_text":
        changed = await api.create(c.layer, c.at.x, c.at.y, c.text, "default", c.font_size, c.line_width,
            3, c.rotation, false, 0, c.mirror, false);
        break;
    case "add_npth_pad":
        changed = await api.create(12, c.number, c.at.x, c.at.y, 0, ["ELLIPSE",c.pad_diameter,c.pad_diameter],
            "", ["ROUND",c.hole_diameter], 0, 0, 0, false, 0);
        break;
    case "add_outline_rect":
    case "add_pour_rect": {
        const polygon = eda.pcb_MathPolygon.createPolygon(pcbCorners(c.rect));
        if (!polygon) return null;
        changed = c.kind === "add_outline_rect" ? await api.create("", 11, polygon, c.line_width, false) :
            await api.create(c.net, c.layer, polygon, "solid", false);
        break;
    }
    default:
        return null;
    }
    const id = changed?.getState_PrimitiveId();
    return typeof id === "string" && id && (c.id == null || c.id === id) ? {id} : null;
};

const verifyChange = async (c, id, before) => {
    const category = pcbCategory(c);
    const api = pcbApi(category);
    if (!api || !id || (c.id != null && id !== c.id) || !(await sameTab())) return false;
    const item = await api.get(id);
    if (!(await sameTab())) return false;
    if (c.kind === "remove") {
        // A miss on a single native ID can return an empty list.
        if (!before || before.id !== id || (item!=null && !(Array.isArray(item) && item.length===0))) return false;
        const remaining = await api.getAllPrimitiveId();
        return Array.isArray(remaining) && remaining.every(v=>typeof v==="string" && v.length>0 && v!==id) && await sameTab();
    }
    const state = pcbSnapshot(category, item);
    if (!state || state.id !== id || state.locked !== false) return false;
    let expected;
    switch (c.kind) {
    case "add_outline_rect":
        if (!(await pcbReadRect(item,category,state.path,c.rect))) return false;
        expected = {layer:11, net:"", line_width:c.line_width};
        break;
    case "add_text":
        expected = {at:c.at, text:c.text, layer:c.layer, rotation:c.rotation, font:"default",
            font_size:c.font_size, line_width:c.line_width, mirror:c.mirror, align:3, reverse:false, expansion:0};
        break;
    case "add_npth_pad": {
        // The editor can expose the ellipse width in mm and its height
        // in mil. pcbDelta independently requires both exact mil dimensions.
        const width=state.shape?.[1];
        if (width!==c.pad_diameter && !pcbMixedEllipseWidth(width,c.pad_diameter)) return false;
        expected = {at:c.at, number:c.number, shape:["ELLIPSE",width,c.pad_diameter], hole:["ROUND",c.hole_diameter],
            plated:false, net:"", layer:12, pad_type:0, rotation:0, offset_x:0, offset_y:0, hole_rotation:0};
        break;
    }
    case "move_component":
        if (!before || before.id !== id) return false;
        expected = {...before, at:c.at, rotation:c.rotation};
        break;
    case "add_track":
        expected = {net:c.net, layer:c.layer, start:c.start, end:c.end, line_width:c.line_width};
        break;
    case "add_via":
        expected = {net:c.net, at:c.at, diameter:c.diameter, hole_diameter:c.hole_diameter, via_type:0};
        break;
    case "add_pour_rect":
        if (!(await pcbReadRect(item,category,state.path,c.rect))) return false;
        expected = {layer:c.layer, net:c.net, fill:"solid", preserve_silos:false};
        break;
    default:
        return false;
    }
    return Object.entries(expected).every(([key, value]) => pcbEqual(state[key], value));
};
