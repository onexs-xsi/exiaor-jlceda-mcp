return readPcb(async()=>{
    const stop=issue=>{throw Object.assign(new Error(),{observationIssue:issue});};
    const invalid=()=>stop("pcb_observation_unavailable");
    const size=()=>stop("pcb_observation_size");
    const bound=(n,max)=>{if (n>max) size();};
    const text=v=>typeof v==="string" && v.length<=512 && !/[\u0000-\u001f\u007f]/.test(v) && !/^data:/i.test(v)?v:null;
    const object=v=>v!=null && typeof v==="object" && !Array.isArray(v);
    const order=(a,b)=>a<b?-1:a>b?1:0;
    const snapshot=()=>pcbObservationSource(stop,"pcb_observation_unavailable","pcb_observation_size");
    const records=(body,types,visit)=>{
        if (!body.trim()) return;
        const rows=pcbRows(body);
        if (!rows) invalid();
        bound(rows.length,120000);
        for (const line of rows) {
            if (!line.trim()) continue;
            const r=pcbRecord(line.trimEnd());
            if (!r || r.header.type==="DOCHEAD") invalid();
            if (!types.includes(r.header.type)) continue;
            const [h,d]=sourceFields(line.trimEnd().slice(0,-1));
            visit(sourceHeaderObject(h),sourceHeaderObject(d));
        }
    };
    const netlist=async()=>{
        const raw=await eda.pcb_Net.getNetlist("PADS");
        const {rows,signals,terminals,opaque,empty,revision_input}=parseBoardPads(raw,stop);
        const filtered=rows.filter(r=>(q.net==null || r.net===q.net) &&
            (q.designator==null || r.designator===q.designator));
        return {result:page(filtered),signature:await pcbObservationDigest(revision_input),coverage:{signals,declared_terminals:terminals,
            empty_signals:empty,opaque_terminals:opaque},extra:{format:"PADS",embedded_pcb_id:null,
            scope:"Native logical signal declarations observed between active PCB source reads. The PADS stream does not identify its source board. Ambiguous terminal tokens remain unsplit. No routed-copper or continuity check."}};
    };

    const netObjects=async body=>{
        const net=q.net,api=eda.pcb_Net;
        if (typeof net!=="string" || !net.trim()) invalid();
        const names=await api.getAllNetsName();
        if (!Array.isArray(names) || names.some(n=>typeof n!=="string") || new Set(names).size!==names.length) invalid();
        if (!names.includes(net)) stop("pcb_net_not_observed");
        if (!await sameTab()) stop("pcb_changed");
        const [objects,info,length]=await Promise.all([api.getAllPrimitivesByNet(net),api.getNet(net),api.getNetLength(net)]);
        if (!Array.isArray(objects)) invalid();
        bound(objects.length,30000);
        const types={LINE:"Line",ARC:"Arc",CARC:"Arc",VIA:"Via",PAD:"Pad",POUR:"Pour",POLY:"Polyline",
            FILL:"Fill",REGION:"Region"},source=[],native=[],nativeCount=new Map(),sourceByKey=new Map();
        const key=(type,id)=>JSON.stringify([type,id]);
        const layer=v=>Number.isSafeInteger(v) && v>=0?v:null;
        const assignment=v=>v===null || v===""?"unassigned":text(v)!==null?"named":"unknown";
        records(body,Object.keys(types),(h,d)=>{
            bound(source.length+1,50000);
            const id=text(h.id),type=types[h.type];
            const s={id,type,source_record:h.type,source_net:text(d.netName),source_assignment:assignment(d.netName),
                source_layer:layer(d.layerId),source_parent:text(d.parentId)||text(d.parentComponentId)||null};
            source.push(s);
            if (id) {const k=key(type,id);if (!sourceByKey.has(k)) sourceByKey.set(k,[]);sourceByKey.get(k).push(s);}
        });
        for (const p of objects) {
            const type=text(p?.getState_PrimitiveType?.()),id=text(p?.getState_PrimitiveId?.()),assigned=p?.getState_Net?.();
            const n={id,type,native_net:text(assigned),native_assignment:assignment(assigned),native_layer:layer(p?.getState_Layer?.()),
                native_parent:text(p?.getState_ParentComponentPrimitiveId?.())||null};
            native.push(n);
            if (id && type) {const k=key(type,id);nativeCount.set(k,(nativeCount.get(k)??0)+1);}
        }
        const rows=[],consumed=new Set();
        for (const n of native) {
            const k=key(n.type,n.id),s=sourceByKey.get(k)??[],single=n.id && n.type && nativeCount.get(k)===1 &&
                s.length===1 && !n.native_parent && !s[0].source_parent?s[0]:null;
            let evidence;
            if (single) {
                consumed.add(single);
                evidence=single.source_assignment==="unknown" || n.native_assignment==="unknown"?"net_unavailable":
                    single.source_net!==net || n.native_net!==net?"net_conflict":
                    single.source_layer!=null && n.native_layer!=null && single.source_layer!==n.native_layer?"layer_conflict":"id_type_net_agree";
            } else if (n.native_assignment!=="unknown" && n.native_net!==net) evidence="native_net_conflict";
            else evidence=!n.id || !n.type || (nativeCount.get(k)??0)>1 || s.length>1?"identity_ambiguous":"native_query_only";
            rows.push({...n,...(single??{}),kind:"native_primitive",evidence});
        }
        for (const s of source) if (s.source_net===net && !consumed.has(s))
            rows.push({...s,kind:"source_primitive",evidence:"source_only"});
        const usableLength=x=>Number.isFinite(x) && x>=0?x:null;
        const direct=usableLength(length),inInfo=info?.net===net?usableLength(info.length):null;
        const length_status=info!=null && info.net!==net?"net_identity_conflict":
            direct===null || inInfo===null?"incomplete":direct===inInfo?"native_values_agree":"native_values_conflict";
        const length_measurement={direct,net_info:inInfo,status:length_status,unit:"native_unspecified"};
        let bytes=0;
        const sorted=rows.map(r=>{const line=JSON.stringify(r);bytes+=line.length;bound(bytes,8*1024*1024);return line;}).sort(order);
        const result=page(sorted.map(s=>JSON.parse(s)).filter(r=>(q.id==null || r.id===q.id) &&
            (q.layer==null || r.native_layer===q.layer || r.source_layer===q.layer)));
        return {result,signature:await pcbObservationDigest(JSON.stringify([net,length_measurement,sorted])),
            coverage:{native_results:native.length,supported_source_records:source.length,matched_id_pairs:consumed.size,
                source_rows_on_net:source.filter(s=>s.source_net===net).length},extra:{net,length_measurement,
            supported_source_types:Object.keys(types),scope:"One named net. Native lookup and supported source assignments may disagree. Footprint-local pads and derived fills may lack direct board records. Native length values do not establish an electrical path or routing completeness."}};
    };

    const sampleContext=context=>{
        if (!object(context)) return {context_status:"unavailable",context_values:[],omitted_branches:null};
        const values=[];let omitted=0,nodes=0;
        const walk=(v,path)=>{
            bound(++nodes,12000);
            if (path.length>8 || values.length>=32) {omitted++;return;}
            if (typeof v==="boolean" || v===null || Number.isFinite(v) || text(v)!==null) {
                values.push({path,value:v});return;
            }
            if (Array.isArray(v) || object(v)) {
                for (const [k,child] of Object.entries(v)) {
                    if (text(k)===null || /^data$/i.test(k)) {omitted++;continue;}
                    walk(child,[...path,k]);
                }
            } else omitted++;
        };
        walk(context,[]);
        return {context_status:omitted?"partial":"observed",context_values:values,omitted_branches:omitted};
    };
    const rules=body=>{
        const rows=[],coverage={templates:0,definitions:0,selectors:0,unresolved_selectors:0};
        const add=row=>{bound(rows.length+1,30000);rows.push(row);};
        records(body,["RULE_TEMPLATE","RULE","RULE_SELECTOR"],(h,d)=>{
            const id=text(h.id)??(Array.isArray(h.id)?text(JSON.stringify(h.id)):null);
            if (h.type==="RULE_TEMPLATE") {coverage.templates++;add({kind:"template",id,name:text(d.name)});return;}
            if (h.type==="RULE") {
                coverage.definitions++;const state=Number.isSafeInteger(d.ruleState)?d.ruleState:null;
                add({kind:"definition",id,rule_type:text(d.ruleType),rule_name:text(d.ruleName),native_state:state,
                    state:({0:"normal",1:"default",2:"disabled"})[state]??"unknown",...sampleContext(d.ruleContext)});
                return;
            }
            coverage.selectors++;
            let key=h.id;
            if (typeof key==="string") {try {key=JSON.parse(key);} catch {key=null;}}
            const addressed=Array.isArray(key) && key.length===2 && key[0]==="RULE_SELECTOR"?key[1]:null;
            const conflict=d.ruleSelect!=null && addressed!=null && JSON.stringify(d.ruleSelect)!==JSON.stringify(addressed);
            const target=conflict?null:(d.ruleSelect??addressed);
            const simple=Array.isArray(target) && target.length===2 && text(target[0])!==null &&
                (text(target[1])!==null || Number.isSafeInteger(target[1]));
            if (!simple) coverage.unresolved_selectors++;
            const base={kind:"selector",id,selector_status:conflict?"conflicting":simple?"explicit":"unresolved",
                selector_type:simple?target[0]:null,selector_value:simple?target[1]:null,
                net:simple && target[0]==="NET" && typeof target[1]==="string"?target[1]:null,
                rule_order:Number.isSafeInteger(d.ruleOrder)?d.ruleOrder:null};
            const entries=object(d.ruleKeyValue)?Object.entries(d.ruleKeyValue):null;
            if (!entries?.length) {add({...base,assignment:entries?"empty":"unknown",rule_type:null,rule_name:null});return;}
            for (const [type,ref] of entries) {
                const direct=text(ref),paired=Array.isArray(ref) && ref.length===2?text(ref[0]):null;
                add({...base,rule_type:text(type),rule_name:direct??paired,
                    assignment:direct!==null?"named":paired!==null?"named_with_native_options":"unresolved"});
            }
        });
        const result=page(rows.filter(r=>(q.id==null || r.id===q.id) && (q.net==null || r.net===q.net) &&
            (q.rule_type==null || r.rule_type===q.rule_type) && (q.rule_name==null || r.rule_name===q.rule_name)));
        return {result,signature:"source_records",coverage,extra:{value_units:"native_unspecified",
            scope:"Current PCB source rule definitions and explicit assignments in source order. Context samples are bounded; selector inheritance, effective units and compliance are unevaluated."}};
    };

    const componentBounds=async body=>{
        const source=new Map();
        records(body,["COMPONENT"],h=>{const id=text(h.id);source.set(id,(source.get(id)??0)+1);});
        const parts=await eda.pcb_PrimitiveComponent.getAll();
        if (!Array.isArray(parts)) invalid();
        bound(parts.length,10000);
        const ids=new Set(),all=[];
        for (const part of parts) {
            const id=text(part.getState_PrimitiveId()),layer=part.getState_Layer();
            if (!id || ids.has(id) || ![1,2].includes(layer) || part.getState_PrimitiveType()!=="Component") invalid();
            ids.add(id);
            const fp=part.getState_Footprint(),count=source.get(id)??0;
            all.push({id,layer,designator:text(part.getState_Designator()),footprint_id:text(fp?.uuid),footprint_name:text(fp?.name),
                source_component:count===1?"present":count===0?"missing":"duplicate"});
        }
        all.sort((a,b)=>order(a.id,b.id));
        const signature=await pcbObservationDigest(JSON.stringify(all));
        const result=page(all.filter(r=>(q.id==null || r.id===q.id) && (q.layer==null || r.layer===q.layer) &&
            (q.designator==null || r.designator===q.designator)));
        for (let i=0;i<result.items.length;i+=8) {
            if (!await sameTab()) stop("pcb_changed");
            await Promise.all(result.items.slice(i,i+8).map(async row=>{
                const box=await eda.pcb_Primitive.getPrimitivesBBox([row.id]);
                const usable=box!=null && [box.minX,box.maxX,box.minY,box.maxY].every(Number.isFinite) &&
                    box.minX<=box.maxX && box.minY<=box.maxY;
                row.bbox_mil=usable?{min_x:box.minX,min_y:box.minY,max_x:box.maxX,max_y:box.maxY}:null;
                row.bounds_status=usable?"native_bbox":box==null?"unavailable":"invalid";
            }));
        }
        return {result,signature,coverage:{native_components:all.length,source_components:[...source.values()].reduce((a,b)=>a+b,0)},
            extra:{geometry_unit:"mil",scope:"Axis-aligned native bounding box queried for each displayed instance ID. Includes the editor's geometry for that instance; no separate courtyard, body, height or clearance measurement."}};
    };

    try {
        const start=await snapshot();
        if (!await sameTab()) stop("pcb_changed");
        const view=q.view==="netlist"?await netlist():q.view==="net_objects"?await netObjects(start.body):q.view==="rules"?rules(start.body):
            q.view==="component_bounds"?await componentBounds(start.body):invalid();
        const end=await snapshot();
        if (end.head!==start.head || end.body!==start.body) stop("pcb_observation_changed");
        const snapshot_id=await pcbObservationDigest(JSON.stringify(["pcb-observation-v2",q.view,uuid,pcb.uuid,first.tabId,
            pcbObservationFilters(q),start.head,await pcbObservationDigest(start.body),view.signature]));
        if (q.expected_snapshot!=null && q.expected_snapshot!==snapshot_id) stop("pcb_observation_changed");
        bound(JSON.stringify(view.result).length,512*1024);
        return {view:q.view,snapshot_id,electrical_verified:false,coverage:view.coverage,...view.extra,...view.result};
    } catch(e) {return {issue:e?.observationIssue??"pcb_observation_unavailable"};}
});
