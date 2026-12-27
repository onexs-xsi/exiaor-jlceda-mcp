return readPcb(async()=>{
    const unavailable=()=>({issue:"workflow_unavailable"});
    const read=async()=>{
        if (!await sameTab()) throw Error();
        const source=await eda.sys_FileManager.getDocumentSource();
        if (typeof source!=="string" || source.length>12*1024*1024) throw Error();
        const {meta,head,body}=sourceDocument(source,pcb.uuid,"PCB");
        for(const k of ["client","version","updateTime"]) delete head[k];
        return {source,head:JSON.stringify([meta,head]),body};
    };
    try {
        const initial=await read(),changes=q.changes;
        let steps=[],coverage;
        if (q.mode==="placement") {
            if (!Array.isArray(changes) || changes.length>64) return unavailable();
            const index=pcbPoseIndex(initial.source),layers=await eda.pcb_Layer.getAllLayers();
            if (!index || !Array.isArray(layers)) return unavailable();
            const seen=[];
            const item=async id=>{
                if (!await sameTab()) throw Error();
                const p=await eda.pcb_PrimitiveComponent.get(id);
                return p && !Array.isArray(p)?pcbSnapshot("component",p):null;
            };
            for (const [i,c] of changes.entries()) {
                const s=await item(c.id);seen.push(s);
                const target={...c.expected_pose,at:c.at,rotation:c.rotation};
                const layer=layers.filter(l=>l?.id===c.expected_pose.layer);
                let status="blocked",reason=null;
                if (!s || s.id!==c.id) reason="instance_missing";
                else if (s.locked!==false) reason="instance_locked";
                else if (pcbPoseAgrees(index,s,target)) status="at_target";
                else if (!pcbPoseAgrees(index,s,c.expected_pose)) reason="source_getter_or_starting_pose_mismatch";
                else if (layer.length!==1 || layer[0].locked!==false || ![1,2].includes(layer[0].layerStatus))
                    reason="placement_layer_unavailable";
                else status="pending";
                steps.push({index:i,id:c.id,designator:c.expected_pose.designator,from:c.expected_pose,to:{at:c.at,rotation:c.rotation},
                    observed:s?{id:s.id,at:s.at,rotation:s.rotation,layer:s.layer,designator:s.designator,locked:s.locked}:null,status,reason});
            }
            const atTarget=steps.filter(s=>s.status==="at_target").length;
            const geometry=await pcbPlacementAssess(initial.source,changes,seen);
            for (let i=0;i<changes.length;i++) {
                if (!pcbEqual(seen[i],await item(changes[i].id))) return unavailable();
                steps[i].clearance=geometry[i];steps[i].pose_status=steps[i].status;
                if (geometry[i].blocks_preview && steps[i].status!=="blocked") {
                    steps[i].status="blocked";steps[i].reason="requested_planar_gap_violated_or_unverified";
                }
            }
            coverage={requested_instances:changes.length,at_target:atTarget,
                evidence:"native_component_and_source_pose_and_designator",clearance_model:"planar_native_instance_envelopes_on_both_sides",
                outline_model:"single_verified_rectangular_centerline",mechanical_clearance_verified:false};
        } else if (q.mode==="route") {
            if (!Array.isArray(changes) || !changes.length || changes.length>32 || !Array.isArray(q.completed_ids) ||
                !Array.isArray(q.route_layers) || q.route_layers.length!==changes.length) return unavailable();
            const diagnostic={};
            const inventory=await pcbRoutingInventory(initial.source,changes[0].net,diagnostic,
                changes.some(c=>c.route_constraints?.min_foreign_copper_gap_mil!=null));
            if (!inventory) return {issue:"workflow_unavailable",stage:diagnostic.stage};
            if (inventory.obs.length*changes.length>400000) return {issue:"workflow_size"};
            const outlineDiagnostic={};
            const outline=changes.some(c=>c.route_constraints?.min_outline_gap_mil!=null)?
                await pcbRouteOutline(initial.source,inventory,outlineDiagnostic):null;
            const planned=changes.map((c,i)=>({...pcbRouteProposed(c),trusted:true,type:"planned",index:i}));
            for (const [i,c] of changes.entries()) {
                const id=q.completed_ids[i]??null,match=id===null?[]:
                    inventory.obs.filter(o=>o.trusted && !o.owner && o.id===id && pcbRouteStrokeEqual(o,planned[i]));
                const validBound=id!==null && match.length===1;
                const summary=pcbRouteReview(c,inventory,validBound?match[0]:null);
                const from_layer=q.route_layers[i].from,to_layer=q.route_layers[i].to;
                let reason=null,status="pending";
                if (!inventory.signal(from_layer)||!inventory.signal(to_layer)) reason="route_layer_unavailable";
                else if (id!==null && !validBound) reason="bound_id_missing_or_geometry_mismatch";
                else if (validBound && !summary.blocked) status="bound";
                else if (id===null && summary.matching_ids.length===1 && summary.blockers===1) status="needs_binding";
                else if (summary.blocked) reason="existing_contact_or_unresolved_geometry";
                const plannedContacts=[];
                for(let j=0;j<planned.length;j++) {
                    if(i===j) continue;
                    const a=planned[i],b=planned[j];
                    if (a.layer!==b.layer && a.layer!==12 && b.layer!==12) continue;
                    const tol=128*Number.EPSILON*Math.max(1,...Object.values(a.bbox).map(Math.abs),...Object.values(b.bbox).map(Math.abs));
                    if(!pcbRouteOverlap(a.bbox,b.bbox,tol)) continue;
                    const relation=pcbRouteContact(a,b,tol);
                    if(!relation) continue;
                    plannedContacts.push({index:j,...relation});
                    if(relation.blocked || Math.abs(i-j)>1) reason="planned_step_overlap_crossing_or_nonadjacent_contact";
                }
                if (reason) status="blocked";
                const constraints=pcbCheckRouteConstraints(c,inventory,outline,outlineDiagnostic);
                if(constraints && !constraints.met) {reason??="requested_route_constraint_not_met";status="blocked";}
                steps.push({index:i,kind:c.kind,from_layer,to_layer,geometry:c.kind==="add_via"?{at:c.at,diameter:c.diameter,
                    hole_diameter:c.hole_diameter}:{start:c.start,end:c.end,line_width:c.line_width},
                    net:c.net,bound_id:id,status,reason,matching_ids:summary.matching_ids,relations:summary.relations,
                    relation_count:summary.relation_count,relations_omitted:summary.relations_omitted,planned_contacts:plannedContacts,
                    ...(constraints?{route_constraints:constraints}:{})});
            }
            coverage={...inventory.coverage,explicit_prefix:q.completed_ids.length,nearby_unknown_shapes_block:true,
                manufacturing_clearance_checked:false,geometry_units:"mil"};
            if(changes[0].route_constraints?.min_foreign_copper_gap_mil!=null)
                coverage.foreign_copper_scope="Current observed track and regular via outer edges on applicable layers; other copper uses conservative envelopes. Unbuilt pours, manufacturing rules and future board changes are outside this observation.";
        } else return unavailable();
        const end=await read();
        if (initial.head!==end.head || initial.body!==end.body || !await sameTab()) return {issue:"pcb_changed"};
        const done=q.mode==="placement"?"at_target":"bound",firstOpen=steps.findIndex(s=>s.status!==done);
        const state=steps.some(s=>s.status==="blocked")?"blocked":firstOpen===-1?"complete":
            steps[firstOpen].status==="needs_binding"?"needs_binding":"ready";
        return {source:end.source,tab:first.tabId,state,next_index:state==="ready"?firstOpen:null,steps,coverage};
    } catch {return unavailable();}
});
