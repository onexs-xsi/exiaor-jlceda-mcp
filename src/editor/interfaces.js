return readPage(async () => {
    const sheets=eda.dmt_Schematic;
    const text=v=>typeof v==="string" && v.trim()?v:null;
    const cmp=(a,b)=>a<b?-1:a>b?1:0;
    const tree=async()=>{
        const [parents,allPages]=await Promise.all([sheets.getAllSchematicsInfo(),sheets.getAllSchematicPagesInfo()]);
        if (!Array.isArray(parents) || !Array.isArray(allPages) || !text(page.parentSchematicUuid)) return null;
        const matches=parents.filter(p=>p.uuid===page.parentSchematicUuid);
        if (matches.length!==1) return null;
        const parent=matches[0];
        if (parent.parentProjectUuid!==uuid || !text(parent.name) ||
            parents.filter(p=>p.parentProjectUuid===uuid && p.name===parent.name).length!==1) return null;
        const siblings=allPages.filter(p=>p.parentSchematicUuid===parent.uuid)
            .map(p=>({id:p.uuid,name:p.name})).sort((a,b)=>cmp(a.name,b.name)||cmp(a.id,b.id));
        if (siblings.some(p=>!text(p.id)||!text(p.name)) ||
            new Set(siblings.map(p=>p.name)).size!==siblings.length ||
            new Set(siblings.map(p=>p.id)).size!==siblings.length ||
            !siblings.some(p=>p.id===page.uuid && p.name===page.name)) return null;
        return {schematic:{id:parent.uuid,name:parent.name},siblings};
    };
    const inventory=await tree();
    if (!inventory) return {issue:"tree_changed"};
    const {schematic,siblings}=inventory;
    const targets=siblings.filter(p=>query.target_page==null || p.name===query.target_page);
    if (!targets.length) return {issue:"page_missing"};
    const general={schematic,view:query.view,parent_page_count:siblings.length,observed_at:new Date().toISOString()};
    if (query.view==="pages") return {...general,...slice(targets.map(p=>({...p,active:p.id===page.uuid})))};

    const isSource=["source","source_pins","source_properties"].includes(query.view);
    const primitives=eda.sch_PrimitiveComponent;
    const [all,here]=await Promise.all([
        primitives.getAll(undefined,true),isSource?null:primitives.getAll(undefined,false)
    ]);
    if (!Array.isArray(all) || (!isSource && !Array.isArray(here))) return {issue:"invalid_data"};
    if (all.length>100000 || (here?.length??0)>100000) return {issue:"interfaces_size"};
    const packed=p=>({
        id:text(p.primitiveId),kind:text(p.componentType),net:text(p.net),designator:text(p.designator),
        unique_id:text(p.uniqueId),unit:text(p.subPartName),name:text(p.name),part:text(p.supplierId),
        device_id:text(p.component?.uuid),library_id:text(p.component?.libraryUuid),
        symbol_id:text(p.symbol?.uuid),symbol_library_id:text(p.symbol?.libraryUuid),
        x:Number.isFinite(p.x)?p.x:null,y:Number.isFinite(p.y)?p.y:null,
        rotation:Number.isFinite(p.rotation)?p.rotation:null,mirror:typeof p.mirror==="boolean"?p.mirror:null
    });
    const rows=all.map(packed);
    const sourceInventory="Loaded pages of the active parent schematic. The batch API does not load other pages or identify each row's page.";
    const marker=r=>["netport","netflag","offPageConnector"].includes(r.kind);
    const ordinary=rows.filter(r=>r.kind==="part");
    const group=(array,field)=>{
        const map=new Map();
        for (const r of array) {
            const k=r[field];
            if (k==null) continue;
            if (!map.has(k)) map.set(k,[]);
            map.get(k).push(r);
        }
        return map;
    };
    const sorted=(values)=>[...values].sort(cmp);
    if (isSource) {
        const byId=group(rows,"id");
        const hasSelector=query.id!=null || query.designator!=null;
        const detailed=query.view!=="source";
        const checks=hasSelector?targets:sorted(new Set(ordinary.map(r=>r.id).filter(Boolean)));
        const work=detailed?{items:checks}:slice(checks);
        const sameContext=async()=>{
            const doc=await active();
            return doc?.uuid===page.uuid && doc.tabId===current.tabId && doc.parentProjectUuid===uuid && doc.documentType===1;
        };
        const fetchRecord=async(check)=>{
            const target=hasSelector?check:targets[0];
            const id=hasSelector?query.id:check;
            const selector=id!=null?{primitiveId:id}:{designator:query.designator};
            const base={page:target,selector};
            let reply;
            try {
                reply=await eda.sch_SourcePrimitiveComponent.get({projectId:uuid,schematicName:schematic.name,pageName:target.name,...selector});
            } catch {return {...base,status:"source_unavailable"};}
            if (reply?.ok!==true) {
                const code=text(reply?.error?.code);
                return {...base,status:code==="PRIMITIVE_NOT_FOUND"?"no_source_match":"source_unresolved",code};
            }
            const d=reply.value;
            if (!text(d?.primitiveId) || (id!=null && d.primitiveId!==id) ||
                (id==null && d.designator!==query.designator)) return {...base,status:"source_selector_mismatch"};
            const props=d.properties;
            const sourceUnique=text(props?.["Unique ID"]);
            const pins=Array.isArray(d.pins)?d.pins:null;
            const candidates=byId.get(d.primitiveId)??[];
            const hasPosition=Number.isFinite(d.x) && Number.isFinite(d.y);
            const agreesPosition=r=>hasPosition && r.x===d.x && r.y===d.y;
            const matching=candidates.filter(r=>r.kind==="part" && sourceUnique!=null &&
                sourceUnique===r.unique_id && text(d.designator)!=null && r.designator===d.designator &&
                r.unit===text(d.subPartName) && agreesPosition(r) &&
                (typeof d.mirror!=="boolean" || r.mirror===d.mirror) &&
                (!Number.isFinite(d.rotation) || r.rotation===d.rotation));
            const markerPositions=candidates.filter(r=>marker(r)&&agreesPosition(r)).length;
            const correlation=matching.length===1?"ordinary_identity_and_placement_agree":
                matching.length>1?"multiple_loaded_rows_agree":markerPositions?"marker_position_only":
                candidates.length?"id_seen_without_confirmed_identity":"no_loaded_id";
            const source={id:d.primitiveId,designator:text(d.designator),unit:text(d.subPartName),unique_id:sourceUnique,
                x:Number.isFinite(d.x)?d.x:null,y:Number.isFinite(d.y)?d.y:null,rotation:d.rotation??null,mirror:d.mirror??null,
                pin_count:pins?.length??null,property_count:props && typeof props==="object"?Object.keys(props).length:null};
            const result={...base,status:"source_record",source,loaded_correlation:correlation,
                loaded_id_occurrences:candidates.length,agreeing_ordinary_rows:matching.length,marker_net_verified:null};
            if (!detailed) return result;
            if (query.view==="source_pins") {
                if (!pins) return {...result,detail_status:"pins_unavailable"};
                if (pins.length>50000) return {...result,detail_status:"detail_size_exceeded"};
                const sortedPins=[...pins].sort((a,b)=>cmp(String(a.pinNumber??""),String(b.pinNumber??"")) || cmp(String(a.pinId??""),String(b.pinId??"")));
                const detail=slice(sortedPins);
                detail.items=detail.items.map(p=>({id:p.pinId??null,number:p.pinNumber??null,name:p.pinName??null,x:p.x??null,y:p.y??null}));
                return {...result,detail};
            }
            if (!props || typeof props!=="object" || Array.isArray(props)) return {...result,detail_status:"properties_unavailable"};
            const keys=Object.keys(props);
            if (keys.length>50000) return {...result,detail_status:"detail_size_exceeded"};
            const detail=slice(sorted(keys));
            detail.items=detail.items.map(k=>({name:k,value:props[k]}));
            return {...result,detail};
        };
        const items=[];
        for (let start=0;start<work.items.length;start+=6) {
            if (!(await sameContext())) return {issue:"tree_changed"};
            items.push(...await Promise.all(work.items.slice(start,start+6).map(fetchRecord)));
        }
        if (JSON.stringify(await tree())!==JSON.stringify(inventory)) return {issue:"tree_changed"};
        const basis={...general,inventory_scope:sourceInventory,source_scope:"Source records addressed by project, schematic name and exact page name; disk save state is unknown.",
            units:{xy:"10 mil",rotation:"degree"},pagination_unit:detailed?query.view:hasSelector?"pages_probed":"loaded_ordinary_primitive_ids_probed"};
        if (detailed) {
            const {detail,...record}=items[0];
            return {...basis,record,...(detail??{items:[],offset:query.offset,total:null,next_offset:null})};
        }
        return {...basis,...work,items};
    }
    const hereRows=here.map(packed);
    const signature=r=>JSON.stringify(r);
    const counts=list=>{
        const values=new Map();
        for (const r of list) {const k=signature(r);values.set(k,(values.get(k)??0)+1);}
        return values;
    };
    const overall=counts(rows),local=counts(hereRows);
    const membership=r=>{
        const k=signature(r),n=local.get(k)??0;
        if (n===0) return "outside_active_or_changed";
        if (n===1 && overall.get(k)===1) return "observed_on_active";
        return "ambiguous_identical_rows";
    };
    const markers=rows.filter(marker);
    const nets=group(markers,"net"),designators=group(ordinary,"designator"),aliases=group(ordinary,"unique_id");
    const repeated=m=>[...m.values()].filter(g=>g.length>1).length;
    const result={...general,inventory_scope:sourceInventory,connectivity:"Name matches only. Physical and netlist connectivity are unverified."};
    if (query.view==="summary") return {...result,...slice([{loaded_primitives:all.length,active_primitives:here.length,
        ordinary_parts:ordinary.length,markers:markers.length,unnamed_markers:markers.filter(r=>!r.net).length,
        exact_net_names:nets.size,repeated_net_names:repeated(nets),designators:designators.size,repeated_designators:repeated(designators),
        missing_designator:ordinary.filter(r=>!r.designator).length,repeated_unique_ids:repeated(aliases),
        missing_unique_id:ordinary.filter(r=>!r.unique_id).length}])};
    if (query.view==="parts" || query.view==="markers") {
        const list=query.view==="parts"?ordinary:markers;
        const filtered=list.filter(r=>(query.net==null || r.net===query.net) && (query.id==null || r.id===query.id) &&
            (query.designator==null || r.designator===query.designator) && (query.unique_id==null || r.unique_id===query.unique_id));
        const ordered=filtered.map(r=>[signature(r),r]).sort((a,b)=>cmp(a[0],b[0]));
        const detail=slice(ordered);
        detail.items=detail.items.map(([,r])=>{
            const observed=membership(r);
            return {...r,active_membership:observed,page_id:observed==="observed_on_active"?page.uuid:null};
        });
        return {...result,...detail,units:{xy:"10 mil",rotation:"degree"}};
    }
    const grouped=query.view==="net_names"?nets:query.view==="aliases"?aliases:designators;
    const exact=query.net??query.unique_id??query.designator;
    const keys=sorted([...grouped.keys()].filter(k=>(exact==null || k===exact) && (!query.repeated_only || grouped.get(k).length>1)));
    const detail=slice(keys);
    const hereKey=query.view==="net_names"?"net":query.view==="aliases"?"unique_id":"designator";
    const hereGroups=group(hereRows.filter(query.view==="net_names"?marker:r=>r.kind==="part"),hereKey);
    detail.items=detail.items.map(k=>{
        const records=grouped.get(k);
        const base={occurrences:records.length,active_occurrences:hereGroups.get(k)?.length??0};
        if (query.view==="net_names") return {...base,net:k,ports:records.filter(r=>r.kind==="netport").length,
            flags:records.filter(r=>r.kind==="netflag").length,off_page_connectors:records.filter(r=>r.kind==="offPageConnector").length};
        const units=new Set(records.map(r=>r.unit).filter(Boolean));
        const names=new Set(records.map(r=>r.designator).filter(Boolean));
        const unitsKnown=records.every(r=>r.unit!=null);
        const ids=new Set(records.filter(r=>r.device_id && r.library_id).map(r=>JSON.stringify([r.library_id,r.device_id])));
        const deviceKnown=records.every(r=>r.device_id && r.library_id);
        if (query.view==="aliases") return {...base,unique_id:k,designator_count:names.size,designator_sample:sorted(names).slice(0,8),
            distinct_named_units:units.size,relation:names.size>1?"same_unique_id_different_designators":
                names.size===0?"designators_unknown":records.some(r=>!r.designator)?"some_designators_unknown":"one_reported_designator"};
        const relation=records.length===1?"single":ids.size>1?"different_library_devices":
            records.filter(r=>r.unit!=null).length>units.size?"repeated_named_unit":
            unitsKnown && deviceKnown && ids.size===1?"possible_multi_unit":"repeated_designator_unresolved";
        return {...base,designator:k,relation,distinct_named_units:units.size,unit_sample:sorted(units).slice(0,8),
            known_device_references:ids.size,distinct_unique_ids:new Set(records.map(r=>r.unique_id).filter(Boolean)).size};
    });
    return {...result,...detail};
});
