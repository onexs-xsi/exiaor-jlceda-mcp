// Only these selectors leave the host for a DRC archive. Raw object names,
// explanations, nested property maps and the native global index stay private.
const archiveText=v=>typeof v==="string" && v.length>0 && v.length<=256 && v===v.trim() &&
    !/[\u0000-\u001f\u007f\ud800-\udfff]/u.test(v) && !/^(?:[a-z]:[\\/]|[\\/]{2}|file:|data:|https?:\/\/)/i.test(v)?v:null;
const archiveNet=v=>v===""?"":archiveText(v);
// Resolve native sheet selectors to a stable page UUID, rejecting collisions
// between names and identifiers. Only the guarded parent schematic is indexed.
const archiveSheets=async()=>{
    try{
        const pages=await eda.dmt_Schematic.getAllSchematicPagesInfo();
        if(!Array.isArray(pages)||pages.length>32768)return null;
        const map=new Map(),ids=new Set();
        for(const p of pages){
            if(!p || typeof p.parentSchematicUuid!=="string")return null;
            if(p.parentSchematicUuid!==page.parentSchematicUuid)continue;
            const id=archiveText(p.uuid),name=archiveText(p.name);
            if(!id||!name||ids.has(id))return null;
            ids.add(id);
            for(const key of [id,name])map.set(key,!map.has(key)||map.get(key)===id?id:null);
        }
        return ids.has(page.uuid)?map:null;
    }catch{return null;}
};
const archiveSchematicRow=(g,firstSheets,lastSheets)=>{
    const list=Array.isArray(g.primitives)?g.primitives:[],objects=[];
    let complete=list.length>0 && list.length<=64;
    for(const p of list.slice(0,64)){
        const id=archiveText(p?.primitiveId),sheet=archiveText(p?.sheet);
        if(!id){complete=false;continue;}
        const first=firstSheets?.get(sheet),last=lastSheets?.get(sheet);
        const bound=first && first===last?first:null;
        if(!bound)complete=false;
        objects.push({id,sheet:bound??sheet,object_type:null,net:null,verified:bound!==null});
    }
    // Unknown native group shapes may include additional affected objects.
    // Keep the visible selectors for searching but never use them as a complete identity.
    if(Object.keys(g).some(k=>!["type","rule","net","primitives"].includes(k)))complete=false;
    return {rule:archiveText(g.rule),native_type:archiveText(g.type),net:archiveNet(g.net),objects,
        objects_complete:complete};
};
const archiveObjectTypes=new WeakMap();
const archivePcbRow=v=>{
    const objects=[],a=archiveText(v.obj1),b=archiveText(v.obj2);
    for(const [id,nativeType] of [[a,v.obj1Type],[b,v.obj2Type]]){
        if(!id)continue;
        const o={id,sheet:null,object_type:null,net:null,verified:false};
        if(nativeType!=null)archiveObjectTypes.set(o,archiveText(nativeType)?.toUpperCase()??"");
        objects.push(o);
    }
    return {rule:archiveText(v.ruleName),native_type:archiveText(v.errorType),net:null,objects,
        objects_complete:!!a&&(v.obj2==null||!!b) && !(v.obj2Type!=null&&!b)};
};
// PCB obj1/obj2 are documented as object labels. Accept them as IDs only
// when a unique, non-derived spatial source primitive has that exact ID.
const archiveBindPcbObjects=(raw,rows)=>{
    const refs=new Map();
    const eligible=new Set();
    for(const row of rows){
        if(row.objects_complete)eligible.add(row);
        row.objects_complete=false;
        for(const o of row.objects)refs.set(o.id,null);
    }
    if(!refs.size)return;
    const spatial=new Set(["LINE","ARC","CARC","VIA","PAD","POLY","POUR","COMPONENT","STRING","FILL","REGION"]);
    const seen=new Set();
    try{
        const {body}=sourceDocument(raw,pcb.uuid,"PCB",true);
        let at=0,n=0;
        while(at<body.length){
            const next=body.indexOf("\n",at);
            let line=body.slice(at,next<0?undefined:next).trimEnd();
            at=next<0?body.length:next+1;
            if(!line)continue;
            if(++n>300000)return;
            if(line.endsWith("|"))line=line.slice(0,-1);
            else if(next>=0)return;
            const [h,b]=sourceFields(line),head=sourceHeaderObject(h);
            if(head.type==="DOCHEAD"||typeof head.type!=="string")return;
            if(!refs.has(head.id))continue;
            if(seen.has(head.id)){refs.set(head.id,null);continue;}
            seen.add(head.id);
            if(!spatial.has(head.type))continue;
            const data=sourceHeaderObject(b);
            if(data.parentId || data.parentComponentId)continue;
            refs.set(head.id,{object_type:head.type,net:archiveNet(data.netName),verified:true});
        }
    }catch{return;}
    for(const row of rows){
        row.objects_complete=eligible.has(row);
        for(const o of row.objects){
            const found=refs.get(o.id);
            if(found && (!archiveObjectTypes.has(o)||archiveObjectTypes.get(o)===found.object_type))
                Object.assign(o,found);
            else row.objects_complete=false;
        }
    }
};
