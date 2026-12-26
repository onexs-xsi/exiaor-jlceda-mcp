// All ranges are in native getter coordinates. The source uses a different
// Y axis. Its primitive IDs establish page ownership, never the plotted range.
const detailBox=(a,b,c,d)=>[a,b,c,d].every(Number.isFinite) ?
    [Math.min(a,c),Math.min(b,d),Math.max(a,c),Math.max(b,d)] : null;
const detailRange=xy=>{
    if(!Array.isArray(xy) || !xy.length || xy.length%2 || !xy.every(Number.isFinite)) return null;
    let [x,y]=xy,u=x,v=y;
    for(let i=2;i<xy.length;i+=2){
        x=Math.min(x,xy[i]); y=Math.min(y,xy[i+1]);
        u=Math.max(u,xy[i]); v=Math.max(v,xy[i+1]);
    }
    return [x,y,u,v];
};
const detailContains=([x,y,u,v],[a,b,c,d])=>x<=a && y<=b && u>=c && v>=d;
const detailOverlap=([x,y,u,v],[a,b,c,d])=>x<=c && a<=u && y<=d && b<=v;

const detailExtent=(type,row)=>{
    if(type==="wire" && Array.isArray(row.line) && row.line.length%4===0)
        return detailRange(row.line);
    if(type==="polygon" && row.line?.length>=6) return detailRange(row.line);
    if(type==="rectangle" && row.rotation===0 && row.width>0 && row.height>0){
        const {topLeftX:x,topLeftY:y}=row;
        return detailBox(x,y,x+row.width,y-row.height);
    }
    if(type==="circle" && row.radius>0){
        const {centerX:x,centerY:y,radius:r}=row;
        return detailBox(x-r,y-r,x+r,y+r);
    }
    return null;
};

// The documented host box API is a preview API. Validate a single ID per
// observation, including coverage of known points. Absence is not a zero box.
const detailNativeBox=async(id,witness)=>{
    const api=eda.sch_Primitive;
    if(typeof api?.getPrimitivesBBox!=="function") return {state:"unsupported"};
    try{
        const b=await api.getPrimitivesBBox([id]);
        if(b==null) return {state:"missing"};
        const {minX:x,minY:y,maxX:u,maxY:v}=b;
        const box=detailBox(x,y,u,v);
        if(!box || x>u || y>v || witness && !detailContains(box,witness)) return {state:"inconsistent"};
        return {state:"observed",box};
    }catch{ return {state:"failed"}; }
};

const detailObjectBox=async({id,type,row},probe)=>{
    if(!row) return {id,type,bounds:null,basis:"unknown",native:"unobserved"};
    const shape=detailExtent(type,row);
    const point=detailPoint(row.x,row.y)?[row.x,row.y,row.x,row.y]:null;
    let native={state:"not_requested"};
    if(probe) native=await detailNativeBox(id,shape??point);
    const result={id,type,native:native.state};
    if(native.box) return {...result,bounds:native.box,basis:"native"};
    if(shape) return {...result,bounds:shape,basis:"geometry"};
    if(type==="part" && probe){
        try{
            const pins=await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(id);
            if(Array.isArray(pins) && pins.length && pins.every(p=>detailPoint(p.x,p.y))){
                const all=pins.flatMap(p=>[p.x,p.y]);
                if(point) all.push(row.x,row.y);
                return {...result,bounds:detailRange(all),basis:"pins_and_anchor",observed_pins:pins.length};
            }
        }catch{ /* Keep just the known anchor, if present. */ }
    }
    return {...result,bounds:point,basis:point?"anchor":"unknown"};
};

const detailInventory=async records=>{
    const calls=[
        ["component",eda.sch_PrimitiveComponent,["COMPONENT"]],
        ["wire",eda.sch_PrimitiveWire,["WIRE"]],
        ["text",eda.sch_PrimitiveText,["TEXT"]],
        ["circle",eda.sch_PrimitiveCircle,["CIRCLE"]],
        ["rectangle",eda.sch_PrimitiveRectangle,["RECT"]],
        ["polygon",eda.sch_PrimitivePolygon,["POLYGON","POLY"]],
        ["arc",eda.sch_PrimitiveArc,["ARC"]],
        ["bus",eda.sch_PrimitiveBus,["BUS"]]
    ];
    const inventory=[], unavailable=[];
    let frames=0;
    for(const [family,api,kinds] of calls){
        const source=records.rows.filter(r=>kinds.includes(r.type) && detailText(r.id) &&
            (query.id==null || query.id===r.id));
        if(!source.length) continue;
        let list;
        try{
            if(typeof api?.getAll==="function")
                list=family==="component" ? await api.getAll(undefined,false) : await api.getAll();
        }catch{ /* Include source IDs as gaps if the editor cannot enumerate this family. */ }
        const candidates=new Map();
        if(Array.isArray(list)){
            for(const p of list){
                const id=p?.primitiveId;
                if(!detailText(id) || query.id!=null && query.id!==id) continue;
                if(!records.byId.has(id) || !kinds.includes(records.byId.get(id).type))
                    return {issue:"inventory_unavailable"};
                if(candidates.has(id)) return {issue:"inventory_unavailable"};
                candidates.set(id,p);
            }
        } else unavailable.push(family);
        for(const r of source){
            const row=candidates.get(r.id);
            const type=family==="component" ? row?.componentType??family : family;
            if(query.view==="placement" && (type==="sheet" ||
                type==="rectangle" && detailText(row?.bindSchematicPageUuid))){
                frames++;
                continue;
            }
            inventory.push({id:r.id,type,row});
        }
    }
    return {objects:inventory,frames,unavailable};
};

const detailLayout=async records=>{
    const inventory=await detailInventory(records);
    if(inventory.issue) return inventory;
    const {objects,frames,unavailable}=inventory;
    const single=query.view==="bbox";
    if(!single && objects.filter(o=>o.row && !detailExtent(o.type,o.row)).length>2000)
        return {issue:"inventory_too_large"};
    const pad=query.margin??0;
    const region=single?null:query.bounds.map((n,i)=>n+(i<2?-pad:pad));
    const counts={native:0,geometry:0,pins_and_anchor:0,anchor:0,unknown:0};
    const rows=[];
    for(let start=0;start<objects.length;start+=8){
        const batch=objects.slice(start,start+8);
        const observed=await Promise.all(batch.map(o=>detailObjectBox(o,single || !detailExtent(o.type,o.row??{}))));
        for(const row of observed){
            counts[row.basis]++;
            if(single || row.bounds && detailOverlap(region,row.bounds)) rows.push(row);
        }
    }
    const coverage={examined:objects.length,boxes:counts,missing_apis:unavailable,excluded_frames:frames,
        incomplete:counts.unknown+counts.anchor+counts.pins_and_anchor>0 || unavailable.length>0};
    const info={coverage,order:["min_x","min_y","max_x","max_y"],
        scope:"Live page parts, flags, wires, standalone text and listed graphics, arcs and buses. Host boxes are observations. Geometry excludes strokes. Anchors and pin ranges omit bodies. Attributes, unlisted types and symbol internals are outside this check."};
    if(!single) Object.assign(info,{bounds:query.bounds,margin:pad,area:region,
        interpretation:"Observed box overlap including edge contact. A wire box can contain empty space. A missing hit is not clearance, a routing check or permission to place."});
    rows.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
    return detailResult(rows,info);
};
