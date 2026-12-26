// Geometry is sampled from native getters. Source coordinates may use the
// opposite vertical axis. Source identity and stability are checked separately.
const captureMap=async()=>{
    const stale={issue:"map_changed"},oversize={issue:"map_too_large"};
    const original=await canvasSource();
    const bucket=[],coverage=[],counts=new Map();
    let elements=0;
    const valid=n=>Number.isFinite(n) && Math.abs(n)<=1e10;
    // The source and the component getter can round one coordinate to
    // adjacent doubles. Only reconcile that read-only map observation.
    const sameCoordinate=(x,y)=>valid(x)&&valid(y)&&
        Math.abs(x-y)<=Math.min(1e-9,4*Number.EPSILON*Math.max(1,Math.abs(x),Math.abs(y)));
    const precise=s=>nonblank(s) && s.length<=256 && !/[\x00-\x1f\x7f-\x9f]/.test(s);
    const label=x=>typeof x==="string"?x.replace(/[\x00-\x1f\x7f-\x9f]/g," ").slice(0,128):"";
    const boxOf=data=>{
        if(!Array.isArray(data)||!data.length||data.length%2||data.length>8192||!data.every(valid))return null;
        let [x,y]=data,m=x,n=y;
        for(let i=2;i<data.length;i+=2) {
            x=Math.min(x,data[i]);m=Math.max(m,data[i]);
            y=Math.min(y,data[i+1]);n=Math.max(n,data[i+1]);
        }
        return [x,y,m,n];
    };
    const add=(id,kind,shape,data,extra={})=>{
        const b=boxOf(data);
        if(!precise(id) || !b || extra.owner_id!=null && !precise(extra.owner_id) ||
           extra.layer!=null && (!Number.isSafeInteger(extra.layer)||extra.layer<0))return false;
        if (shape==="circle") {
            if(!valid(extra.radius)||extra.radius<=0)return false;
            for(let i=0;i<4;i++)b[i]+=(i<2?-1:1)*extra.radius;
        }
        if(b.some(n=>!valid(n)))return false;
        const item={id,kind,shape,data,bounds:b};
        if(extra.owner_id)item.owner_id=extra.owner_id;
        if(typeof extra.number==="string" && extra.number.length<=256)item.number=extra.number;
        if(typeof extra.no_connect==="boolean") item.no_connect=extra.no_connect;
        if(extra.label!=null)item.label=label(extra.label);
        if(extra.layer!=null)item.layer=extra.layer;
        if(typeof extra.net==="string" && extra.net.length<=256)item.net=extra.net;
        if(valid(extra.radius) && extra.radius>0)item.radius=extra.radius;
        if(valid(extra.width) && extra.width>0)item.width=extra.width;
        if(extra.basis)item.basis=extra.basis;
        if(Array.isArray(extra.anchor) && extra.anchor.length===2 && extra.anchor.every(valid))item.anchor=extra.anchor;
        if(++elements>32000)throw oversize;
        counts.set(id,(counts.get(id)??0)+1);
        bucket.push(item);
        return true;
    };
    const collect=async(family,reader,transform)=>{
        if(!await sameActive(focus))throw stale;
        let list;
        try { list=await reader(); }catch{ /* report a missing family below */ }
        if(!Array.isArray(list)) {
            coverage.push({family,state:"unavailable",observed:null,mapped:0,omitted:null});return;
        }
        if(list.length>32000)throw oversize;
        let mapped=0;
        for(let i=0;i<list.length;i++) {
            try { if(transform(list[i],i))mapped++; }
            catch(e){if(e===oversize)throw e;}
        }
        coverage.push({family,state:mapped===list.length?"observed":"partial",
            observed:list.length,mapped,omitted:list.length-mapped});
    };
    const runBatches=async(list,action)=>{
        for(let i=0;i<list.length;i+=12) {
            if(!await sameActive(focus))throw stale;
            await Promise.all(list.slice(i,i+12).map(action));
        }
    };
    if (schematic) {
        const parts=[];
        await collect("components",()=>eda.sch_PrimitiveComponent.getAll(undefined,false),p=>{
            const ok=add(p.primitiveId,p.componentType==="part"?"component":"marker","point",[p.x,p.y],
                {label:p.designator||p.net||p.name,net:p.net,basis:"anchor"});
            if(ok && p.componentType==="part")parts.push(bucket.at(-1));
            return ok;
        });
        let seen=0,omitted=0,unavailable=0;
        // Per-instance calls are restricted to modest pages. Never invent
        // package dimensions from pin spacing or approximate library shapes.
        if(parts.length<=256) {
            await runBatches(parts,async part=>{
                let pins;
                try {pins=await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(part.id);}catch{}
                if(!Array.isArray(pins)){unavailable++;return;}
                if(pins.length>4096)throw oversize;
                for(const pin of pins) {
                    seen++;
                    if(!add(pin?.primitiveId,"pin","point",[pin?.x,pin?.y],{owner_id:part.id,
                        number:String(pin?.pinNumber??""),no_connect:pin?.noConnected,
                        label:[part.label,String(pin?.pinNumber??""),pin?.pinName].filter(Boolean).join(" "),basis:"connection_point"}))omitted++;
                }
                try {
                    const b=await eda.sch_Primitive.getPrimitivesBBox([part.id]);
                    const [x,y]=part.data;
                    const extent=[b.minX,b.minY,b.maxX,b.maxY];
                    if(extent.every(valid)&&b.minX<=x && b.maxX>=x && b.minY<=y && b.maxY>=y &&
                       b.maxX>b.minX && b.maxY>b.minY) {
                        part.anchor=part.data;part.data=extent;part.bounds=extent;
                        part.shape="box";part.basis="native_bounds";
                    }
                } catch {} // retain the native anchor
            });
        } else unavailable=parts.length;
        coverage.push({family:"pins",state:unavailable||omitted?"partial":"observed",observed:seen,
            mapped:seen-omitted,omitted,instances_without_pin_data:unavailable});
        await collect("wires",()=>eda.sch_PrimitiveWire.getAll(),w=>Array.isArray(w.line) && w.line.length%4===0 &&
            add(w.primitiveId,"wire","segments",w.line,{net:w.net}));
        await collect("texts",()=>eda.sch_PrimitiveText.getAll(),p=>
            add(p.primitiveId,"text","point",[p.x,p.y],{label:p.content,basis:"anchor"}));
        await collect("rectangles",()=>eda.sch_PrimitiveRectangle.getAll(),p=>{
            const x=p.topLeftX,y=p.topLeftY;
            return (p.rotation??0)===0 && valid(p.width) && valid(p.height) && p.width>0 && p.height>0 &&
                add(p.primitiveId,"graphic","box",[x,y-p.height,x+p.width,y],{basis:"rectangular_extent"});
        });
        await collect("circles",()=>eda.sch_PrimitiveCircle.getAll(),p=>
            add(p.primitiveId,"graphic","circle",[p.centerX,p.centerY],{radius:p.radius}));
        await collect("polygons",()=>eda.sch_PrimitivePolygon.getAll(),p=>
            Array.isArray(p.line) && p.line.length>=6 && add(p.primitiveId,"graphic","path",p.line));
    } else {
        const id=p=>p.getState_PrimitiveId();
        const layer=p=>p.getState_Layer();
        const at=p=>[p.getState_X(),p.getState_Y()];
        const net=p=>p.getState_Net?.()??null;
        const owner=p=>p.getState_ParentComponentPrimitiveId?.()||null;
        const push=(m,k,v)=>{if(!m.has(k))m.set(k,[]);m.get(k).push(v);};
        const key=(...args)=>JSON.stringify(args);
        const exactText=s=>typeof s==="string"&&s.length<=256&&!/[\x00-\x1f\x7f-\x9f]/.test(s);
        const padNumber=v=>exactText(v)?v:Number.isSafeInteger(v)&&v>=0?String(v):null;
        const nativeRows=async read=>{
            if(!await sameActive(focus))throw stale;
            let v;try{v=await read();}catch{}
            if(!await sameActive(focus))throw stale;
            if(!Array.isArray(v))return null;
            if(v.length>32000)throw oversize;
            return v;
        };
        const pcbFamily=async(family,read,project)=>{
            const rows=await nativeRows(read);
            let mapped=0;
            for(const p of rows??[])try{if(project(p))mapped++;}catch(e){if(e===oversize)throw e;}
            coverage.push({family,state:rows===null?"unavailable":mapped===rows.length?"observed":"partial",
                observed:rows?.length??null,mapped,omitted:rows?rows.length-mapped:null});
        };
        const batchRead=async(rows,read,consume)=>{
            for(let i=0;i<rows.length;i+=12){
                if(!await sameActive(focus))throw stale;
                const batch=rows.slice(i,i+12);
                const data=await Promise.all(batch.map(async r=>{try{return await read(r);}catch{return null;}}));
                if(!await sameActive(focus))throw stale;
                batch.forEach((r,j)=>consume(r,data[j]));
            }
        };
        // Only index records from the already bound PCB document. Source X/Y
        // must agree directly with the native PCB getters; no axis conversion.
        const sourceIndex=()=>{
            const result={COMPONENT:new Map(),PAD:new Map(),POLY:new Map()};
            const lines=original.body.trimEnd().split("\n");
            if(lines.length>120000)return null;
            try{
                for(let i=0;i<lines.length;i++){
                    let line=lines[i].trimEnd();
                    if(!line.trim())continue;
                    if(line.endsWith("|"))line=line.slice(0,-1);else if(i!==lines.length-1)return null;
                    const [h,b]=sourceFields(line),head=sourceHeaderObject(h);
                    if(head.type==="DOCHEAD" || typeof head.type!=="string")return null;
                    if(!Object.hasOwn(result,head.type))continue;
                    if(!precise(head.id))return null;
                    const body=sourceHeaderObject(b);
                    if(head.type!=="POLY" || body.layerId===11)push(result[head.type],head.id,body);
                }
                return result;
            }catch{return null;}
        };
        const source=sourceIndex(),instances=new Map(),parts=new Map(),ambiguous=new Set();
        const componentRows=await nativeRows(()=>eda.pcb_PrimitiveComponent.getAll());
        let componentErrors=0,sourceMissing=0;
        for(const p of componentRows??[]){
            try {
                const k=id(p),l=layer(p),xy=at(p);
                if(!precise(k)||!xy.every(valid)||![1,2].includes(l)){componentErrors++;continue;}
                push(instances,k,{id:k,at:xy,layer:l,label:label(p.getState_Designator()),p});
            }catch{componentErrors++;}
        }
        for(const [k,group] of instances){
            const r=group[0],raw=source?.COMPONENT.get(k)??[],d=raw[0];
            const conflict=raw.length>1 || d&&(d.layerId!=null&&d.layerId!==r.layer ||
                [["x","y"],["positionX","positionY"]].some(([x,y])=>
                    (Object.hasOwn(d,x)||Object.hasOwn(d,y))&&(!sameCoordinate(d[x],r.at[0])||!sameCoordinate(d[y],r.at[1]))));
            if(group.length!==1||conflict){ambiguous.add(k);componentErrors+=group.length;continue;}
            if(!raw.length)sourceMissing++;
            parts.set(k,r);
        }
        const sorted=[...parts.values()].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
        const bounds=new Map();
        const extent=(x,y,u,v)=>[x,y,u,v].every(valid)&&x<u&&y<v?[x,y,u,v]:null;
        // One paged native spatial query can cover large boards. Never join
        // by display name or accept a cursor repeating the same inventory.
        if(sorted.length && typeof eda.pcb_Primitive?.findPrimitives==="function"){
            let cursor,total;
            const cursors=new Set(),visited=new Set();
            try {
                do {
                    if(!await sameActive(focus))throw stale;
                    const batch=await eda.pcb_Primitive.findPrimitives({types:["Component"],limit:200,...(cursor?{cursor}:{})});
                    if(!await sameActive(focus))throw stale;
                    if(!Array.isArray(batch?.items)||batch.items.length>200||typeof batch.hasMore!=="boolean"||
                        batch.total!=null&&(!Number.isSafeInteger(batch.total)||batch.total<0||batch.total>32000||total!=null&&batch.total!==total))
                        throw Error();
                    if(batch.total!=null)total=batch.total;
                    for(const v of batch.items){
                        if(v?.type!=="Component"||!precise(v.primitiveId)||visited.has(v.primitiveId)||visited.size>=32000)throw Error();
                        visited.add(v.primitiveId);
                        const r=parts.get(v.primitiveId),b=v.bbox;
                        if(r && v.layerId===r.layer && b && [b.left,b.right,b.top,b.bottom].every(valid)){
                            const e=extent(Math.min(b.left,b.right),Math.min(b.top,b.bottom),Math.max(b.left,b.right),Math.max(b.top,b.bottom));
                            if(e)bounds.set(r.id,e);
                        }
                    }
                    cursor=batch.hasMore?batch.nextCursor:null;
                    if(batch.hasMore&&(!precise(cursor)||cursors.has(cursor)||!batch.items.length))throw Error();
                    if(cursor)cursors.add(cursor);
                }while(cursor);
                if(total!=null && total!==visited.size)throw Error();
            }catch(e){if(e===stale)throw e;bounds.clear();}
        }
        const withoutBounds=sorted.filter(r=>!bounds.has(r.id));
        if(typeof eda.pcb_Primitive?.getPrimitivesBBox==="function")
            await batchRead(withoutBounds.slice(0,256),r=>eda.pcb_Primitive.getPrimitivesBBox([r.id]),(r,b)=>{
                const e=b&&extent(b.minX,b.minY,b.maxX,b.maxY);if(e)bounds.set(r.id,e);
            });
        let componentMapped=0;
        for(const r of sorted){
            const b=bounds.get(r.id);
            if(add(r.id,"component",b?"box":"point",b??r.at,{anchor:r.at,label:r.label,layer:r.layer,basis:b?"native_bounds":"anchor"}))componentMapped++;
            else componentErrors++;
        }
        const missingComponents=source?[...source.COMPONENT.keys()].filter(k=>!instances.has(k)).length:null;
        coverage.push({family:"components",state:componentRows===null?"unavailable":
            componentErrors||sourceMissing||missingComponents!==0||bounds.size!==sorted.length?"partial":"observed",
            observed:componentRows?.length??null,mapped:componentMapped,omitted:componentRows?componentRows.length-componentMapped:null,
            native_bounds:bounds.size,anchor_only:sorted.length-bounds.size,missing_source_instances:sourceMissing,
            source_instances_not_in_getters:missingComponents});

        const pad=p=>{
            const k=id(p),xy=at(p),l=layer(p),n=net(p),type=p.getState_PrimitiveType?.();
            const parent=p.getState_ParentComponentPrimitiveId?.(),reported=parent==null||parent===""?null:parent;
            if(!precise(k)||!xy.every(valid)||!Number.isSafeInteger(l)||l<0||reported!=null&&!precise(reported)||
                type!=null&&!["Pad","ComponentPad"].includes(type))return null;
            return {id:k,xy,layer:l,number:padNumber(p.getState_PadNumber()),net:exactText(n)?n:null,owner:reported,
                component_type:type==="ComponentPad"};
        };
        const stamp=r=>key(r.id,r.xy,r.layer,r.number,r.net);
        const groups=new Map(),memberIds=new Set(),children=new Map(),bulk=new Map();
        let padErrors=0,failedOwners=sorted.length-Math.min(sorted.length,256),instancePads=0,aliases=0;
        await batchRead(sorted.slice(0,256),r=>typeof r.p.getAllPins==="function"?r.p.getAllPins():
            eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(r.id),(r,pins)=>{
            if(!Array.isArray(pins)){failedOwners++;return;}
            if(pins.length>4096||(instancePads+=pins.length)>32000)throw oversize;
            for(const p of pins)try{
                const v=pad(p);
                if(!v||v.owner!==r.id){padErrors++;if(v){ambiguous.add(v.id);memberIds.add(v.id);}continue;}
                memberIds.add(v.id);push(groups,key(r.id,v.id),v);
            }catch{padErrors++;}
        });
        let padMapped=0,unknownOwners=0,unknownNumbers=0,unknownNets=0;
        const emitPad=(v,parent,basis)=>{
            const name=parent?parts.get(parent)?.label:null;
            if(!add(v.id,"pad","point",v.xy,{layer:v.layer,net:v.net,owner_id:parent,number:v.number,
                label:[name,v.number].filter(x=>typeof x==="string"&&x!=="").join(" "),basis})){padErrors++;return;}
            padMapped++;if(v.number===null)unknownNumbers++;if(v.net===null)unknownNets++;
        };
        const memberByPair=new Map();
        for(const [pair,list] of groups){
            const v=list[0];
            if(list.length!==1){ambiguous.add(v.id);padErrors+=list.length;memberByPair.set(pair,null);continue;}
            memberByPair.set(pair,v);push(children,stamp(v),v);
        }
        const globalPads=await nativeRows(()=>eda.pcb_PrimitivePad.getAll());
        for(const p of globalPads??[])try{
            const v=pad(p);
            if(!v){padErrors++;continue;}
            push(bulk,key(stamp(v),v.owner,v.component_type),v);
        }catch{padErrors++;}
        const directSeen=new Set(),left=[],usedAliases=new Map();
        for(const k of [...bulk.keys()].sort()){
            const list=bulk.get(k);
            const v=list[0],pair=key(v.owner,v.id),signature=stamp(v);
            const matched=v.owner?(memberByPair.get(pair)?[memberByPair.get(pair)]:[]):children.get(signature)??[];
            const exactMembers=matched.filter(m=>stamp(m)===signature);
            const records=source?.PAD.get(v.id)??[],d=records[0];
            const direct=records.length===1&&[d.parentId,d.parentComponentId].every(x=>x==null||x==="")&&
                d.layerId===v.layer&&d.centerX===v.xy[0]&&d.centerY===v.xy[1]&&v.number!==null&&padNumber(d.num)===v.number&&
                typeof d.netName==="string"&&d.netName===v.net;
            if(exactMembers.length){
                // getAll() can mirror pads from multiple instances. The per-
                // instance getters already retain each distinct owning ID.
                const used=(usedAliases.get(signature)??0)+list.length;
                usedAliases.set(signature,used);
                if(!v.owner&&direct || list.length>exactMembers.length || used>(children.get(signature)?.length??0)){
                    ambiguous.add(v.id);padErrors+=list.length;
                }else aliases+=list.length;
                continue;
            }
            if(list.length!==1 || v.owner&&memberByPair.has(pair) || records.length&&!direct ||
                memberIds.has(v.id)&&!direct){
                ambiguous.add(v.id);padErrors+=list.length;continue;
            }
            if(direct&&!v.owner&&!v.component_type){directSeen.add(v.id);left.push([v,null,"source_matched_board_pad_center"]);}
            else {unknownOwners++;left.push([v,v.owner&&parts.has(v.owner)?v.owner:null,"native_pad_center_owner_unverified"]);}
        }
        for(const v of memberByPair.values())if(v)emitPad(v,v.owner,ambiguous.has(v.id)?"native_pad_center_owner_unverified":"native_component_pad_center");
        for(const [v,parent,basis] of left)emitPad(v,parent,ambiguous.has(v.id)?"native_pad_center_owner_unverified":basis);
        for(const k of ambiguous)counts.set(k,Math.max(2,counts.get(k)??0));
        const unseenDirect=source?[...source.PAD].filter(([k,rows])=>
            rows.some(d=>[d.parentId,d.parentComponentId].every(x=>x==null||x===""))&&!directSeen.has(k)).length:null;
        coverage.push({family:"pads",state:globalPads===null&&componentRows===null?"unavailable":
            globalPads===null||componentRows===null||componentErrors||failedOwners||padErrors||unknownOwners||
            unknownNumbers||unknownNets||unseenDirect!==0?"partial":"observed",
            observed:padMapped+padErrors,mapped:padMapped,omitted:failedOwners||globalPads===null||componentRows===null?null:padErrors,
            observed_basis:"available_native_candidates_after_bulk_alias_reconciliation",unmapped_native_observations:padErrors,
            bulk_rows:globalPads?.length??null,
            instance_rows:instancePads,bulk_aliases:aliases,unavailable_instance_lists:failedOwners,unknown_owners:unknownOwners,
            unknown_numbers:unknownNumbers,unknown_nets:unknownNets,source_board_pads_not_matched:unseenDirect});
        await pcbFamily("lines",()=>eda.pcb_PrimitiveLine.getAll(),p=>{
            const l=layer(p),kind=l===11?"outline":l===1||l===2||l>=15&&l<=44?"track":"graphic";
            if(!Number.isSafeInteger(l)||l<0)return false;
            return add(id(p),kind,"segments",[p.getState_StartX(),p.getState_StartY(),p.getState_EndX(),p.getState_EndY()],
                {layer:l,net:net(p),owner_id:owner(p),width:p.getState_LineWidth()});
        });
        await pcbFamily("vias",()=>eda.pcb_PrimitiveVia.getAll(),p=>
            add(id(p),"via","circle",at(p),{radius:p.getState_Diameter()/2,net:net(p),basis:"outer_diameter"}));
        await pcbFamily("arcs",()=>eda.pcb_PrimitiveArc.getAll(),p=>{
            const l=layer(p);
            return Number.isSafeInteger(l)&&l>=0&&add(id(p),"arc","endpoints",
                [p.getState_StartX(),p.getState_StartY(),p.getState_EndX(),p.getState_EndY()],
                {layer:l,net:net(p),owner_id:owner(p),basis:"endpoints_only"});
        });
        const singlePath=p=>Array.isArray(p)&&p.length===1&&Array.isArray(p[0])?p[0]:p;
        const straight=raw=>{
            const path=singlePath(raw);
            if(!Array.isArray(path)||path[2]!=="L"||path.length>12288)return null;
            const data=[];
            for(let i=0;i<path.length;) {
                if(i && path[i]==="L")i++;
                if(!valid(path[i])||!valid(path[i+1])||data.length>=8192)return null;
                data.push(path[i++],path[i++]);
            }
            return data.length>=4?data:null;
        };
        const closed=a=>a.length>=8&&a[0]===a.at(-2)&&a[1]===a.at(-1);
        const samePath=(a,b)=>{
            if(a.length!==b.length)return false;
            const loop=closed(a)&&closed(b),n=a.length/2-(loop?1:0);
            let first=0;
            if(loop)while(first<n&&(a[2*first]!==b[0]||a[2*first+1]!==b[1]))first++;
            if(first===n)return false;
            return [1,-1].some(dir=>{
                const start=loop?first:dir===1?0:n-1;
                for(let i=0;i<n;i++){
                    const j=(start+dir*i+n)%n;
                    if(a[2*j]!==b[2*i]||a[2*j+1]!==b[2*i+1])return false;
                }
                return true;
            });
        };
        const rectangle=data=>{
            if(data?.length!==10||!closed(data))return null;
            const b=boxOf(data),corners=new Set();
            if(!b||b[0]>=b[2]||b[1]>=b[3])return null;
            for(let i=0;i<8;i+=2){
                const x=data[i],y=data[i+1];
                if((x!==b[0]&&x!==b[2])||(y!==b[1]&&y!==b[3])||(x===data[i+2])===(y===data[i+3]))return null;
                corners.add(key(x,y));
            }
            return corners.size===4?b:null;
        };
        const deferred=[],mappedOutline=new Set();
        let polyMapped=0,uncorroborated=0;
        const polyRows=await nativeRows(()=>eda.pcb_PrimitivePolyline.getAll());
        const emitPath=(k,l,extra,data,basis)=>{
            if(!add(k,l===11?"outline":"graphic","path",data,{...extra,basis}))return;
            polyMapped++;if(l===11)mappedOutline.add(k);
        };
        for(const p of polyRows??[])try{
            const k=id(p),l=layer(p),polygon=p.getState_Polygon(),raw=singlePath(polygon.getSource()),native=straight(raw);
            if(!Number.isSafeInteger(l)||l<0)continue;
            const extra={layer:l,net:net(p),owner_id:owner(p),width:p.getState_LineWidth()};
            const records=l===11?source?.POLY.get(k)??[]:[],d=records[0],fromSource=straight(d?.path);
            if(records.length>1 || d && (
                typeof d.netName==="string"&&typeof extra.net==="string"&&d.netName!==extra.net ||
                Number.isFinite(d.width)&&Number.isFinite(extra.width)&&d.width!==extra.width))continue;
            if(native){
                if(fromSource&&!samePath(native,fromSource))continue;
                if(l===11&&!fromSource)uncorroborated++;
                emitPath(k,l,extra,native,l===11&&fromSource&&closed(native)?"source_matched_closed_straight_path":"native_straight_path");
            }else if(l===11 && Array.isArray(raw)&&raw.length===7&&raw[0]==="R"&&raw.slice(1).every(valid)&&
                raw[3]>0&&raw[4]>0&&raw[5]%90===0&&raw[6]===0&&d?.polyType==="NORMAL"&&
                d.width===extra.width&&!d.parentId&&!d.parentComponentId&&!extra.owner_id){
                const b=rectangle(fromSource),swapped=raw[5]%180!==0;
                if(b&&raw[swapped?4:3]===b[2]-b[0]&&raw[swapped?3:4]===b[3]-b[1])
                    deferred.push({k,l,extra,polygon,b,data:fromSource});
            }
        }catch(e){if(e===oversize)throw e;}
        await batchRead(deferred.slice(0,256),p=>p.polygon.getCenter(),(p,c)=>{
            if(c?.x===(p.b[0]+p.b[2])/2&&c.y===(p.b[1]+p.b[3])/2)
                emitPath(p.k,p.l,p.extra,p.data,"source_and_native_rectangle");
        });
        const missingOutline=source?[...source.POLY.keys()].filter(k=>!mappedOutline.has(k)).length:null;
        coverage.push({family:"polylines",state:polyRows===null?"unavailable":
            polyMapped!==polyRows.length||uncorroborated||missingOutline!==0?"partial":"observed",
            observed:polyRows?.length??null,mapped:polyMapped,omitted:polyRows?polyRows.length-polyMapped:null,
            source_outline_paths_not_mapped:missingOutline,native_only_outline_paths:uncorroborated});
        await pcbFamily("texts",()=>eda.pcb_PrimitiveString.getAll(),p=>{
            const l=layer(p);
            return Number.isSafeInteger(l)&&l>=0&&add(id(p),"text","point",at(p),
                {layer:l,label:p.getState_Text(),owner_id:owner(p),basis:"anchor"});
        });
    }
    const later=await canvasSource();
    if(later.header!==original.header || later.body!==original.body || !await sameActive(focus))return stale;
    if(coverage.every(r=>r.state==="unavailable" || r.family==="pins" && !r.observed))return {issue:"map_unavailable"};
    let bytes=0;
    const serialized=bucket.map(row=>{
        row.unique_id=counts.get(row.id)===1;
        const key=JSON.stringify(row);
        bytes+=key.length;
        return key;
    });
    if(bytes>7*1024*1024)return oversize;
    const items=serialized.sort().map(s=>JSON.parse(s));
    return {...meta,coverage,items,source_stable:true};
};
if(q.mode!=="geometry"){
    try{return await captureMap();}
    catch(e){return {issue:["map_too_large","map_changed"].includes(e?.issue)?e.issue:"map_unavailable"};}
}
