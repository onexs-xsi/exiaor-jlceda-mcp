const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const read = name => readFileSync(join(__dirname,"..","editor",name),"utf8");
const Async = Object.getPrototypeOf(async () => {}).constructor;
const run = new Async("eda","req","uuid",[read("pcb_guard.js"),read("source_guard.js"),read("pcb_audit.js")].join("\n"));
const object = data => Object.fromEntries(Object.entries(data).map(([k,v])=>["getState_"+k,()=>v]));
function host(){
    const doc={uuid:"b",documentType:3,parentProjectUuid:"p",tabId:"t"};
    const line=layer=>object({PrimitiveId:"line-"+layer,Layer:layer,StartX:-2,StartY:0,EndX:3,EndY:0,LineWidth:1,Net:"A"});
    const poly=path=>object({PrimitiveId:"path",Layer:11,Polygon:{getSource:()=>path}});
    return {
        sys_FileManager:{getDocumentSource:async()=>'{"type":"DOCHEAD"}||{"uuid":"b","docType":"PCB"}|\n{"type":"CANVAS"}||{}|'},
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>({...doc})},
        dmt_Pcb:{getCurrentPcbInfo:async()=>({uuid:"b",parentProjectUuid:"p",name:"Board"})},
        pcb_Layer:{getAllLayers:async()=>[{id:1,type:"SIGNAL",layerStatus:1},{id:2,type:"SIGNAL",layerStatus:2},{id:15,type:"SIGNAL",layerStatus:0}]},
        pcb_PrimitiveLine:{getAll:async()=>[line(1),line(11),line(15),line(3)]},
        pcb_PrimitivePad:{getAll:async()=>[
            object({Hole:["ROUND",4],Layer:12,HoleOffsetX:0,HoleOffsetY:0,X:0,Y:5,PrimitiveId:"hole",Net:""}),
            object({Hole:["SLOT",2,4],Layer:12})]},
        pcb_PrimitiveVia:{getAll:async()=>[object({ViaType:1})]},
        pcb_PrimitivePolyline:{getAll:async()=>[poly([0,0,"L",0,5,5,5]),poly([0,0,"ARC",90,5,5])]},
        pcb_PrimitiveArc:{getAllPrimitiveId:async()=>["arc"]},
        pcb_PrimitiveComponent:{getAllPrimitiveId:async()=>[]},
        pcb_PrimitiveFill:{getAll:async (...args)=>{assert.deepEqual(args,[]);return [object({Layer:3})];}},
        pcb_PrimitivePour:{getAllPrimitiveId:async()=>["pour"]}
    };
}
test("native projection reports excluded layers and unsupported hole and outline geometry", async()=>{
    const data=await run(host(),{input:{pcb_id:"b",max_inputs:100}},"p");
    assert.deepEqual(data.active_layers,[1,2]);
    assert.equal(data.items.length,1);
    assert.equal(data.drills.length,1);
    assert.equal(data.edges.length,3);
    for (const key of ["unsupported_vias","excluded_pad_holes","skipped_outline_paths","tracks_on_unavailable_layers"])
        assert.equal(data.coverage[key],1);
});
test("round multilayer cutouts enter distances and unmodeled slots, planes and footprint coverage stay explicit",async()=>{
    const h=host();
    h.pcb_PrimitiveComponent.getAllPrimitiveId=async()=>["connector"];
    h.pcb_PrimitiveFill.getAll=async()=>[
        object({PrimitiveId:"circle",Layer:12,ComplexPolygon:{getSource:()=>[["CIRCLE",2,7,8]]}}),
        object({PrimitiveId:"slot",Layer:12,ComplexPolygon:{getSource:()=>["R",0,0,3,5,0,1]}})];
    h.pcb_Layer.getAllLayers=async()=>[{id:1,type:"SIGNAL",layerStatus:1},{id:15,type:"PLANE",layerStatus:1}];
    const data=await run(h,{input:{max_inputs:100}},"p");
    assert.deepEqual(data.active_layers,[1]);
    assert.deepEqual(data.coverage.excluded_plane_or_unknown_layers,[15]);
    assert.equal(data.coverage.footprint_embedded_slot_inventory,"unknown");
    assert.equal(data.coverage.excluded_slot_regions,1);
    assert.deepEqual(data.drills.find(x=>x.id==="circle"),
        {id:"circle",net:"",kind:"round_slot_region",at:[2,7],diameter:16});
});
test("rectangle primitive paths use the native center and preserve a rotated rectangle's dimensions",async()=>{
    const h=host();
    h.pcb_PrimitiveLine.getAll=async()=>[];
    h.pcb_PrimitivePolyline.getAll=async()=>[object({PrimitiveId:"outline",Layer:11,Polygon:{
        getSource:()=>["R",0,0,10,4,90,0],getCenter:async()=>({x:4,y:8})}})];
    const data=await run(h,{input:{max_inputs:100}},"p");
    assert.deepEqual(data.edges.map(e=>e.a),[[2,3],[6,3],[6,13],[2,13]]);
});
test("unrecognized or conflicting copper layers are reported; a via without a modeled surface retains its drill",async()=>{
    const h=host();
    h.pcb_PrimitiveLine.getAll=async()=>[object({PrimitiveId:"trace80",Layer:80}),object({PrimitiveId:"trace1",Layer:1})];
    h.pcb_Layer.getAllLayers=async()=>[
        {id:80,type:"SIGNAL",layerStatus:1},{id:1,type:"SIGNAL",layerStatus:2},{id:1,type:"PLANE",layerStatus:2},
        {id:2,type:"SIGNAL",layerStatus:0},{id:15,type:"SIGNAL",layerStatus:9}
    ];
    h.pcb_PrimitiveVia.getAll=async()=>[object({PrimitiveId:"v",ViaType:0,X:0,Y:0,Diameter:12,HoleDiameter:6,Net:"P"})];
    const r=await run(h,{input:{max_inputs:100}},"p");
    assert.deepEqual(r.active_layers,[]);
    assert.deepEqual(r.items,[]);
    assert.deepEqual(r.coverage.unrecognized_enabled_copper_layer_ids,[80]);
    assert.deepEqual(r.coverage.conflicting_copper_layer_ids,[1]);
    assert.deepEqual(r.coverage.unresolved_copper_layer_status_ids,[15]);
    assert.equal(r.coverage.tracks_on_unavailable_layers,2);
    assert.equal(r.coverage.vias_without_modeled_outer_layer,1);
    assert.deepEqual(r.drills.find(d=>d.id==="v"),{id:"v",net:"P",kind:"through_via",at:[0,0],diameter:6});
    h.pcb_Layer.getAllLayers=async()=>[{id:2,type:"SIGNAL",layerStatus:2}];
    const one=await run(h,{input:{max_inputs:100}},"p");
    assert.equal(one.items.find(i=>i.id==="v").kind,"via");
    assert.equal(one.coverage.vias_without_modeled_outer_layer,0);
});
test("round pad holes need a single diameter or two equal dimensions; slots stay outside round-hole measurements",async()=>{
    const h=host();
    h.pcb_PrimitivePad.getAll=async()=>[
        ["ROUND",4],["ROUND",4,4],["ROUND",4,40],["ROUND",4,4,4],["ROUND",0,0],["SLOT",4,40]
    ].map((hole,i)=>object({PrimitiveId:"h"+i,Hole:hole,Layer:12,HoleOffsetX:0,HoleOffsetY:0,X:i,Y:0,Net:""}));
    const r=await run(h,{input:{max_inputs:100}},"p");
    assert.deepEqual(r.drills.map(d=>[d.id,d.diameter]),[["h0",4],["h1",4]]);
    assert.equal(r.coverage.invalid_geometry,1);
    assert.equal(r.coverage.excluded_pad_holes,3);
    assert.equal(r.coverage.unrecognized_round_pad_holes,2);
    assert.equal(r.coverage.native_slot_pad_holes,1);
});
test("size and changed tab return no partial data", async()=>{
    const limited=await run(host(),{input:{max_inputs:1}},"p");
    assert.equal(limited.issue,"audit_size");
    assert.equal(limited.items,undefined);
    const h=host();
    h.pcb_PrimitiveArc.getAllPrimitiveId=async()=>{
        h.dmt_SelectControl.getCurrentDocumentInfo=async()=>({documentType:1,uuid:"sheet",tabId:"other",parentProjectUuid:"p"});
        return [];
    };
    assert.deepEqual(await run(h,{input:{max_inputs:100}},"p"),{issue:"pcb_changed"});
    const changing=host(), original=await changing.sys_FileManager.getDocumentSource();
    let reads=0;
    changing.sys_FileManager.getDocumentSource=async()=>reads++===0?original:original.replace("CANVAS","LINE");
    const changed=await run(changing,{input:{max_inputs:100}},"p");
    assert.equal(changed.issue,"audit_changed");
    assert.equal(changed.items,undefined);
});
