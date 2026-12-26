// Component-pad getters describe the placed instance. PAD_NET addresses a
// footprint-local primitive. Do not derive either ID by stripping a prefix.
return readPcb(async () => {
    const stop = issue => {throw Object.assign(new Error(), {padLinkIssue:issue});};
    const bounded = (n, max) => {if (n > max) stop("pad_links_size");};
    const list = (value, max) => {
        if (!Array.isArray(value)) stop("pad_links_unavailable");
        bounded(value.length,max);
        return value;
    };
    const string = value => {
        if (typeof value !== "string") return null;
        bounded(value.length,2048);
        return value;
    };
    const id = value => string(value)?.trim() ? value : null;
    const number = value => typeof value === "string" ? string(value) :
        Number.isSafeInteger(value) && value >= 0 ? String(value) : null;
    const sort = a => a.sort((x,y) => x < y ? -1 : x > y ? 1 : 0);
    const digest=pcbObservationDigest;
    const snapshot=()=>pcbObservationSource(stop,"pad_links_unavailable","pad_links_size");
    const round = hole => Array.isArray(hole) && hole[0]==="ROUND" &&
        (hole.length===2 || (hole.length===3 && hole[1]===hole[2])) &&
        Number.isFinite(hole[1]) && hole[1]>0 ? hole[1] : null;
    const unplatedRound = (plated,layer,hole,diameter) => plated === true || hole === null ? false :
        plated===false && layer===12 && diameter!==null ? true : null;

    try {
        const firstSource=await snapshot(), sourcePads=[], components=new Map(), mapping=[],directVias=new Set();
        const index=pcbPadTerminalIndex();
        const lines=pcbRows(firstSource.body || " ");
        if (!lines && firstSource.body.trim()) stop("pad_links_unavailable");
        bounded(lines?.length??0,120000);
        for (const raw of lines??[]) {
            const line=raw.trimEnd();
            if (!line) continue;
            const r=pcbRecord(line);
            if (!r || r.header.type==="DOCHEAD") stop("pad_links_unavailable");
            if (!["COMPONENT","PAD","PAD_NET","VIA"].includes(r.header.type)) continue;
            bounded(1+mapping.length+sourcePads.length+components.size+directVias.size,30000);
            const [header,body]=sourceFields(line.slice(0,-1));
            const h=sourceHeaderObject(header);
            if(h.type==="VIA"){directVias.add(id(h.id));continue;}
            if (h.type==="COMPONENT") {
                const cid=id(h.id);
                components.set(cid,(components.get(cid)??0)+1);
                continue;
            }
            const d=sourceHeaderObject(body);
            if (h.type==="PAD") {
                const hole=d.hole;
                const diameter=hole?.holeType==="ROUND" && Number.isFinite(hole.width) &&
                    hole.width>0 && hole.width===hole.height ? hole.width : null;
                sourcePads.push({source_local_id:id(h.id), source_number:number(d.num),source_net:string(d.netName),
                    direct:[d.parentId,d.parentComponentId].every(v=>v==null || v===""),
                    unplated_round_hole:unplatedRound(d.plated,d.layerId,hole,diameter),
                    hole_diameter_mil:diameter});
                continue;
            }
            const m=pcbPadMapping(h.id,d);
            Object.values(m).forEach(string);
            index.add(m);mapping.push(m);
        }
        if (!await sameTab()) stop("pcb_changed");
        const parts=list(await eda.pcb_PrimitiveComponent.getAll(),2048);
        if (!await sameTab()) stop("pcb_changed");
        const viaGetters=list(await eda.pcb_PrimitiveVia.getAll(),30000);
        const vias=viaGetters.map(v=>({id:id(v.getState_PrimitiveId()),net:string(v.getState_Net())}));
        for(const v of vias)index.register(v.id,null,null);
        const viaSummaries=new Map(),cursors=new Set();
        let seen=0,cursor,expected;
        if(vias.length)do{
            if(!await sameTab())stop("pcb_changed");
            const batch=await eda.pcb_Primitive.findPrimitives({types:["Via"],limit:200,...(cursor?{cursor}:{})});
            const entries=list(batch?.items,200);seen+=entries.length;bounded(seen,30000);
            if(typeof batch.hasMore!=="boolean" || batch.total!=null && (!Number.isSafeInteger(batch.total)||
                batch.total<0 || expected!==undefined&&expected!==batch.total))stop("pad_links_unavailable");
            if(batch.total!=null)expected=batch.total;
            for(const s of entries){
                const i=id(s?.primitiveId);
                if(i===null||s.type!=="Via")stop("pad_links_unavailable");
                const value={owner:id(s.componentId),net:string(s.net),layer:s.layerId};
                if(!viaSummaries.has(i))viaSummaries.set(i,[]);
                viaSummaries.get(i).push(value);
            }
            cursor=batch.hasMore?id(batch.nextCursor):null;
            if(batch.hasMore&&(!entries.length||!cursor||cursors.has(cursor)))stop("pad_links_unavailable");
            if(cursor)cursors.add(cursor);
        }while(cursor);
        if(expected!==undefined&&expected!==seen)stop("pad_links_unavailable");
        const native=[],owners=new Map();
        for (let i=0;i<parts.length;i+=8) {
            if (!await sameTab()) stop("pcb_changed");
            const batch=await Promise.all(parts.slice(i,i+8).map(async part=>{
                const owner=id(part.getState_PrimitiveId()),designator=string(part.getState_Designator());
                if (owner===null || owners.has(owner)) stop("pad_links_unavailable");
                owners.set(owner,designator);
                const pins=list(await part.getAllPins(),30000);
                return {owner,designator,pins};
            }));
            for (const {owner,designator,pins} of batch) {
                bounded(native.length+pins.length,30000);
                for (const p of pins) {
                    const pad=id(p.getState_PrimitiveId()),num=number(p.getState_PadNumber());
                    const parent=id(p.getState_ParentComponentPrimitiveId()),net=string(p.getState_Net());
                    const hole=p.getState_Hole(),diameter=round(hole);
                    const row={component_id:owner,designator,id:pad,native_parent_id:parent,native_number:num,
                        native_net:net,unplated_round_hole:unplatedRound(p.getState_Metallization(),p.getState_Layer(),hole,diameter),
                        hole_diameter_mil:diameter};
                    native.push(row);
                    index.register(pad,owner,num);
                }
            }
        }
        const after=await snapshot();
        if (firstSource.head!==after.head || firstSource.body!==after.body) stop("pad_links_changed");

        const consumed=new Set(),directPads=new Set(sourcePads.filter(p=>p.direct).map(p=>p.source_local_id));
        let padMatches=0,viaMatches=0;
        const rows=[],ownersWithPads=new Set(native.map(r=>r.component_id));
        const mappedCounts=new Map();
        for (const m of mapping) mappedCounts.set(m.component_id,(mappedCounts.get(m.component_id)??0)+1);
        for (const cid of new Set([...owners.keys(),...components.keys()])) {
            if (ownersWithPads.has(cid)) continue;
            const hasNative=owners.has(cid),records=components.get(cid)??0;
            rows.push({kind:"component_without_native_pads",component_id:cid,designator:owners.get(cid)??null,
                id:null,source_local_id:null,source_number:null,source_net:null,native_number:null,native_net:null,
                native_component_observed:hasNative,source_component_records:records,source_mapping_count:mappedCounts.get(cid)??0,
                status:!hasNative?"source_component_not_in_getter_list":records===1?"native_pad_list_empty":
                    "source_component_missing_or_ambiguous"});
        }
        for (const n of native) {
            const owner=n.component_id;
            let status,m=null;
            if (n.native_parent_id===null) status="native_parent_unknown";
            else if (n.native_parent_id!==owner) status="native_parent_conflict";
            else if (components.get(owner)!==1) status="source_component_missing_or_ambiguous";
            else if(directPads.has(n.id)||directVias.has(n.id))status="direct_source_id_conflict";
            else {
                const link=index.resolve(n.id,owner,n.native_number,n.native_net);
                m=link.row;status=link.status;
            }
            if(m)consumed.add(m);
            if(status==="owner_id_number_net_agree")padMatches++;
            rows.push({...n,kind:"component_pad",status,source_local_id:m?.source_local_id??null,
                source_number:m?.source_number??null,source_net:m?.source_net??null,
                native_same_number:index.nativeNumberCount(owner,n.native_number),
                source_same_number:index.sourceNumberCount(owner,n.native_number)});
        }
        for(const v of vias){
            const summaries=viaSummaries.get(v.id)??[];
            if(!index.sourceRows(v.id).length&&!summaries.some(s=>s.owner!==null))continue;
            const s=summaries.length===1?summaries[0]:null;
            const link=index.resolve(v.id,null,null,v.net,true),m=link.row;
            const owner=m?.component_id??s?.owner??null;
            const status=directVias.has(v.id)||directPads.has(v.id)?"direct_source_id_conflict":
                !s||s.layer!==12||s.owner===null?"via_summary_unverified":
                m&&s.owner!==owner?"native_parent_conflict":
                !owners.has(owner)||components.get(owner)!==1?"source_component_missing_or_ambiguous":
                s.net!==v.net?"net_conflict":link.status;
            if(m && s?.owner===owner && s.layer===12 && !directVias.has(v.id) && !directPads.has(v.id) && components.get(owner)===1 && owners.has(owner))
                consumed.add(m);
            if(status==="component_via_id_net_agree")viaMatches++;
            rows.push({kind:"component_via",status,id:v.id,component_id:owner,native_parent_id:s?.owner??null,
                summary_layer:s?.layer??null,summary_net:s?.net??null,
                designator:owners.get(owner)??null,source_local_id:m?.source_local_id??null,
                source_number:m?.source_number??null,source_net:m?.source_net??null,native_number:null,native_net:v.net});
        }
        for (const m of mapping) if (!consumed.has(m)) {
            const full=index.full(m);
            const status=!full?"source_identity_incomplete":
                !owners.has(m.component_id)||components.get(m.component_id)!==1?"source_component_missing_or_ambiguous":
                index.sourceRows(full).length!==1?"source_instance_id_ambiguous":!index.nativeCount(full)?"no_native_instance_id_match":
                index.nativeCount(full)>1?"native_id_missing_or_ambiguous":"source_mapping_unresolved";
            rows.push({...m,kind:"source_mapping",id:null,designator:owners.get(m.component_id)??null,
                native_number:null,native_net:null,status});
        }
        for (const p of sourcePads) {
            rows.push({...p,kind:"source_pad",id:null,component_id:null,designator:null,native_number:null,native_net:null,
                status:p.direct?"board_pad_source_only":"source_pad_owner_unverified"});
        }
        // Sort by the complete projection so repeated numbers and indistinguishable rows are stable.
        let length=0;
        const ordered=sort(rows.map(r=>{
            const text=JSON.stringify(r);
            length+=text.length+1;
            bounded(length,8*1024*1024);
            return text;
        }));
        const viaIds=new Set(vias.map(v=>v.id));
        const coverage={native_components:parts.length,source_components:[...components.values()].reduce((a,b)=>a+b,0),
            native_component_pads:native.length,source_mappings:mapping.length,source_pads:sourcePads.length,
            native_components_with_empty_pad_lists:owners.size-ownersWithPads.size,
            native_vias:vias.length,via_spatial_summaries:seen,matched_component_pads:padMatches,matched_component_vias:viaMatches,
            direct_via_source_ids:directVias.size,via_summary_ids_without_getter:[...viaSummaries.keys()].filter(k=>!viaIds.has(k)).length,
            via_getters_without_unique_summary:vias.filter(v=>viaSummaries.get(v.id)?.length!==1).length,
            exact_id_pairs:consumed.size,unmatched_source_mappings:mapping.length-consumed.size,
            component_inventory_agrees:components.size===owners.size &&
                [...owners.keys()].every(owner=>components.get(owner)===1)};
        const fingerprint=await digest(JSON.stringify(["pcb-pad-links-v3",uuid,pcb.uuid,first.tabId,pcbObservationFilters(q),
            firstSource.head,await digest(firstSource.body),coverage,await digest(ordered.join("\n"))]));
        if (q.expected_snapshot!=null && q.expected_snapshot!==fingerprint) stop("pad_links_changed");
        const matches=ordered.map(s=>JSON.parse(s)).filter(r=>
            (q.component_id==null || r.component_id===q.component_id) &&
            (q.id==null || r.id===q.id || r.source_local_id===q.id) &&
            (q.designator==null || r.designator===q.designator) &&
            (q.net==null || r.native_net===q.net || r.source_net===q.net));
        return {view:"pad_links",snapshot_id:fingerprint,coverage,geometry_unit:"mil",electrical_verified:false,
            scope:"Component pad and via getters compared with PCB PAD_NET by full instance ID (owner + local ID), number and net. For a component via the source number repeats its local ID; the native owner comes from its Via spatial summary. No routed connectivity or native netlist check.",
            ...page(matches)};
    } catch (error) {return {issue:error?.padLinkIssue??"pad_links_unavailable"};}
});
