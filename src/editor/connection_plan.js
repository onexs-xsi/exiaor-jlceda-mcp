// Page-local circuit census shared with the single connect_pins edit.
const partApi=eda.sch_PrimitiveComponent;
const selectedPins=new Set(query.connections.flatMap(d=>[d.from,d.to].map(t=>JSON.stringify([t.component_id,t.pin_id]))));
const parts={
    getAll:(...args)=>partApi.getAll(...args),
    get:id=>partApi.get?.(id),
    getAllPinsByPrimitiveId:async id=>{
        const pins=await partApi.getAllPinsByPrimitiveId(id);
        if(!Array.isArray(pins)||pins.some(p=>selectedPins.has(JSON.stringify([id,p?.primitiveId])) && !(
            connectionText(p?.pinNumber) || Number.isSafeInteger(p?.pinNumber)&&p.pinNumber>=0)))return null;
        return pins;
    }
};
return readPage(async()=>{
    const here=async()=>{
        const doc=await active();
        if(doc?.uuid!==page.uuid || doc.tabId!==current.tabId || doc.documentType!==1 || doc.parentProjectUuid!==uuid)return false;
        const p=await eda.dmt_Schematic.getCurrentSchematicPageInfo();
        return p?.uuid===page.uuid && p.parentSchematicUuid===page.parentSchematicUuid;
    };
    const read=async()=>{
        if(!await here())throw Error("page_changed");
        const source=await eda.sys_FileManager.getDocumentSource();
        if(typeof source!=="string" || !source.length)throw Error("connections_unavailable");
        if(source.length>8*1024*1024)throw Error("connections_size");
        sourceDocument(source,page.uuid,"SCH_PAGE");
        return source;
    };
    const observe=async source=>{
        const edits=query.connections, ids=query.completed_ids, evidence=pageEvidence(source);
        if(!Array.isArray(edits)||!edits.length||edits.length>16||!Array.isArray(ids)||ids.length>edits.length ||
            !evidence || !await connectionScope() || typeof eda.sch_PrimitiveWire?.create!=="function")
            throw Error("connections_unavailable");
        const scene=await connectionScene(source,{kind:"connect_pins"});
        if(!scene || !evidence.matchesComponents(await parts.getAll(undefined,false)))throw Error("connections_unavailable");
        const prefix=new Set(ids),unsupportedChild=new Set(),relevance=new Set();
        if(prefix.size){
            const records=drawingRecords(source);
            if(!records)throw Error("connections_unavailable");
            for(const {type,data} of records.rows){
                const id=data.parentId;
                if(!prefix.has(id) || type==="LINE" && data.lineGroup===id || type==="ATTR" && data.key==="NET")continue;
                if(type==="ATTR" && data.key==="Relevance" && data.value==="[]" && !relevance.has(id))relevance.add(id);
                else unsupportedChild.add(id);
            }
        }
        const spans=scene.wires.reduce((n,w)=>n+w.segments.length,0);
        const legs=edits.reduce((n,d)=>n+(d.first_axis?2:1+(d.via?.length??0)),0);
        if((spans+scene.pins.length+scene.markers.length)*legs>1500000)throw Error("connections_size");
        const steps=[],paths=[];
        for(const [i,d] of edits.entries()){
            const id=ids[i]??null, row={index:i,net:d.net,bound_id:id,status:id===null?"pending":"bound",reason:null};
            const block=reason=>{row.status="blocked";row.reason=reason;};
            const named=scene.wires.filter(w=>w.net.trim().toUpperCase()===d.net.toUpperCase());
            const bound=id===null?null:scene.wires.find(w=>w.id===id);
            const diagnostic={},proposal=projectTerminals(d,scene,id,diagnostic);
            let segments=null;
            if(!proposal)block(diagnostic.marker?"net_marker_present":
                named.some(w=>w.id!==id)?"net_already_observed":"pin_or_path_unverified");
            else{
                segments=drawingPath(proposal.wire.points);
                row.before=proposal;
                if(id!==null && (!bound || bound.net!==d.net || !bound.label || unsupportedChild.has(id) ||
                    !drawingEqual(bound.segments,wireKey(segments))))block("bound_wire_mismatch");
                else if(scene.wires.some(w=>w.id!==id && connectionCross(w.segments,segments)))block("existing_wire_contact");
                else if(wireSourceIssue(evidence,segments,id,d.net))block("source_path_unverified");
            }
            steps.push(row);
            paths.push(segments);
        }
        for(let i=0;i<paths.length;i++)for(let j=i+1;j<paths.length;j++){
            if(!paths[i]||!paths[j]||!connectionCross(paths[i],paths[j]))continue;
            for(const [a,b] of [[i,j],[j,i]]){
                const row=steps[a];
                row.status="blocked";
                row.reason??="requested_paths_touch";
                (row.conflicts_with??=[]).push(b);
            }
        }
        return steps;
    };
    try{
        const first=await read(), a=await observe(first), second=await read();
        if(!samePageSource(first,second))return {issue:"page_changed"};
        const b=await observe(second), last=await read();
        if(!samePageSource(second,last)||!drawingEqual(a,b)||!await here()||!await connectionScope())
            return {issue:"connections_changed"};
        return {steps:b,source:last,tab_id:current.tabId};
    }catch(e){
        return {issue:["page_changed","connections_size"].includes(e?.message)?e.message:"connections_unavailable"};
    }
});
