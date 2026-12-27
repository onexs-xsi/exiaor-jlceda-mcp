const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const code=["pcb_source","pcb_change","pcb_route_guard","pcb_placement","pcb_route_constraints",
    "pcb_pad_route_search","pcb_route_multilayer"].map(n=>readFileSync(join(__dirname,"../../editor",n+".js"),"utf8")).join("\n");
const {search,shape,review,clear,edge}=new Function(code+
    "\nreturn {search:pcbLayerSearch,shape:pcbRouteOutlineShape,review:pcbRouteReview,clear:pcbForeignCopper,edge:pcbRouteEdgeCheck};")();
const bound={id:"outline",...shape([0,0,"L",120,0,120,80,0,80,0,0])};
const a={x:12,y:40},b={x:108,y:40};
const options={signal_layers:[1,2],end_layer:1,via_diameter_mil:8,via_hole_diameter_mil:4,max_vias:2};
const request={net:"N",layer:1,width_mil:2,min_foreign_copper_gap_mil:2,min_outline_gap_mil:1,
    start_pad:{component_id:"A",pad_id:"Ap"},end_pad:{component_id:"B",pad_id:"Bp"},multilayer:options};
const obstacle=(layer,l,r,b,t)=>({kind:"unknown",id:"barrier",type:"Fill",net:"foreign",layer,bbox:{l,r,b,t}});
const wall=obstacle(1,52,68,0,80);
const pad=(id,layer,center)=>({kind:"pad",id:id+"p",owner:id,layer,net:"N",trusted:true,verified_center:true,center,
    bbox:{l:center.x-2,r:center.x+2,b:center.y-2,t:center.y+2}});
const inventory=(obs,to=1)=>({obs:[pad("A",1,a),pad("B",to,b),...obs],signal:i=>[1,2,15].includes(i),through:true,foreign_inventory_incomplete:false});

test("same-side wall requires two separated through vias, and every returned object meets its own observed checks",()=>{
    const inv=inventory([wall]);
    const r=search(request,inv,bound,a,b);
    assert.equal(r.planning.state,"candidate",JSON.stringify(r.planning));
    assert.equal(r.planning.vias_used,2);
    assert.equal(r.planning.drc_run,false);
    assert.deepEqual(r.vertices[0],{...a,layer:1});
    assert.deepEqual(r.vertices.at(-1),{...b,layer:1});
    for(let i=1;i<r.vertices.length;i++){
        const {layer:from,...s}=r.vertices[i-1],{layer:to,...e}=r.vertices[i];
        const c=from===to?{kind:"add_track",start:s,end:e,layer:from,line_width:2,net:"N"}:
            {kind:"add_via",net:"N",at:s,diameter:8,hole_diameter:4};
        if(from!==to){assert.deepEqual(s,e);assert.notDeepEqual(s,a);assert.notDeepEqual(s,b);}
        assert.equal(clear(c,inv,2).state,"met");
        assert.equal(review(c,inv).blocked,false);
        assert.equal(edge(c,bound,1).state,"met");
    }
    assert.notEqual(search({...request,multilayer:{...options,max_vias:1}},inv,bound,a,b).planning.state,"candidate");
});

test("different surface pads permit one via, but no hole can traverse blocked unselected copper or a multilayer pad",()=>{
    const q={...request,multilayer:{...options,end_layer:2,max_vias:1}};
    const success=search(q,inventory([],2),bound,a,b);
    assert.equal(success.planning.state,"candidate",JSON.stringify(success.planning));
    assert.equal(success.planning.vias_used,1);
    for(const barrier of [obstacle(15,0,120,0,80),{...obstacle(12,0,120,0,80),kind:"pad",type:"Pad"}]){
        const r=search(q,inventory([barrier],2),bound,a,b);
        assert.equal(r.vertices,null);
        assert.notEqual(r.planning.state,"candidate");
    }
    const blind=inventory([{...obstacle(15,0,1,0,1),bbox:null}],2);
    assert.equal(search(q,blind,bound,a,b).planning.reason,"unlocalized_obstacle");
    const unavailable=inventory([],2);unavailable.through=false;
    assert.equal(search(q,unavailable,bound,a,b).planning.reason,"through_span_unverified");
});

test("a verified same-layer solution does not require drill evidence or consume a via",()=>{
    const inv=inventory([{...obstacle(15,0,1,0,1),bbox:null}]);inv.through=false;
    const r=search(request,inv,bound,a,b);
    assert.equal(r.planning.state,"candidate",JSON.stringify(r.planning));
    assert.equal(r.planning.vias_used,0);
    assert.deepEqual(r.vertices,[{...a,layer:1},{...b,layer:1}]);
});
test("an unselected layer's diagonal checks each possible through drill with its own diameter",()=>{
    const bbox={l:-2,b:-2,r:122,t:82},line={kind:"line",type:"Line",id:"inner",net:"F",layer:15,
        width:4,hole:0,trusted:true,clearance_geometry_verified:true,bbox,clearance_bbox:bbox,
        a:{x:0,y:0},b:{x:120,y:80}};
    const q={...request,multilayer:{...options,end_layer:2,max_vias:1}},inv=inventory([line],2);
    const r=search(q,inv,bound,a,b);
    assert.equal(r.planning.state,"candidate",JSON.stringify(r.planning));
    assert.equal(r.planning.vias_used,1);
    const k=r.vertices.findIndex((v,i,arr)=>i && arr[i-1].layer!==v.layer);
    assert.ok(k>0);
    const {x,y}=r.vertices[k];
    const distance=Math.abs(120*y-80*x)/Math.hypot(120,80);
    assert.ok(distance>=q.multilayer.via_diameter_mil/2+line.width/2+q.min_foreign_copper_gap_mil);
    assert.equal(search(q,inventory([{...line,clearance_geometry_verified:false}],2),bound,a,b).vertices,null);
});
test("same-net pad fanout retains the terminal stroke as a barrier in the multilayer grid",()=>{
    const stem={kind:"line",type:"Line",net:"N",id:"connected",trusted:true,layer:1,width:2,hole:0,
        a,b:{x:50,y:a.y},bbox:{l:a.x-1,r:51,b:a.y-1,t:a.y+1}};
    const inv=inventory([stem]),r=search(request,inv,bound,a,b);
    assert.equal(r.planning.state,"candidate",JSON.stringify(r.planning));
    assert.equal(r.planning.vias_used,0);
    assert.ok(r.vertices.length>=4);
    assert.ok(r.vertices[1].x===a.x||r.vertices[1].x<a.x);
    for(let i=1;i<r.vertices.length;i++){
        const {layer,...from}=r.vertices[i-1],{x,y}=r.vertices[i];
        assert.equal(review({kind:"add_track",net:"N",layer,line_width:2,start:from,end:{x,y}},inv).blocked,false);
    }
});
