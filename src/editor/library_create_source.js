const created={...q.continuation?.created};
// Work exclusively on a just-created empty definition. The host owns the
// document header and default records. Never replace an existing drawing.
const readDefinition=(raw,kind,key,blank,editor=false)=>{
    ensure(typeof raw==="string" && raw.length<=2*1024*1024);
    const symbol=kind==="symbol";
    // Footprint tabs use the PCB canvas envelope. Only an independently
    // identified type-4 project tab is ever read with editor=true.
    const docType=editor && !symbol?"PCB":kind.toUpperCase();
    const {body,meta:first,head}=sourceDocument(raw.endsWith("\n")?raw:raw+"\n",key,docType,true);
    const types=symbol?["META","CANVAS","PART","ATTR","ELE_PLACEHOLDER"]:
        ["META","CANVAS","ACTIVE_LAYER","LAYER","ATTR","ELE_PLACEHOLDER","LAYER_PHYS",
            "RULE_TEMPLATE","RULE","PRIMITIVE","SILK_OPTS","D3_ATTRIBUTE","PREFERENCE","PANELIZE"];
    if(!blank)types.push(...(symbol?["RECT","PIN"]:["PAD","NET"]));
    const records=[],seen=new Set();
    let ticket=Number.isSafeInteger(first.ticket)?first.ticket:0, nested;
    // Native library reads use a pipe between records. The last complete
    // JSON object can end at EOF. Missing interior separators remain invalid.
    const lines=body.trimEnd().split("\n");
    for(const [i,line] of lines.entries()){
        let end=line.trimEnd();
        if(!end)continue;
        if(i===lines.length-1 && end.endsWith("}"))end+="|";
        ensure(end.endsWith("|"));
        const [a,b]=sourceFields(end.slice(0,-1));
        const header=sourceHeaderObject(a),data=sourceHeaderObject(b);
        const {type,id}=header;
        // A freshly allocated project symbol may have a second header
        // between its META and PART. Never merge two unrelated documents.
        if(type==="DOCHEAD"){
            ensure(!nested && records.length===1 && records[0].type==="META" &&
                data.uuid===key && data.docType===head.docType &&
                Number.isSafeInteger(header.ticket) && header.ticket>=0 &&
                header.ticket!==first.ticket && Object.keys(header).every(k=>k==="type" || k==="ticket") &&
                Object.keys(data).every(k=>["uuid","docType","client","updateTime","version","editVersion","user"].includes(k)));
            ticket=Math.max(ticket,header.ticket);
            nested=[header,data];
            continue;
        }
        ensure(records.length<4096 && types.includes(type) &&
            (nonblank(id) || Number.isSafeInteger(id)) &&
            Number.isSafeInteger(header.ticket) && header.ticket>=0 &&
            Object.keys(header).every(k=>["type","id","ticket","firstTicket"].includes(k)) &&
            (!Object.hasOwn(header,"firstTicket") || Number.isSafeInteger(header.firstTicket) &&
                header.firstTicket>=0 && header.firstTicket<=header.ticket) && !seen.has(type+":"+id));
        seen.add(type+":"+id);
        ticket=Math.max(ticket,header.ticket);
        records.push({header,data,type,id,line:end});
    }
    const one=type=>{
        const hits=records.filter(r=>r.type===type);
        ensure(hits.length<=1);
        return hits[0];
    };
    const meta=one("META"),canvas=one("CANVAS"),part=one("PART");
    if(meta)ensure(meta.data.title===q.name);
    if(canvas)ensure(canvas.data.originX===0 && canvas.data.originY===0);
    if(part)ensure(nonblank(part.id) && (!blank || !part.data.locked &&
        (part.data.title==null || part.data.title===q.name+".1") &&
        (part.data.Footprints==null || Array.isArray(part.data.Footprints) && part.data.Footprints.length===0)));
    if(blank)ensure(records.every(r=>r.type!=="ATTR" || !["Pin Name","Pin Number","Pin Type"].includes(r.data.key)));
    if(!symbol){
        // The host emits a single unnamed net when placing unconnected pads.
        const net=one("NET");
        if(net)ensure(net.id==='["NET",""]' && !net.data.differentialName &&
            !net.data.equalLengthGroupName && !net.data.isPositiveNet && !net.data.netType);
        const panel=one("PANELIZE")?.data;
        ensure(!panel || panel.on===false && panel.row===1 && panel.column===1);
        if(blank)ensure(records.filter(r=>r.type==="ATTR").every(r=>
            r.data.key==="Footprint" && !r.data.locked));
        const layers=new Map();
        for(const row of records.filter(r=>r.type==="LAYER")){
            const parts=JSON.parse(row.id);
            ensure(Array.isArray(parts) && parts.length===2 && parts[0]==="LAYER" &&
                Number.isSafeInteger(parts[1]) && !layers.has(parts[1]));
            layers.set(parts[1],row.data);
        }
        const top=layers.get(1);
        if(blank && !editor && !layers.size)ensure(!one("ACTIVE_LAYER"));
        else ensure(top?.layerType==="TOP" && top.use===true && top.locked===false &&
            (top.layerId==null || top.layerId===1));
    }
    for(const k of ["client","updateTime","version"]){
        delete head[k];
        if(nested)delete nested[1][k];
    }
    return {header:raw.split("\n",1)[0].trimEnd(),records,meta,canvas,part,ticket,
        proof:[first,head,nested,records.map(r=>r.line)]};
};

const buildDefinition=(raw,kind,key,readOnly=false,editor=false)=>{
    const doc=readDefinition(raw,kind,key,!readOnly,editor);
    // Regenerate the expected drawing from the reviewed dimensions. In
    // verification mode preserve the host's part ID, never edit this source.
    if(readOnly)doc.records=doc.records.filter(r=>!["PIN","RECT","PAD","ATTR"].includes(r.type));
    const {records}=doc, symbol=kind==="symbol";
    const encode=(h,d)=>JSON.stringify(h)+"||"+JSON.stringify(d)+"|";
    const expected=[];
    const add=(type,id,data)=>{
        ensure(!records.some(row=>row.id===id) && Number.isSafeInteger(++doc.ticket));
        const header={type,ticket:doc.ticket,id};
        const row={type,id,data,line:encode(header,data)};
        records.push(row);
        expected.push(row);
    };
    if(!doc.meta && !editor)add("META","META",{title:q.name,tags:[],source:"",...(symbol?{docType:2}:{})});
    if(!symbol && !records.some(r=>r.type==="LAYER")){
        add("LAYER",'["LAYER",1]',{layerType:"TOP",layerName:"TopLayer",use:true,show:true,locked:false,
            activeColor:"#FF0000",activateTransparency:0,inactiveColor:"#800000",inactiveTransparency:0});
        add("ACTIVE_LAYER","ACTIVE_LAYER",{layerId:1});
    }
    if(!doc.canvas){
        add("CANVAS","CANVAS",{originX:0,originY:0,...(symbol?{}:{unit:"mil"})});
        if(doc.part){
            const canvas=records.pop();
            records.splice(records.indexOf(doc.part),0,canvas);
        }
    }
    if(symbol){
        const w=q.body_width/2,h=q.body_height/2,reach=w+q.pin_length;
        const partId=doc.part?.id??"pid"+key;
        const box=[-reach,-h,reach,h];
        if(!doc.part)add("PART",partId,{BBOX:box});
        else doc.part.line=encode(doc.part.header,{...doc.part.data,BBOX:box});
        const common={partId,groupId:"",locked:false};
        add("RECT","body1",{...common,zIndex:1,dotX1:-w,dotY1:-h,dotX2:w,dotY2:h,
            rotation:0,radiusX:0,radiusY:0,strokeWidth:1,strokeStyle:"SOLID",fillStyle:"NONE"});
        q.layout.forEach((pin,i)=>{
            const parentId="pin"+(i+1),x=pin.pin_x,y=-pin.pin_y;
            const inward=x<0?1:-1,zIndex=2+i*4;
            add("PIN",parentId,{...common,zIndex,display:true,x,y,length:pin.length,
                rotation:x<0?0:180,pinShape:"NONE"});
            const attr=(n,key,value,visible,offset,align)=>add("ATTR",parentId+"a"+n,{
                ...common,zIndex:zIndex+n,parentId,key,value,keyVisible:false,valueVisible:visible,
                x:visible?x+inward*offset:null,y:visible?y:null,rotation:0,fontSize:8,align});
            attr(1,"Pin Number",pin.number,true,pin.length/2,x<0?"RIGHT_BOTTOM":"LEFT_BOTTOM");
            attr(2,"Pin Name",pin.name,true,pin.length+2,x<0?"LEFT_BOTTOM":"RIGHT_BOTTOM");
            attr(3,"Pin Type",pin.direction,false,0,"LEFT_BOTTOM");
        });
    }else{
        q.layout.forEach((pad,i)=>add("PAD","pad"+(i+1),{
            groupId:0,netName:"",layerId:1,num:pad.number,centerX:pad.pad_x,centerY:pad.pad_y,
            padAngle:0,hole:null,defaultPad:{padType:"RECT",width:pad.pad_width,height:pad.pad_height,radius:0},
            specialPad:[],padOffsetX:0,padOffsetY:0,relativeAngle:0,plated:true,padType:"NORMAL",
            locked:false,zIndex:i+1}));
    }
    const text=doc.header+"\n"+records.map(r=>r.line).join("\n");
    return {text:editor?text.slice(0,-1):text,expected,proof:doc.proof};
};

const checkSource=(raw,kind,key,expected,editor=false)=>{
    const doc=readDefinition(raw,kind,key,false,editor);
    const actual=new Map(doc.records.map(r=>[r.type+":"+r.id,r.data]));
    ensure(doc.canvas && (editor || doc.meta) && (kind!=="symbol" || doc.part));
    const fields={
        RECT:["partId","dotX1","dotY1","dotX2","dotY2","rotation","radiusX","radiusY"],
        PIN:["partId","x","y","length","rotation","display","pinShape"],
        ATTR:["partId","parentId","key","value","valueVisible"],
        PAD:["num","layerId","centerX","centerY","padAngle","padType","padOffsetX","padOffsetY","relativeAngle","plated"]
    };
    for(const row of expected){
        const data=actual.get(row.type+":"+row.id);
        ensure(data && !data.locked);
        for(const key of fields[row.type]??[]){
            // A hole angle has no meaning for a solid, centered SMD pad.
            if(row.type==="PAD" && key==="relativeAngle" && data[key]===null &&
                data.hole===null && data.padOffsetX===0 && data.padOffsetY===0)continue;
            ensure(data[key]===row.data[key]);
        }
        if(row.type==="PAD"){
            ensure(!data.netName && data.hole==null && (!data.specialPad || data.specialPad.length===0));
            for(const k of ["padType","width","height","radius"])ensure(data.defaultPad[k]===row.data.defaultPad[k]);
        }
    }
    for(const type of ["PIN","RECT","PAD","ATTR"]){
        const count=rows=>rows.filter(r=>r.type===type && (type!=="ATTR" ||
            ["Pin Name","Pin Number","Pin Type"].includes(r.data.key))).length;
        ensure(count(doc.records)===count(expected));
    }
};

const verifyAsset=async(kind,expected,sample,step)=>{
    const {raw,rows}=sample??await snapshotAsset(kind,step);
    step?.("project_source");
    checkSource(raw,kind,created[kind+"_id"],expected);
    step?.("project_geometry");
    const symbol=kind==="symbol";
    ensure(rows.length===q.layout.length);
    const ids=new Set(),byNumber=new Map();
    for(const row of rows){
        const id=symbol?row.pinId:row.padId;
        const number=symbol?row.pinNumber:row.padNumber;
        ensure(nonblank(id) && !ids.has(id) && nonblank(number) && !byNumber.has(number));
        ids.add(id);
        byNumber.set(number,row);
    }
    return q.layout.map(want=>{
        const row=byNumber.get(want.number);
        ensure(row);
        if(symbol){
            ensure(row.pinName===want.name && row.direction===want.direction &&
                row.x===want.pin_x && row.y===want.pin_y && row.rotation===want.pin_rotation &&
                row.length===want.length && row.side===(want.pin_x<0?"left":"right"));
            return {number:row.pinNumber,name:row.pinName,direction:row.direction,
                pin_x:row.x,pin_y:row.y,pin_rotation:row.rotation,length:row.length};
        }
        ensure(row.shape==="RECT" && row.type==="NORMAL" && equal(row.layerIds,[1]) &&
            row.rotation===0 && !row.holeType && !row.holeDiameter && !row.slotSize &&
            row.x===want.pad_x && row.y===want.pad_y &&
            row.width===want.pad_width && row.height===want.pad_height);
        return {pad_x:row.x,pad_y:row.y,pad_width:row.width,pad_height:row.height};
    });
};

// Only a previous local operation may supply these IDs. Every completed
// definition is checked as a source document and through the geometry getters.
// An unacknowledged write is never attempted again, even on a blank drawing.
const checkpoint=async (list,step)=>{
    const c=q.continuation, ids=Object.values(created);
    ensure(nonblank(q.continue_plan_id) && c && list.digest===q.inventory_sha256 &&
        ids.length>=1 && ids.length<=3 && ids.every(assetId) && new Set(ids).size===ids.length &&
        ["symbol_id","footprint_id","device_id"].every((k,i)=>Object.hasOwn(created,k)===(i<ids.length)));
    const current=c.phase;
    ensure(c.pending_source===(current==="inspect_symbol"?"symbol":current==="inspect_footprint"?"footprint":null));
    ensure(ids.length===1?["inspect_symbol","verify_symbol"].includes(current):
        ids.length===2?["inspect_footprint","verify_symbol","verify_footprint"].includes(current):
            ["verify_symbol","verify_footprint","verify_device"].includes(current));
    const proof=[uuid,q.tab,q.continue_plan_id,c],expected={};
    let blank;
    for(const kind of ["symbol","footprint"]){
        const key=created[kind+"_id"];
        if(!key)continue;
        step?.("continuation");
        const row=list.added[kind];
        ensure(row?.uuid===key && assetOwner(row.libraryUuid,kind) && row.name===q.name);
        proof.push([kind,key,row.libraryUuid,row.name]);
        if(c.pending_source===kind){
            const {raw,asset}=await readAsset(kind,step);
            step?.("blank_template");
            const doc=buildDefinition(raw,kind,key);
            blank=await libraryHash(doc.proof);
            proof.push([blank,asset.libraryUuid,asset.type,asset.subPartNames]);
        }else{
            const sample=await snapshotAsset(kind,step);
            expected[kind]=buildDefinition(sample.raw,kind,key,true).expected;
            await verifyAsset(kind,expected[kind],sample,step);
            proof.push(sample.proof);
        }
    }
    if(created.device_id){
        step?.("device_association");
        const row=list.added.device;
        await checkDevice(row,q.designator,q.supplier_part);
        proof.push([row.uuid,row.libraryUuid,row.name,row.symbol,row.footprint,row.otherProperty,row.supplierId]);
    }
    step?.("continuation");
    return {expected,blank,digest:await libraryHash(proof)};
};
