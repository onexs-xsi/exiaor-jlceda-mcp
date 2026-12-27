// These definitions are inert until the caller has bound its lease and active tab.
const pcbCategory = c => c.kind === "remove" ? c.primitive : ({
    add_graphic_line:"graphic_polyline", add_graphic_arc:"graphic_polyline",
    add_outline_rect:"outline_polyline", add_outline_polygon:"outline_polyline", resize_outline_rect:"outline_polyline", add_text:"silkscreen_text",
    modify_text:"silkscreen_text", add_npth_pad:"npth_pad", modify_npth_pad:"npth_pad",
    move_component:"component", move_designator:"designator", add_track:"copper_line", modify_track:"copper_line",
    add_via:"through_via", modify_via:"through_via", add_pour_rect:"copper_pour", add_pour_polygon:"copper_pour",
    rebuild_pour:"copper_pour"
})[c.kind];

const pcbApi = category => {
    switch (category) {
    case "graphic_line": return eda.pcb_PrimitiveLine;
    case "graphic_arc": return eda.pcb_PrimitiveArc;
    case "graphic_polyline":
    case "outline_polyline": return eda.pcb_PrimitivePolyline;
    case "silkscreen_text": return eda.pcb_PrimitiveString;
    case "npth_pad": return eda.pcb_PrimitivePad;
    case "component": return eda.pcb_PrimitiveComponent;
    case "designator": return eda.pcb_PrimitiveAttribute;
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
// A native straight closed path may start at any corner or run in reverse.
const pcbClosedVertices = path => {
    if (Array.isArray(path) && path.length===1 && Array.isArray(path[0])) path=path[0];
    if (!Array.isArray(path) || path[2] !== "L" || path.length>3*129) return null;
    const points = [];
    for (let i = 0; i < path.length;) {
        if (i > 0 && path[i] === "L") i++;
        const x = path[i++], y = path[i++];
        if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
        points.push({x,y});
    }
    if(points.length<4 || points.length>129 || !pcbEqual(points[0],points[points.length-1]))return null;
    points.pop();
    return points;
};
const pcbPolygonMatches = (path, vertices) => {
    const points=pcbClosedVertices(path),n=vertices.length;
    if(!points || points.length!==n)return false;
    const start = vertices.findIndex(({x,y}) => x === points[0].x && y === points[0].y);
    if (start < 0) return false;
    return [1,-1].some(step => vertices.every((_,i) => {
        const {x,y} = vertices[(start+n+i*step)%n];
        return x === points[i].x && y === points[i].y;
    }));
};
const pcbRectVertices = rect => [rect.min,{x:rect.max.x,y:rect.min.y},rect.max,{x:rect.min.x,y:rect.max.y}];
const pcbRectMatches = (path,rect) => pcbPolygonMatches(path,pcbRectVertices(rect));
const pcbExplicitRect = path => {
    if (Array.isArray(path) && path.length===1 && Array.isArray(path[0])) path=path[0];
    if (!Array.isArray(path) || path.length>14 || path[2]!=="L") return null;
    const coords=path.filter(Number.isFinite);
    if (coords.length!==10) return null;
    const x=coords.filter((_,i)=>i%2===0),y=coords.filter((_,i)=>i%2===1);
    const rect={min:{x:Math.min(...x),y:Math.min(...y)},max:{x:Math.max(...x),y:Math.max(...y)}};
    return rect.min.x<rect.max.x && rect.min.y<rect.max.y && pcbRectMatches(path,rect)?rect:null;
};
const pcbClosedPath = points => [points[0].x,points[0].y,"L",...points.slice(1).flatMap(p=>[p.x,p.y]),
    points[0].x,points[0].y];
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
const pcbReadPolygon = async (item,category,path,points) => {
    if (pcbPolygonMatches(path,points)) return true;
    if (points.length!==4) return false;
    const x=points.map(p=>p.x),y=points.map(p=>p.y);
    const rect={min:{x:Math.min(...x),y:Math.min(...y)},max:{x:Math.max(...x),y:Math.max(...y)}};
    return pcbPolygonMatches(pcbCorners(rect),points) && await pcbReadRect(item,category,path,rect);
};
const pcbIsCopper = n => n === 1 || n === 2 || (n >= 15 && n <= 44);
const pcbSourceType = category => ({graphic_line:"LINE",graphic_arc:"ARC",graphic_polyline:"POLY",outline_polyline:"POLY", silkscreen_text:"STRING", npth_pad:"PAD",
    component:"COMPONENT", designator:"ATTR", copper_line:"LINE", through_via:"VIA", copper_pour:"POUR"})[category];
const pcbModifyCopper = c => c.kind==="modify_track" || c.kind==="modify_via";
const pcbTextProperties = c => {
    const native={},source={},state={};
    for (const [key,j,s] of [["text","text","text"],["font_size","fontSize","fontSize"],["line_width","lineWidth","strokeWidth"],
        ["rotation","rotation","angle"],["mirror","mirror","mirror"]]) if (c[key]!=null) {
        native[j]=c[key];source[s]=c[key];state[key]=c[key];
    }
    if (c.at!=null) {Object.assign(native,c.at);Object.assign(source,c.at);state.at=c.at;}
    return {native,source,state};
};
const pcbTextMatches = (s,fields) => Object.entries(fields).every(([k,v])=>k==="rotation"
    ? Number.isFinite(s.rotation) && (s.rotation-v)%360===0 : pcbEqual(s[k],v));
const pcbSameSegment = (s,c) => (pcbEqual(s.start,c.start) && pcbEqual(s.end,c.end)) ||
    (pcbEqual(s.start,c.end) && pcbEqual(s.end,c.start));
const pcbRoundHoleMatches = (hole,diameter) => Number.isFinite(diameter) && diameter>0 &&
    Array.isArray(hole) && hole[0]==="ROUND" && hole[1]===diameter &&
    (hole.length===2 || (hole.length===3 && hole[2]===diameter));
const pcbRequestedGeometry = (c,s) => c.kind==="modify_track" || c.kind==="add_track"
    ? s.layer===c.layer && s.net===c.net && s.line_width===c.line_width && pcbSameSegment(s,c)
    : s.net===c.net && pcbEqual(s.at,c.at) && s.hole_diameter===c.hole_diameter && s.diameter===c.diameter;
const pcbGraphicGeometry=(c,s)=>{
    const arc=c.kind==="add_graphic_arc";
    return (pcbEqual(c.start,s.start) && pcbEqual(c.end,s.end) && (!arc || c.sweep_degrees===s.sweep_degrees)) ||
        (pcbEqual(c.start,s.end) && pcbEqual(c.end,s.start) && (!arc || c.sweep_degrees===-s.sweep_degrees));
};
// Non-copper segments use the editor's path primitive. A polygon conversion
// that closes, changes or expands the segment cannot prove this request.
const pcbGraphicSegment = path => {
    if (!Array.isArray(path)) return null;
    const arc=path[2]==="ARC", i=arc?4:3;
    if (path.length!==i+2 || (!arc && path[2]!=="L") ||
        ![path[0],path[1],path[i],path[i+1]].every(Number.isFinite) ||
        path[0]===path[i] && path[1]===path[i+1] ||
        arc && (!Number.isFinite(path[3]) || !path[3] || Math.abs(path[3])>=360)) return null;
    return {start:{x:path[0],y:path[1]},end:{x:path[i],y:path[i+1]},...(arc?{sweep_degrees:path[3]}:{})};
};
const pcbGraphicMatchesPath = (c,path) => {
    const segment=pcbGraphicSegment(path);
    return segment!==null && (c.kind==="add_graphic_arc")===Object.hasOwn(segment,"sweep_degrees") &&
        pcbGraphicGeometry(c,segment);
};
const pcbGraphicPolygon = c => {
    if (![3,4,11].includes(c.layer)) return null;
    try {
        const p=eda.pcb_MathPolygon.createPolygon([c.start.x,c.start.y,
            ...(c.kind==="add_graphic_arc"?["ARC",c.sweep_degrees]:["L"]),c.end.x,c.end.y]);
        return pcbGraphicMatchesPath(c,p?.getSource()) ? p : null;
    } catch {return null;}
};
const pcbGraphicPathIssue = async (c,source) => {
    if (!pcbGraphicPolygon(c)) return "pcb_graphic_path";
    try {
        const src=source??await eda.sys_FileManager.getDocumentSource();
        let duplicate=false;
        if (!pcbVisitRecords(src,r=>{
            if (r.header.type!=="POLY") return true;
            const d=r.body();
            if (d.layerId===c.layer && pcbGraphicMatchesPath(c,d.path)) duplicate=true;
            return true;
        },true) || !await sameTab()) return "pcb_ownership_unverified";
        const polys=await eda.pcb_PrimitivePolyline.getAll();
        if (!Array.isArray(polys) || polys.length>20000 || !await sameTab()) return "pcb_ownership_unverified";
        if (duplicate || polys.some(p=>p.getState_Layer()===c.layer && pcbGraphicMatchesPath(c,p.getState_Polygon().getSource())))
            return "pcb_graphic_exists";
    }catch{return "pcb_ownership_unverified";}
    return null;
};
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
// The explicit new-net intent is limited to a standalone via. The native
// catalog and the bound source must independently show the name is unused.
const pcbCreatesNamedNet = c => c.kind==="add_via" && c.create_named_net===true;
const pcbNamedNetKey = (header,name) => {
    if (header.type!=="NET" && header.type!=="RULE_SELECTOR") return null;
    const key=typeof header.id==="string"?JSON.parse(header.id):header.id;
    if (!Array.isArray(key) || key.length!==2 || key[0]!==header.type ||
        (key[0]==="NET" && typeof key[1]!=="string")) throw Error("Invalid net record key");
    if (key[0]==="NET") return key[1]===name?"net":null;
    return pcbEqual(key[1],["NET",name])?"selector":null;
};
const pcbNamedNetCount = async name => {
    if (!await sameTab()) return null;
    const names=await eda.pcb_Net.getAllNetsName();
    if (!Array.isArray(names) || names.length>30000 || !names.every(n=>typeof n==="string") || !await sameTab()) return null;
    return names.reduce((count,n)=>count+Number(n===name),0);
};
const pcbNewNetIssue = async (name,src) => {
    try {
        const count=await pcbNamedNetCount(name);
        if (count===null) return "pcb_net_unverified";
        if (src==null) src=await eda.sys_FileManager.getDocumentSource();
        let nets=0,referenced=false,position=0;
        const valid=pcbVisitRecords(src,r=>{
            if (r.header.ticket!==++position) return false;
            const key=pcbNamedNetKey(r.header,name);
            if (key==="net") nets++;
            if (key==="selector") referenced=true;
            const b=r.body();
            if (b.netName===name || b.padNet===name || b.net===name) referenced=true;
            return true;
        },true);
        if (!valid || !await sameTab() || count!==nets || count>1) return "pcb_net_unverified";
        if (nets===1) return "pcb_net_exists";
        return referenced?"pcb_net_unverified":null;
    } catch {return "pcb_net_unverified";}
};
// Only grant the possible two-record cleanup on a source whose record families
// we can inspect. Other boards remain eligible for the ordinary via-only delta.
const pcbNetPeerTypes=new Set(["NET","RULE_SELECTOR","CANVAS","LAYER","LAYER_PHYS","ACTIVE_LAYER","META","PRIMITIVE",
    "RULE_TEMPLATE","RULE","SILK_OPTS","D3_ATTRIBUTE","PREFERENCE","PANELIZE","COMPONENT","ATTR","PAD_NET",
    "FOOTPRINT_NET","VIA","LINE","ARC","CARC","PAD","POLY","FILL","POUR","POURED","REGION","STRING"]);
const pcbOnlyViaNetSource=(src,id,net)=>{
    let nets=0,selectors=0,vias=0,index=0;
    // A same-name string in otherwise opaque metadata also declines this
    // optional exception. Never assume the editor can discard that reference.
    const mentions=v=>v===net || (v!==null && typeof v==="object" && (Array.isArray(v)
        ? v.some(mentions) : Object.entries(v).some(([key,value])=>key===net || mentions(value))));
    return pcbVisitRecords(src,r=>{
        const h=r.header;
        if(h.ticket!==++index || !pcbNetPeerTypes.has(h.type))return false;
        const b=r.body(),key=pcbNamedNetKey(h,net);
        if(key){
            if(typeof h.id!=="string" || pcbDefaultNetKind(h,()=>b,net)!==key)return false;
            if(key==="net")return ++nets===1;
            return ++selectors===1 && pcbEqual(b.ruleKeyValue,{});
        }
        if(h.type==="VIA" && h.id===id)
            return ++vias===1 && pcbStandaloneUnlocked(b) && b.netName===net && b.viaType==="NORMAL";
        let identity=h.id;
        if(typeof identity==="string" && identity.trimStart().startsWith("["))identity=JSON.parse(identity);
        return !mentions(identity) && !mentions(b);
    },true) && nets===1 && selectors===1 && vias===1;
};
const pcbOnlyViaNet=async(src,id,net)=>{
    try{
        if(!pcbFillId(net) || !pcbOnlyViaNetSource(src,id,net) || await pcbNamedNetCount(net)!==1)return false;
        const items=await eda.pcb_Net.getAllPrimitivesByNet(net);
        if(!Array.isArray(items) || items.length!==1 || !await sameTab())return false;
        const item=items[0];
        return item.getState_PrimitiveId()===id && item.getState_PrimitiveType()==="Via" && item.getState_Net()===net;
    }catch{return false;}
};
const pcbNetAfterViaRemoval=async(name,removed)=>{
    if(await pcbNamedNetCount(name)!==(removed?0:1))return false;
    const remaining=await eda.pcb_Net.getAllPrimitivesByNet(name);
    return Array.isArray(remaining) && remaining.length===0 && await sameTab();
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
const pcbCenteredRoundNpth = d => pcbStandaloneUnlocked(d) && d.layerId===12 && d.plated===false &&
    d.padType==="NORMAL" && (d.netName===""||d.netName===null) && pcbPadNumber(d.num)!==null &&
    [d.centerX,d.centerY,d.padAngle,d.relativeAngle].every(Number.isFinite) && d.relativeAngle%360===0 &&
    d.padOffsetX===0 && d.padOffsetY===0 && Array.isArray(d.specialPad) && !d.specialPad.length &&
    d.defaultPad?.padType==="ELLIPSE" && Number.isFinite(d.defaultPad.width) && d.defaultPad.width>0 &&
    d.defaultPad.width===d.defaultPad.height && d.hole?.holeType==="ROUND" &&
    Number.isFinite(d.hole.width) && d.hole.width>0 && d.hole.width===d.hole.height && d.hole.width<=d.defaultPad.width;
const pcbNpthChanges=(c,before)=>{
    const props={};
    if(c.at && !pcbEqual(c.at,before.at)){props.x=c.at.x;props.y=c.at.y;}
    if(c.hole_diameter!=null && c.hole_diameter!==before.hole[1])props.hole=["ROUND",c.hole_diameter];
    return props;
};
const pcbNoSpecialPads=item=>{
    if(typeof item?.getState_SpecialPad!=="function")return false;
    const value=item.getState_SpecialPad();
    return value===undefined || Array.isArray(value)&&value.length===0;
};

// The getter can be current while the serialized document is incomplete or
// describes a different object. Never save on ID presence alone.
const pcbCreatedMatches = (c,d) => {
    if (!pcbStandaloneUnlocked(d)) return false;
    const net = value => d.netName===value || (value==="" && d.netName===null);
    switch (c.kind) {
    case "add_graphic_line":
    case "add_graphic_arc":
        return d.layerId===c.layer && [3,4,11].includes(d.layerId) && net("") && d.width===c.line_width &&
            d.polyType==="NORMAL" && pcbGraphicMatchesPath(c,d.path);
    case "add_outline_rect":
    case "add_outline_polygon":
        return d.layerId===11 && d.polyType==="NORMAL" && net("") &&
            d.width===c.line_width && (c.kind==="add_outline_rect"?pcbRectMatches(d.path,c.rect):pcbPolygonMatches(d.path,c.points));
    case "add_text":
        return d.layerId===c.layer && d.x===c.at.x && d.y===c.at.y && d.text===c.text &&
            d.fontFamily==="default" && d.fontSize===c.font_size && d.strokeWidth===c.line_width &&
            Number.isFinite(d.angle) && (d.angle-c.rotation)%360===0 &&
            d.origin==="LEFT_BOTTOM" && d.mirror===c.mirror && d.reverse===false && d.expansion===0;
    case "add_npth_pad":
        return pcbPadMatchesSource(c,d) && d.padOffsetX===0 && d.padOffsetY===0 && d.relativeAngle===0;
    case "add_track":
        return d.layerId===c.layer && net(c.net) && d.width===c.line_width &&
            pcbSameSegment({start:{x:d.startX,y:d.startY},end:{x:d.endX,y:d.endY}},c);
    case "add_via":
        return net(c.net) && d.viaType==="NORMAL" && d.centerX===c.at.x && d.centerY===c.at.y &&
            d.holeDiameter===c.hole_diameter && d.viaDiameter===c.diameter &&
            Array.isArray(d.unusedInnerLayers) && d.unusedInnerLayers.length===0;
    case "add_pour_polygon":
    case "add_pour_rect":
        return d.layerId===c.layer && net(c.net) &&
            (c.kind==="add_pour_polygon"?pcbPolygonMatches(d.path,c.points):pcbRectMatches(d.path,c.rect)) &&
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

const pcbDelta = (c,id,before,after,evidence={},rebuild) => {
    if (typeof before!=="string" || typeof after!=="string") return false;
    const type=pcbSourceType(pcbCategory(c));
    const createsUnassigned=c.kind==="add_npth_pad" ||
        (["add_track","add_via"].includes(c.kind) && c.net==="");
    const createsNamed=pcbCreatesNamedNet(c);
    const removesPossibleDefault=c.kind==="remove" &&
        ["npth_pad","copper_line","through_via"].includes(c.primitive);
    const removesPour=c.kind==="remove" && c.primitive==="copper_pour";
    const collect=src=>{
        let head=null,target=null,targetHeader=null,targetPosition=null,numbered=true,position=0;
        const attrs=new Map(),peers=[],defaults=new Map(),fillIds=new Set();
        let fill=null,targetPeerPosition=null;
        const rows=pcbRows(src);
        if (!rows) return null;
        for (const raw of rows) {
            const line=raw.trimEnd();
            if (!line) continue;
            const record=pcbRecord(line);
            if (!record) return null;
            if (createsNamed) {
                const [h,b]=sourceFields(line.slice(0,-1));
                record.header=sourceHeaderObject(h);
                record.body=()=>sourceHeaderObject(b);
            }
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
            if ((c.kind==="rebuild_pour" || removesPour) && header.type==="POURED") {
                if (typeof header.id!=="string" || fillIds.size>=30000 || fillIds.has(header.id)) return null;
                fillIds.add(header.id);
                const owned=removesPour?pcbRemovalFillRecord(record,c):pcbFillRecord(record,c);
                if (owned===undefined || owned && fill) return null;
                if (owned) {fill=owned;continue;}
            }
            if (header.type===type && header.id===id) {
                if (target || (createsNamed && !Object.keys(header).every(k=>["type","id","ticket"].includes(k)))) return null;
                target=body();
                targetHeader=header;
                targetPosition=position;
                targetPeerPosition=peers.length;
                if (!target || typeof target!=="object" || Array.isArray(target)) return null;
            } else if (c.kind==="move_component" && header.type==="ATTR" && body()?.parentId===id) {
                if (!header.id || attrs.has(header.id)) return null;
                attrs.set(header.id,body());
            } else {
                let kind=(createsUnassigned||removesPossibleDefault) ? pcbDefaultNetKind(header,body,"") : null;
                if (createsNamed) {
                    kind=pcbNamedNetKey(header,c.net);
                    if (kind && (typeof header.id!=="string" || pcbDefaultNetKind(header,body,c.net)!==kind ||
                        (kind==="selector" && !pcbEqual(body().ruleKeyValue,{})))) return null;
                }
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
        return head?{head,target,targetHeader,targetPosition,targetPeerPosition,attrs,numbered,peers,defaults,fill,fillIds}:null;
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
        if (createsNamed && (a.defaults.size!==0 || b.defaults.size!==2 || !a.numbered || !b.numbered)) return false;
        if (!createsNamed && !initialized && !removed && (a.defaults.size!==b.defaults.size ||
            [...a.defaults].some(([k,v])=>b.defaults.get(k)?.[field]!==v[field]))) return false;
        evidence.initialized_unassigned_net=initialized;
        evidence.removed_unused_unassigned_net=removed;
        evidence.sequential_tickets=a.numbered&&b.numbered;
        if (c.kind==="rebuild_pour") {
            if (!rebuild?.after || !pcbDerivedAgrees(rebuild.before,a.fill) || !pcbDerivedAgrees(rebuild.after,b.fill) ||
                !pcbStandaloneUnlocked(a.target) || !pcbEqual(a.target,b.target) ||
                a.target.layerId!==c.layer || a.target.netName!==c.net) return false;
            const stable=h=>Object.fromEntries(Object.entries(h).filter(([k])=>k!=="ticket" || !evidence.sequential_tickets));
            if (a.targetPeerPosition!==b.targetPeerPosition || !pcbEqual(stable(a.targetHeader),stable(b.targetHeader))) return false;
            evidence.rebuilt_fill={id:b.fill.id,previous_id:a.fill?.id??null,native_fill_count:rebuild.after.fill_count,
                source_path_nonempty:b.fill.body.path.length!==0,derived_record_changed:!pcbEqual(a.fill,b.fill)};
            return true;
        }
        if (c.kind==="remove") return pcbStandaloneUnlocked(a.target) && b.target===null &&
            (!removesPour || b.fill===null && pcbDerivedAgrees(rebuild?.before??null,a.fill) &&
                !(a.fill && b.fillIds.has(a.fill.id)));
        if(c.kind==="modify_npth_pad"){
            if(!pcbCenteredRoundNpth(a.target)||!pcbCenteredRoundNpth(b.target)||
                !pcbEqual(a.targetHeader,b.targetHeader)||a.targetPosition!==b.targetPosition||
                pcbEqual(a.target,b.target))return false;
            const expected={...a.target};
            if(c.at){expected.centerX=c.at.x;expected.centerY=c.at.y;}
            if(c.hole_diameter!=null)expected.hole={...a.target.hole,width:c.hole_diameter,height:c.hole_diameter};
            return pcbEqual(expected,b.target);
        }
        if (c.kind==="resize_outline_rect" || c.kind==="modify_text") {
            if (!pcbStandaloneUnlocked(a.target) || !pcbStandaloneUnlocked(b.target) ||
                !pcbEqual(a.targetHeader,b.targetHeader) || a.targetPosition!==b.targetPosition) return false;
            if (c.kind==="resize_outline_rect") {
                const old=pcbExplicitRect(a.target.path);
                return a.target.layerId===11 && a.target.polyType==="NORMAL" &&
                    (a.target.netName==="" || a.target.netName===null) && old!==null && !pcbEqual(old,c.rect) &&
                    pcbRectMatches(b.target.path,c.rect) && pcbEqual({...a.target,path:b.target.path},b.target);
            }
            const changes=pcbTextProperties(c).source;
            if (Object.hasOwn(changes,"angle")) {
                if (!Number.isFinite(b.target.angle) || (changes.angle-b.target.angle)%360!==0) return false;
                changes.angle=b.target.angle;
            }
            return [3,4].includes(a.target.layerId) && !pcbEqual(a.target,b.target) &&
                pcbEqual({...a.target,...changes},b.target);
        }
        if (c.kind==="move_designator") return a.target && b.target && a.target.parentId===c.component_id &&
            a.target.key==="Designator" && a.target.value===c.designator && [3,4].includes(a.target.layerId) &&
            pcbEqual(a.targetHeader,b.targetHeader) && a.targetPosition===b.targetPosition &&
            Number.isFinite(a.target.x) && Number.isFinite(a.target.y) && (a.target.x!==c.at.x || a.target.y!==c.at.y) &&
            pcbEqual({...a.target,x:c.at.x,y:c.at.y},b.target);
        if (pcbModifyCopper(c)) {
            if (!pcbStandaloneUnlocked(a.target) || !pcbStandaloneUnlocked(b.target) ||
                !pcbEqual(a.targetHeader,b.targetHeader) || a.targetPosition!==b.targetPosition ||
                pcbEqual(a.target,b.target) || !(b.target.netName===c.net || (b.target.netName===null && c.net===""))) return false;
            const expected = c.kind==="modify_track" ? {...a.target,startX:c.start.x,startY:c.start.y,endX:c.end.x,
                endY:c.end.y,width:c.line_width} : {...a.target,centerX:c.at.x,centerY:c.at.y,
                holeDiameter:c.hole_diameter,viaDiameter:c.diameter};
            if (c.kind==="modify_track" && b.target.layerId!==c.layer) return false;
            if (pcbEqual(expected,b.target)) return true;
            return c.kind==="modify_track" && pcbEqual({...expected,startX:c.end.x,startY:c.end.y,
                endX:c.start.x,endY:c.start.y},b.target);
        }
        if (c.kind!=="move_component") {
            if (a.target!==null || !pcbCreatedMatches(c,b.target)) return false;
            if (createsNamed) evidence.created_named_net=c.net;
            if (pcbCategory(c)==="graphic_polyline") evidence.graphic_primitive="graphic_polyline";
            return true;
        }
        if (!pcbStandaloneUnlocked(a.target) || !pcbStandaloneUnlocked(b.target) ||
            ![1,2].includes(a.target.layerId) || a.target.layerId!==b.target.layerId ||
            a.attrs.size!==b.attrs.size) return false;
        const withoutPose=(r,component=false)=>Object.fromEntries(Object.entries(r).filter(([k])=>
            !["x","y","angle"].includes(k) && !(component && ["positionX","positionY"].includes(k))));
        if (!pcbEqual(withoutPose(a.target,true),withoutPose(b.target,true))) return false;
        const pose=r=>{
            const pairs=[["x","y"],["positionX","positionY"]].filter(([x,y])=>Object.hasOwn(r,x)||Object.hasOwn(r,y));
            if(!pairs.length || !pairs.every(([x,y])=>Number.isFinite(r[x]) && Number.isFinite(r[y]) &&
                r[x]===r[pairs[0][0]] && r[y]===r[pairs[0][1]])) return null;
            return {x:r[pairs[0][0]],y:r[pairs[0][1]],angle:r.angle,pairs};
        };
        const old=pose(a.target),newer=pose(b.target);
        if (!old || !newer || !pcbEqual(old.pairs,newer.pairs)) return false;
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
// A last-via cleanup must be the exact inverse of the supported three-row
// creation. Always try the normal delta first so retained nets remain peers.
const pcbBoundDelta=(c,id,initial,current,before,evidence,fill)=>{
    if(pcbDelta(c,id,initial,current,evidence,fill))return true;
    const name=before?.may_remove_unused_named_net;
    if(c.kind!=="remove" || c.primitive!=="through_via" || before?.id!==id || before.scope!=="direct_pcb" ||
        before.locked!==false || !pcbFillId(name) || name!==before.net)return false;
    const add={kind:"add_via",create_named_net:true,net:name,at:before.at,
        diameter:before.diameter,hole_diameter:before.hole_diameter};
    const reverse={};
    if(!pcbDelta(add,id,current,initial,reverse) || reverse.created_named_net!==name)return false;
    evidence.sequential_tickets=reverse.sequential_tickets;
    evidence.initialized_unassigned_net=false;
    evidence.removed_unused_unassigned_net=false;
    evidence.removed_unused_named_net=name;
    return true;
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
    case "graphic_line":
    case "graphic_arc": {
        const isArc=category==="graphic_arc";
        if(type!==(isArc?"Arc":"Line") || ![3,4,11].includes(layer()) || netName()!=="" ||
            isArc && p.getState_InteractiveMode()!==1) break;
        return {...base,layer:layer(),net:"",start:{x:p.getState_StartX(),y:p.getState_StartY()},
            end:{x:p.getState_EndX(),y:p.getState_EndY()},line_width:p.getState_LineWidth(),
            ...(isArc?{sweep_degrees:p.getState_ArcAngle(),interactive_mode:1}:{})};
    }
    case "graphic_polyline":
        if(type==="Polyline" && [3,4,11].includes(layer()) && netName()===""){
            const path=p.getState_Polygon().getSource();
            if(pcbGraphicSegment(path))return {...base,layer:layer(),net:"",path,line_width:p.getState_LineWidth()};
        }
        break;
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
    case "designator":
        if (type==="Attribute" && p.getState_Key()==="Designator" && [3,4].includes(layer()) &&
            p.getState_ValueVisible()===true && Number.isFinite(p.getState_Rotation()) &&
            Object.values(at()).every(Number.isFinite))
            return {...base,at:at(),layer:layer(),rotation:p.getState_Rotation(),component_id:p.getState_ParentPrimitiveId(),
                designator:p.getState_Value(),value_visible:true};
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
const pcbVisitRecords = (source, visit, strict=false) => {
    if (typeof source !== "string") return false;
    const rows=pcbRows(source);
    if (!rows) return false;
    let bound=false;
    for (const raw of rows) {
        if (!raw.trim()) continue;
        const line=raw.trimEnd(),record=pcbRecord(line);
        if (!record) return false;
        if (strict) {
            const [h,b]=sourceFields(line.slice(0,-1));
            record.header=sourceHeaderObject(h);
            let parsed;
            record.body=()=>parsed??(parsed=sourceHeaderObject(b));
        }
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
        if((category==="through_via"||category==="npth_pad")&&record.header.type==="PAD_NET"){
            const m=pcbPadMapping(record.header.id,record.body());
            if(m.component_id && m.source_local_id && m.component_id+m.source_local_id===id)return false;
        }
        if (record.header.type!==type || record.header.id!==id) return true;
        if (data) return false;
        data=record.body();
        return pcbStandaloneUnlocked(data);
    });
    return complete?data:null;
};

const pcbDesignatorAgrees = async (c,state,source) => {
    if (state.component_id!==c.component_id || state.designator!==c.designator || !await sameTab()) return false;
    const owner=await eda.pcb_PrimitiveComponent.get(c.component_id);
    if (!owner || Array.isArray(owner) || !await sameTab()) return false;
    const placement=pcbSnapshot("component",owner);
    if (placement?.id!==c.component_id || placement.locked!==false || placement.designator!==c.designator)
        return false;
    const d=pcbDirectRecord(source,c.component_id,"component");
    if (!d || d.layerId!==placement.layer || !pcbSourcePoseAt(d,placement.at) ||
        !Number.isFinite(d.angle) || (d.angle-placement.rotation)%360!==0) return false;
    let value=null;
    const all=pcbVisitRecords(source,r=>{
        if (r.header.type!=="ATTR") return true;
        const b=r.body();
        if (!b || typeof b!=="object" || Array.isArray(b)) return false;
        if (b.parentId!==c.component_id || b.key!=="Designator") return r.header.id!==c.id;
        if (r.header.id!==c.id || value) return false;
        value=b;
        return true;
    });
    if (!all || !value || value.value!==c.designator || value.layerId!==state.layer || value.x!==state.at.x ||
        value.y!==state.at.y || !Number.isFinite(value.angle) || (value.angle-state.rotation)%360!==0 ||
        (Object.hasOwn(value,"valueVisible") && value.valueVisible!==true) ||
        (Object.hasOwn(value,"locked") && value.locked!==false) ||
        (value.groupId!=null && ![0,"0"].includes(value.groupId)) ||
        (value.partitionId!=null && value.partitionId!=="") ||
        (value.parentComponentId!=null && value.parentComponentId!=="" && value.parentComponentId!==c.component_id)) return false;
    const siblings=await eda.pcb_PrimitiveAttribute.getAll(c.component_id);
    if (!Array.isArray(siblings) || !await sameTab()) return false;
    const labels=siblings.filter(a=>a.getState_Key()==="Designator");
    return labels.length===1 && pcbEqual(pcbSnapshot("designator",labels[0]),state);
};

const pcbPoseIndex = source => {
    const parts=new Map(),labels=new Map();
    const push=(m,k,v)=>{if (!m.has(k)) m.set(k,[]);m.get(k).push(v);};
    const ok=pcbVisitRecords(source,r=>{
        if (r.header.type==="COMPONENT") push(parts,r.header.id,r.body());
        if (r.header.type==="ATTR") {const d=r.body();if (d?.key==="Designator") push(labels,d.parentId,d.value);}
        return parts.size<=30000 && labels.size<=30000;
    },true);
    return ok?{parts,labels}:null;
};
// Compare independent native source/getter coordinates only. A submitted
// starting pose, intended destination, identity and layer stay exact.
const pcbSourcePoseAt = (row,at) => {
    if (!row || !at) return false;
    const pairs=[["x","y"],["positionX","positionY"]].filter(([x,y])=>Object.hasOwn(row,x)||Object.hasOwn(row,y));
    return pairs.length>0 && pairs.every(([x,y])=>pcbRouteNumeric(row[x],at.x) && pcbRouteNumeric(row[y],at.y));
};
const pcbPoseAgrees = (index,s,expected=null) => {
    if (!index || !s || s.type!=="Component" || s.locked!==false || ![1,2].includes(s.layer) ||
        !Number.isFinite(s.rotation)) return false;
    if (expected && (s.designator!==expected.designator || s.layer!==expected.layer ||
        !pcbEqual(s.at,expected.at) || (s.rotation-expected.rotation)%360!==0)) return false;
    const rows=index.parts.get(s.id),labels=index.labels.get(s.id),d=rows?.[0];
    const unnamed=s.designator===null || s.designator==="";
    const labelAgrees=unnamed ? !labels || labels.length===1 && (labels[0]===null || labels[0]==="") :
        typeof s.designator==="string" && labels?.length===1 && labels[0]===s.designator;
    if (rows?.length!==1 || !labelAgrees || !pcbStandaloneUnlocked(d) ||
        d.layerId!==s.layer || !Number.isFinite(d.angle) || (d.angle-s.rotation)%360!==0) return false;
    return pcbSourcePoseAt(d,s.at);
};

const pcbPathAgrees = async (item,category,nativePath,sourcePath) => {
    const unwrap=p=>Array.isArray(p) && p.length===1 && Array.isArray(p[0])?p[0]:p;
    const path=unwrap(sourcePath),native=unwrap(nativePath);
    const usable=p=>Array.isArray(p) && p.length>=3 && p.every(t=>typeof t==="string" || Number.isFinite(t));
    const compound=p=>usable(p) || (Array.isArray(p) && p.length>0 && p.every(usable));
    if (!compound(path) || !compound(native)) return false;
    if (pcbEqual(path,native)) return true;
    if(category==="outline_polyline"){
        const vertices=pcbClosedVertices(path);
        if(vertices && pcbPolygonMatches(native,vertices))return true;
    }
    // Establish a source rectangle from its explicit four sides. A compressed
    // getter rectangle also has to corroborate its center via the polygon API.
    const rect=pcbExplicitRect(path);
    return rect!==null && await pcbReadRect(item,category,native,rect);
};

const pcbRemovalAgrees = async (category,s,d,item) => {
    if (!pcbStandaloneUnlocked(d)) return false;
    const sameNet=typeof s.net==="string" && (d.netName===s.net || (s.net==="" && d.netName===null));
    const pair=(x,y,p)=>Number.isFinite(x) && Number.isFinite(y) && x===p?.x && y===p?.y;
    const sameAngle=(a,b)=>Number.isFinite(a) && Number.isFinite(b) && (a-b)%360===0;
    const positive=n=>Number.isFinite(n) && n>0;
    switch (category) {
    case "graphic_line":
    case "graphic_arc":
        return sameNet && s.net==="" && [3,4,11].includes(d.layerId) && d.layerId===s.layer && positive(d.width) &&
            d.width===s.line_width && (category==="graphic_line" || (Number.isFinite(d.angle) && Math.abs(d.angle)<360 && d.angle!==0)) &&
            pcbGraphicGeometry({kind:category==="graphic_arc"?"add_graphic_arc":"add_graphic_line",start:s.start,end:s.end,
                sweep_degrees:s.sweep_degrees},{start:{x:d.startX,y:d.startY},end:{x:d.endX,y:d.endY},sweep_degrees:d.angle});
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
            h?.holeType!=="ROUND" || h.width!==h.height || !pcbRoundHoleMatches(raw,h.width)) return false;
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
    case "graphic_polyline":
        return sameNet && s.net==="" && d.layerId===s.layer && d.polyType==="NORMAL" && positive(d.width) &&
            d.width===s.line_width && pcbGraphicSegment(s.path)!==null && pcbEqual(s.path,d.path);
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
const pcbSegmentSplitRisk = (a,b,p,s,allowEndpoint=true) => {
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
        (!allowEndpoint && (same(a,p)||same(a,s)||same(b,p)||same(b,s))) ||
        interior(a,other) || interior(b,other) || interior(p,firstAxis) || interior(s,firstAxis) ||
        (crosses(firstAxis.side(p),firstAxis.side(s)) && crosses(other.side(a),other.side(b)));
};
const pcbTrackSplitRisk = async (c,source,existing) => {
    const a=[c.start.x,c.start.y],b=[c.end.x,c.end.y];
    const compatible = n => c.kind==="add_graphic_line" || n===c.net || (n===null && c.net==="");
    try {
        const native=source??await eda.sys_FileManager.getDocumentSource();
        let sourceTarget=0;
        if (!await sameTab() || !pcbVisitRecords(native,record=>{
            if (record.header.type!=="LINE") return true;
            const d=record.body();
            if (existing && record.header.id===c.id) {
                sourceTarget++;
                return d.layerId===existing.layer && sourceTarget===1;
            }
            return Number.isSafeInteger(d?.layerId) && (d.layerId!==c.layer ||
                !pcbSegmentSplitRisk(a,b,[d.startX,d.startY],[d.endX,d.endY],compatible(d.netName)));
        }) || (existing && sourceTarget!==1)) return true;
        const lines=await eda.pcb_PrimitiveLine.getAll(undefined,c.layer);
        if (!Array.isArray(lines) || !await sameTab()) return true;
        let seen=0;
        const risk=lines.some(line=>{
            const layer=line.getState_Layer();
            if (existing && line.getState_PrimitiveId()===c.id) {
                seen++;
                const read=pcbSnapshot("copper_line",line);
                return seen>1 || !read || read.net!==existing.net || read.layer!==existing.layer ||
                    read.line_width!==existing.line_width || read.locked!==false || !pcbSameSegment(read,existing);
            }
            return !Number.isSafeInteger(layer) || (layer===c.layer && pcbSegmentSplitRisk(a,b,
                [line.getState_StartX(),line.getState_StartY()],[line.getState_EndX(),line.getState_EndY()],
                compatible(c.kind==="add_graphic_line"?null:line.getState_Net?.())));
        });
        return risk || (existing && seen!==1);
    } catch {return true;}
};

// A direct VIA can be visible in only one inventory. The getter additionally
// includes vias owned by footprints. Both can occupy the proposed drill center.
const pcbViaCenterIssue = async (c,source,existing) => {
    const unknown="pcb_via_centers_unverified",occupied="pcb_via_center_occupied";
    let collision=false,sourceTarget=0,seen=0;
    const free=(x,y)=>{
        if (!Number.isFinite(x)||!Number.isFinite(y)) return false;
        if (pcbRouteSamePoint(c.at,{x,y})) collision=true;
        return true;
    };
    try {
        const src=source??await eda.sys_FileManager.getDocumentSource();
        if (!await sameTab() || !pcbVisitRecords(src,r=>{
            if (r.header.type!=="VIA") return true;
            const d=r.body();
            if (existing && r.header.id===c.id) {
                sourceTarget++;
                return sourceTarget===1 && pcbRouteSamePoint(existing.at,{x:d.centerX,y:d.centerY});
            }
            return free(d.centerX,d.centerY);
        },true) || (existing && sourceTarget!==1)) return unknown;
        if(collision)return occupied;
        const vias=await eda.pcb_PrimitiveVia.getAll();
        if (!Array.isArray(vias)||vias.length>20000||!await sameTab()) return unknown;
        for (const via of vias) {
            if (existing && via.getState_PrimitiveId()===c.id) {
                const v=pcbSnapshot("through_via",via);
                if (++seen>1 || !v || !pcbRouteSamePoint(v.at,existing.at) || v.net!==existing.net ||
                    v.locked!==false || v.diameter!==existing.diameter || v.hole_diameter!==existing.hole_diameter) return unknown;
            } else if (!free(via.getState_X(),via.getState_Y())) return unknown;
        }
        return existing && seen!==1?unknown:collision?occupied:null;
    } catch {return unknown;}
};

const pcbPadHasNoOwner = async id => {
    const components = await eda.pcb_PrimitiveComponent.getAll();
    if (!Array.isArray(components) || components.length>2048 || !(await sameTab())) return false;
    const owners=new Set();let count=0;
    for(let i=0;i<components.length;i+=12){
        if(!await sameTab())return false;
        const groups=await Promise.all(components.slice(i,i+12).map(async p=>[p.getState_PrimitiveId(),await p.getAllPins()]));
        for(const [owner,pins] of groups){
            if(typeof owner!=="string"||!owner.trim()||owners.has(owner)||!Array.isArray(pins)||(count+=pins.length)>30000)
                return false;
            owners.add(owner);
            if(!pins.every(pin=>{
                const pid=pin.getState_PrimitiveId();
                return typeof pid==="string" && pid.length>0 && pid!==id && pin.getState_ParentComponentPrimitiveId()===owner;
            }))return false;
        }
    }
    return await sameTab();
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
    let routeEvidence=null;
    if (c.id != null) {
        const item = await api.get(c.id);
        if (!item || Array.isArray(item) || item.getState_PrimitiveId() !== c.id) return {issue:"pcb_primitive_missing"};
        before = pcbSnapshot(category, item);
        if (!before) return {issue:"pcb_primitive_type"};
        if (before.locked !== false) return {issue:"pcb_primitive_locked"};
        if (c.kind==="move_component") {
            const src=source??await eda.sys_FileManager.getDocumentSource();
            if (!await sameTab() || !pcbPoseAgrees(pcbPoseIndex(src),before,c.expected_pose))
                return {issue:"pcb_ownership_unverified"};
            if (c.placement_limits && (await pcbPlacementAssess(src,[c],[before]))[0].blocks_preview)
                return {issue:"pcb_placement_limit"};
        }
        if (c.kind==="move_designator") {
            try {
                const src=source??await eda.sys_FileManager.getDocumentSource();
                if (!await pcbDesignatorAgrees(c,before,src)) return {issue:"pcb_ownership_unverified"};
            } catch {return {issue:"pcb_ownership_unverified"};}
            if (pcbEqual(c.at,before.at)) return {issue:"no_change"};
        }
        if (c.kind==="move_component" && pcbEqual(c.at,before.at) &&
            Number.isFinite(before.rotation) && (before.rotation-c.rotation)%360===0)
            return {issue:"no_change"};
        if (["remove","resize_outline_rect","modify_text","rebuild_pour","modify_npth_pad"].includes(c.kind) || pcbModifyCopper(c)) {
            if (!(await sameTab())) return {issue:"pcb_changed"};
            try {
                const native = source ?? await eda.sys_FileManager.getDocumentSource();
                const direct = pcbDirectRecord(native,c.id,category);
                if (!await pcbRemovalAgrees(category,before,direct,item))
                    return {issue:"pcb_ownership_unverified"};
                if(c.kind==="remove" && category==="through_via" && await pcbOnlyViaNet(native,c.id,before.net))
                    before.may_remove_unused_named_net=before.net;
                if (c.kind==="resize_outline_rect") {
                    before.rect_mil=pcbExplicitRect(direct.path);
                    if (!before.rect_mil || direct.polyType!=="NORMAL" || before.net!=="") return {issue:"pcb_ownership_unverified"};
                    if (pcbEqual(before.rect_mil,c.rect)) return {issue:"no_change"};
                }
                if (c.kind==="modify_text" && pcbTextMatches(before,pcbTextProperties(c).state)) return {issue:"no_change"};
                if (c.kind==="rebuild_pour") {
                    if (before.net!==c.net || before.layer!==c.layer) return {issue:"pcb_ownership_unverified"};
                    before.derived=await pcbCurrentFill(c,item,native);
                    if (before.derived===undefined) return {issue:"pcb_fill_unverified"};
                }
                if(c.kind==="remove" && category==="copper_pour"){
                    const witness={};
                    before.derived=await pcbCurrentFill({...c,layer:before.layer},item,native,witness);
                    if(before.derived===undefined)return {issue:"pcb_ownership_unverified"};
                    before.other_fill_inventory_sha256=witness.peers;
                }
                if (category==="npth_pad"){
                    if (!await pcbPadHasNoOwner(c.id)) return {issue:"pcb_ownership_unverified"};
                    const {padType:type,width,height}=direct.defaultPad;
                    before.default_pad_mil={type,width,height};
                    before.shape_units="raw_native_unverified";
                    if(c.kind==="modify_npth_pad"){
                        if(!pcbCenteredRoundNpth(direct)||!pcbNoSpecialPads(item))return {issue:"pcb_ownership_unverified"};
                        if(c.hole_diameter!=null && c.hole_diameter!==direct.hole.width &&
                            Object.keys(direct.hole).some(k=>!["holeType","width","height"].includes(k)))
                            return {issue:"pcb_ownership_unverified"};
                        if(c.hole_diameter!=null && !(Number.isFinite(c.hole_diameter)&&c.hole_diameter>0&&c.hole_diameter<=width))
                            return {issue:"pcb_npth_diameter"};
                        if(!Object.keys(pcbNpthChanges(c,before)).length)return {issue:"no_change"};
                    }
                }
            } catch {
                return {issue:"pcb_ownership_unverified"};
            }
            before.scope = "direct_pcb";
            if (c.kind==="remove") {
                before.may_remove_unused_unassigned_net=before.net==="" && ["npth_pad","copper_line","through_via"].includes(category);
            } else if (pcbModifyCopper(c)) {
                if (before.net!==c.net || (c.kind==="modify_track" && before.layer!==c.layer))
                    return {issue:"pcb_ownership_unverified"};
                if (pcbRequestedGeometry(c,before)) return {issue:"no_change"};
            }
        }
    }
    const layer = before?.layer ?? c.layer ?? ({add_outline_rect:11, add_outline_polygon:11, add_npth_pad:12})[c.kind];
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
    if (pcbCreatesNamedNet(c)) {
        const issue=await pcbNewNetIssue(c.net,source);
        if (issue) return {issue};
    } else if (c.net != null && c.net!=="") {
        if (!(await sameTab())) return {issue:"pcb_changed"};
        if (!(await eda.pcb_Net.getAllNetsName()).includes(c.net)) return {issue:"pcb_net_missing"};
    }
    if ((c.kind==="add_track" || c.kind==="modify_track" || c.kind==="add_graphic_line") && await pcbTrackSplitRisk(c,source,before))
        return {issue:"pcb_track_split_risk"};
    if(c.kind==="add_via" || c.kind==="modify_via"){
        const issue=await pcbViaCenterIssue(c,source,before);
        if(issue)return {issue};
    }
    if (c.kind==="add_graphic_line" || c.kind==="add_graphic_arc") {
        const issue=await pcbGraphicPathIssue(c,source);
        if(issue)return {issue};
    }
    if (c.kind==="add_graphic_arc") {
        const src=source??await eda.sys_FileManager.getDocumentSource();
        let duplicate=false;
        if (!pcbVisitRecords(src,r=>{
            if (!["ARC","CARC"].includes(r.header.type)) return true;
            const d=r.body();
            if (d.layerId===c.layer && pcbGraphicGeometry(c,{start:{x:d.startX,y:d.startY},end:{x:d.endX,y:d.endY},sweep_degrees:d.angle})) duplicate=true;
            return true;
        },true) || !await sameTab()) return {issue:"pcb_ownership_unverified"};
        const arcs=await eda.pcb_PrimitiveArc.getAll(undefined,c.layer);
        if (!Array.isArray(arcs)||arcs.length>20000) return {issue:"pcb_ownership_unverified"};
        if (duplicate || arcs.some(p=>p.getState_Layer()===c.layer && pcbGraphicGeometry(c,{
            start:{x:p.getState_StartX(),y:p.getState_StartY()},end:{x:p.getState_EndX(),y:p.getState_EndY()},sweep_degrees:p.getState_ArcAngle()})))
            return {issue:"pcb_graphic_exists"};
    }
    if(["add_outline_polygon","add_outline_rect","resize_outline_rect"].includes(c.kind)){
        const points=c.kind==="add_outline_polygon"?c.points:pcbRectVertices(c.rect);
        const src=source??await eda.sys_FileManager.getDocumentSource();
        let duplicate=false;
        if(!pcbVisitRecords(src,r=>{
            if(r.header.type==="POLY" && !(before && r.header.id===c.id)){
                const d=r.body();if(d.layerId===11 && pcbPolygonMatches(d.path,points))duplicate=true;
            }
            return true;
        },true)||!await sameTab())return {issue:"pcb_ownership_unverified"};
        if(duplicate)return {issue:"pcb_graphic_exists"};
        const existing=await api.getAll();
        if(!Array.isArray(existing)||existing.length>20000||!await sameTab())return {issue:"pcb_ownership_unverified"};
        for(const p of existing){
            if(before && p.getState_PrimitiveId()===c.id)continue;
            if(p.getState_Layer()!==11)continue;
            const path=p.getState_Polygon().getSource();
            if(pcbPolygonMatches(path,points))return {issue:"pcb_graphic_exists"};
            const single=Array.isArray(path)&&path.length===1&&Array.isArray(path[0])?path[0]:path;
            if(points.length===4 && single?.[0]==="R"){
                if(!await sameTab())return {issue:"pcb_changed"};
                if(await pcbReadPolygon(p,category,path,points))return {issue:"pcb_graphic_exists"};
            }
        }
    }
    if (c.route_guard===true) {
        const src=source??await eda.sys_FileManager.getDocumentSource();
        const inventory=await pcbRoutingInventory(src,c.net,{},c.route_constraints?.min_foreign_copper_gap_mil!=null);
        if (!inventory) return {issue:"pcb_route_uncertain"};
        const t=c.route_transition;
        if(t && (c.kind!=="add_via" || t.from_layer===t.to_layer ||
            !inventory.signal(t.from_layer) || !inventory.signal(t.to_layer))) return {issue:"pcb_layer_unavailable"};
        if (pcbRouteReview(c,inventory).blocked) return {issue:"pcb_route_uncertain"};
        if(c.route_constraints){
            const outlineDiagnostic={};
            const outline=c.route_constraints.min_outline_gap_mil!=null?await pcbRouteOutline(src,inventory,outlineDiagnostic):null;
            routeEvidence=pcbCheckRouteConstraints(c,inventory,outline,outlineDiagnostic);
            if(!routeEvidence?.met) return {issue:"pcb_route_constraints"};
        }
    }
    return (await sameTab()) ? {before,...(routeEvidence?{route_constraints:routeEvidence}:{})} : {issue:"pcb_changed"};
};

const applyChange = async (c, before, expires, initial) => {
    const category = pcbCategory(c);
    const api = pcbApi(category);
    if (!api || !(await sameTab()) || (expires != null && Date.now() >= expires * 1000)) return null;
    let changed;
    switch (c.kind) {
    case "add_graphic_line":
    case "add_graphic_arc": {
        const polygon=pcbGraphicPolygon(c);
        if (!polygon) return {precondition_failed:true};
        changed=await api.create("",c.layer,polygon,c.line_width,false);
        break;
    }
    case "modify_npth_pad": {
        if(before?.scope!=="direct_pcb"||before.id!==c.id||before.locked!==false||before.plated!==false||
            before.default_pad_mil?.type!=="ELLIPSE"||before.default_pad_mil.width!==before.default_pad_mil.height||
            c.hole_diameter!=null && !(c.hole_diameter>0 && c.hole_diameter<=before.default_pad_mil.width))return null;
        const props=pcbNpthChanges(c,before);
        if(!Object.keys(props).length)return null;
        changed=await api.modify(c.id,props);
        break;
    }
    case "resize_outline_rect":
    case "modify_text": {
        if (before?.scope!=="direct_pcb" || before.id!==c.id || before.locked!==false) return null;
        const props=c.kind==="modify_text"?pcbTextProperties(c).native:
            {polygon:eda.pcb_MathPolygon.createPolygon(pcbCorners(c.rect))};
        if (!Object.keys(props).length || (c.kind==="resize_outline_rect" && !props.polygon)) return null;
        changed=await api.modify(c.id,props);
        break;
    }
    case "rebuild_pour": {
        if (before?.scope!=="direct_pcb" || before.id!==c.id || before.layer!==c.layer || before.net!==c.net ||
            before.locked!==false || !Object.hasOwn(before,"derived")) return null;
        const item=await api.get(c.id);
        if (!item || !await sameTab()) return null;
        const {scope,derived,...definition}=before;
        const original=pcbFillState(await item.getCopperRegion(),c);
        if (!pcbEqual(pcbSnapshot(category,item),definition) ||
            !pcbEqual(await pcbCompactFill(original),derived) ||
            !await sameTab() || (expires!=null && Date.now()>=expires*1000)) return null;
        const fresh=pcbFillState(await item.rebuildCopperRegion(),c);
        return fresh?{id:c.id,derived:fresh,previous_derived:original}:null;
    }
    case "move_designator":
        if (before?.id!==c.id || before.locked!==false || before.component_id!==c.component_id ||
            before.designator!==c.designator || before.value_visible!==true) return null;
        changed=await api.modify(c.id,{x:c.at.x,y:c.at.y});
        break;
    case "modify_track":
    case "modify_via":
        if (before?.scope!=="direct_pcb" || before.id!==c.id || before.locked!==false || before.net!==c.net ||
            (c.kind==="modify_track" && before.layer!==c.layer)) return null;
        changed=await api.modify(c.id,c.kind==="modify_track" ? {startX:c.start.x,startY:c.start.y,
            endX:c.end.x,endY:c.end.y,lineWidth:c.line_width} :
            {x:c.at.x,y:c.at.y,holeDiameter:c.hole_diameter,diameter:c.diameter});
        break;
    case "move_component":
        if (!before || before.id !== c.id || before.type !== "Component" || before.locked !== false) return null;
        changed = await api.modify(c.id, {x:c.at.x, y:c.at.y, rotation:c.rotation});
        break;
    case "remove":
        if (category === "component" || before?.scope !== "direct_pcb" || before.id !== c.id || before.locked !== false) return null;
        if(category==="through_via" && Object.hasOwn(before,"may_remove_unused_named_net")){
            if(before.may_remove_unused_named_net!==before.net || !await pcbOnlyViaNet(initial,c.id,before.net) ||
                !sameNativeSource(initial,await eda.sys_FileManager.getDocumentSource(),pcb.uuid,"PCB") ||
                !await sameTab() || expires!=null && Date.now()>=expires*1000)return {precondition_failed:true};
        }
        if(category==="copper_pour"){
            const item=await api.get(c.id),target={...c,layer:before.layer};
            if(!item || !await sameTab() || !Object.hasOwn(before,"derived"))return {precondition_failed:true};
            const {scope,derived,other_fill_inventory_sha256,may_remove_unused_unassigned_net,...definition}=before;
            const witness={};
            const original=pcbFillState(await item.getCopperRegion(),target);
            if(original===undefined || !pcbEqual(pcbSnapshot(category,item),definition) ||
                !pcbEqual(await pcbCompactFill(original),derived) || !pcbEqual(await pcbListedFill(target,original?.id,witness),original) ||
                witness.peers!==other_fill_inventory_sha256 ||
                !await sameTab() || initial && !sameNativeSource(initial,await eda.sys_FileManager.getDocumentSource(),pcb.uuid,"PCB") ||
                !await sameTab() || expires!=null && Date.now()>=expires*1000)return {precondition_failed:true};
            if(await api.delete(c.id)!==true)return null;
            return original?{id:c.id,previous_derived:original}:{id:c.id};
        }
        return (await api.delete(c.id)) === true ? {id:c.id} : null;
    case "add_track":
        changed = await api.create(c.net, c.layer, c.start.x, c.start.y, c.end.x, c.end.y, c.line_width, false);
        break;
    case "add_via":
        if (pcbCreatesNamedNet(c)) {
            if (await pcbNewNetIssue(c.net,initial) || !await sameTab()) return {precondition_failed:true};
            const current=await eda.sys_FileManager.getDocumentSource();
            if (!sameNativeSource(initial,current,pcb.uuid,"PCB") || !await sameTab() ||
                (expires!=null && Date.now()>=expires*1000)) return {precondition_failed:true};
        }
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
    case "add_outline_polygon":
    case "add_pour_rect":
    case "add_pour_polygon": {
        const polygon = eda.pcb_MathPolygon.createPolygon(c.points?pcbClosedPath(c.points):pcbCorners(c.rect));
        if (!polygon) return null;
        changed = category === "outline_polyline" ? await api.create("", 11, polygon, c.line_width, false) :
            await api.create(c.net, c.layer, polygon, "solid", false);
        break;
    }
    default:
        return null;
    }
    const id = changed?.getState_PrimitiveId();
    return typeof id === "string" && id && (c.id == null || c.id === id) ? {id} : null;
};

const verifyChange = async (c, id, before, receipt) => {
    const category = pcbCategory(c);
    const api = pcbApi(category);
    if (!api || !id || (c.id != null && id !== c.id) || !(await sameTab())) return false;
    const item = await api.get(id);
    if (!(await sameTab())) return false;
    if (c.kind === "remove") {
        // A miss on a single native ID can return an empty list.
        if (!before || before.id !== id || (item!=null && !(Array.isArray(item) && item.length===0))) return false;
        if(category==="copper_pour"){
            const witness={};
            if(!Object.hasOwn(before,"derived") || await pcbListedFill({...c,layer:before.layer},before.derived?.id,witness)!==null ||
                witness.peers!==before.other_fill_inventory_sha256)return false;
        }
        const remaining = await api.getAllPrimitiveId();
        return Array.isArray(remaining) && remaining.every(v=>typeof v==="string" && v.length>0 && v!==id) && await sameTab();
    }
    const state = pcbSnapshot(category, item);
    if (!state || state.id !== id || state.locked !== false) return false;
    let expected;
    switch (c.kind) {
    case "add_graphic_line":
    case "add_graphic_arc":
        return state.net==="" && state.layer===c.layer && state.line_width===c.line_width && pcbGraphicMatchesPath(c,state.path);
    case "resize_outline_rect":
        return before?.id===id && before.scope==="direct_pcb" && state.layer===11 && state.net===before.net &&
            state.line_width===before.line_width && await pcbReadRect(item,category,state.path,c.rect);
    case "modify_text": {
        if (before?.id!==id || before.scope!=="direct_pcb") return false;
        const {scope,...initial}=before;
        return pcbTextMatches(state,{...initial,...pcbTextProperties(c).state});
    }
    case "modify_npth_pad": {
        if(before?.id!==id||before.scope!=="direct_pcb")return false;
        const {at,hole,shape,scope,default_pad_mil,shape_units,...initial}=before;
        const {at:position,hole:drill,shape:pad,...current}=state;
        const diameter=c.hole_diameter??hole[1],outer=default_pad_mil?.width;
        return pcbNoSpecialPads(item) && pcbEqual(current,initial) && pcbEqual(position,c.at??at) && default_pad_mil?.type==="ELLIPSE" &&
            Number.isFinite(outer) && outer>=diameter && Array.isArray(pad) && pad.length===3 &&
            pad[0]==="ELLIPSE" && pad[2]===outer && (pad[1]===outer||!!pcbMixedEllipseWidth(pad[1],outer)) &&
            pcbRoundHoleMatches(drill,diameter) && await pcbPadHasNoOwner(id);
    }
    case "rebuild_pour": {
        if (!receipt?.derived || before?.scope!=="direct_pcb") return false;
        const {scope,derived,...definition}=before;
        return pcbEqual(state,definition) && pcbEqual(pcbFillState(await item.getCopperRegion(),c),receipt.derived) &&
            await sameTab();
    }
    case "move_designator":
        return before?.id===id && pcbEqual(state,{...before,at:c.at});
    case "modify_track":
    case "modify_via":
        return before?.scope==="direct_pcb" && before.id===id && pcbRequestedGeometry(c,state);
    case "add_outline_rect":
    case "add_outline_polygon":
        if(c.kind==="add_outline_polygon"?!await pcbReadPolygon(item,category,state.path,c.points):
            !await pcbReadRect(item,category,state.path,c.rect))return false;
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
        if (!pcbRoundHoleMatches(state.hole,c.hole_diameter) ||
            (width!==c.pad_diameter && !pcbMixedEllipseWidth(width,c.pad_diameter))) return false;
        expected = {at:c.at, number:c.number, shape:["ELLIPSE",width,c.pad_diameter],
            plated:false, net:"", layer:12, pad_type:0, rotation:0, offset_x:0, offset_y:0, hole_rotation:0};
        break;
    }
    case "move_component":
        if (!before || before.id !== id || !Number.isFinite(state.rotation) || (state.rotation-c.rotation)%360!==0) return false;
        if (c.placement_limits) {
            const source=await eda.sys_FileManager.getDocumentSource();
            if (!await sameTab() || (await pcbPlacementAssess(source,[c],[state]))[0].blocks_preview || !await sameTab())
                return false;
        }
        expected = {...before, at:c.at, rotation:state.rotation};
        break;
    case "add_track":
        return pcbRequestedGeometry(c,state);
    case "add_via":
        if (pcbCreatesNamedNet(c) && await pcbNamedNetCount(c.net)!==1) return false;
        expected = {net:c.net, at:c.at, diameter:c.diameter, hole_diameter:c.hole_diameter, via_type:0};
        break;
    case "add_pour_polygon":
    case "add_pour_rect":
        if (c.kind==="add_pour_polygon" ? !await pcbReadPolygon(item,category,state.path,c.points) :
            !(await pcbReadRect(item,category,state.path,c.rect))) return false;
        expected = {layer:c.layer, net:c.net, fill:"solid", preserve_silos:false};
        break;
    default:
        return false;
    }
    return Object.entries(expected).every(([key, value]) => pcbEqual(state[key], value));
};
