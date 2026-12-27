const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");

const script = name => readFileSync(join(__dirname, "..", "editor", name), "utf8");
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const inspect = new AsyncFunction("req","uuid","eda",["pcb_guard.js","pcb_source.js","pcb_inspect.js"].map(script).join("\n"));
const padLinks = new AsyncFunction("req","uuid","eda",
    ["pcb_guard.js","source_guard.js","pcb_source.js","pcb_observation.js","pcb_pad_links.js"].map(script).join("\n"));
const observed = new AsyncFunction("req","uuid","eda",
    ["pcb_guard.js","source_guard.js","pcb_source.js","pcb_observation.js","pcb_netlist.js","pcb_observed_views.js"].map(script).join("\n"));
const drc = new AsyncFunction("req","uuid","eda",["pcb_guard.js","source_guard.js","pcb_drc.js"].map(script).join("\n"));
const input = args => ({input:{offset:0, limit:20, ...args}});
const doc = {documentType:3, parentProjectUuid:"project", uuid:"pcb", tabId:"tab"};
const host = (extra = {}) => ({
    dmt_SelectControl:{getCurrentDocumentInfo:async () => ({...doc})},
    dmt_Pcb:{getCurrentPcbInfo:async () => ({uuid:"pcb", name:"Board", parentProjectUuid:"project"})},
    ...extra
});
const object = state => Object.fromEntries(Object.entries(state).map(
    ([name, value]) => ["getState_" + name, () => value]
));

function padLinkHost() {
    const rows=[],parts=[],vias=[],summaries=[];
    function record(type,id,body) {rows.push(JSON.stringify({type,id})+"||"+JSON.stringify(body)+"|");}
    function mapping(owner,num,local,net) {record("PAD_NET",JSON.stringify(["PAD_NET",owner,num,local]),{padNet:net});}
    function component(owner,designator,definitions) {
        record("COMPONENT",owner,{});
        const pins=definitions.map(([pad,num,net,extra={}])=>object({PrimitiveId:pad,PadNumber:num,Net:net,
            ParentComponentPrimitiveId:owner,Layer:1,Metallization:true,Hole:null,...extra}));
        parts.push({...object({PrimitiveId:owner,Designator:designator}),getAllPins:async()=>pins});
        return pins;
    }
    const source=()=>'{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"pcb"}|\n'+rows.join("\n");
    const api=host({sys_FileManager:{getDocumentSource:async()=>source()},
        pcb_PrimitiveVia:{getAll:async()=>vias},pcb_Primitive:{findPrimitives:async()=>({items:summaries,hasMore:false,total:summaries.length})},
        pcb_PrimitiveComponent:{getAll:async()=>parts}});
    return {rows,parts,vias,summaries,record,mapping,component,api,source,read:(args={})=>padLinks(input({view:"pad_links",...args}),"project",api)};
}

test("designator lookup retains hidden and unplaced labels and checks the returned parent",async()=>{
    const label={PrimitiveId:"x",PrimitiveType:"Attribute",PrimitiveLock:false,Key:"Designator",Value:"U1",
        Layer:3,ParentPrimitiveId:"owner",ValueVisible:false,X:null,Y:null,Rotation:0};
    const api=host({pcb_PrimitiveAttribute:{getAll:async()=>[object(label),object({...label,PrimitiveId:"y",ParentPrimitiveId:"other"})]}});
    const request=input({view:"designators",component_id:"owner",designator:"U1",layer:3});
    const response=await inspect(request,"project",api);
    assert.equal(response.total,1);assert.equal(response.evidence,"native_attribute_getters");
    assert.deepEqual(response.items.map(r=>[r.id,r.component_id,r.x,r.value_visible]),[["x","owner",null,false]]);
});

test("drawing filters full paths locally so the host cannot attach a different layer's polygon",async()=>{
    const a=[300,350,"L",480,370],b=[530,440,"ARC",90,620,440];
    const poly=(id,layer,path)=>object({PrimitiveId:id,PrimitiveType:"Polyline",PrimitiveLock:false,Layer:layer,
        Net:null,LineWidth:5,Polygon:{getSource:()=>path}});
    const api=host({pcb_PrimitiveLine:{getAll:async()=>[]},pcb_PrimitiveArc:{getAll:async()=>[]},
        pcb_PrimitivePolyline:{getAll:async (_,layer)=>layer===3?[poly("b",3,a)]:[poly("a",11,a),poly("b",3,b)]}});
    const selected=await inspect(input({view:"drawing",layer:3,id:"b"}),"project",api);
    assert.deepEqual(selected.items.map(x=>[x.id,x.layer,x.path]),[["b",3,b]]);
});

test("drawing selects silk and board-outline graphic primitives and preserves signed native arcs",async()=>{
    const raw={PrimitiveId:"l",PrimitiveType:"Line",PrimitiveLock:false,Layer:3,Net:"",StartX:1,StartY:2,EndX:3,EndY:4,LineWidth:2};
    const api=host({pcb_PrimitiveLine:{getAll:async()=>[object(raw),object({...raw,PrimitiveId:"copper",Layer:1})]},
        pcb_PrimitiveArc:{getAll:async()=>[object({...raw,PrimitiveId:"a",PrimitiveType:"Arc",Layer:11,ArcAngle:-90,InteractiveMode:1})]},
        pcb_PrimitivePolyline:{getAll:async()=>[]}});
    const all=await inspect(input({view:"drawing"}),"project",api);
    assert.equal(all.total,2);assert.equal(all.closure_checked,false);
    const single=await inspect(input({view:"drawing",layer:11,id:"a"}),"project",api);
    assert.deepEqual(single.items.map(x=>[x.id,x.arc_angle,x.interactive_mode]),[["a",-90,1]]);
});

const observationHost=(rows=[],extra={})=>{
    const line=(t,id,d)=>JSON.stringify({type:t,id})+"||"+JSON.stringify(d)+"|";
    const source=()=>[line("DOCHEAD",null,{docType:"PCB",uuid:"pcb"}),...rows.map(r=>line(...r))].join("\n")+"\n";
    const api=host({sys_FileManager:{getDocumentSource:async()=>source()},...extra});
    return args=>observed(input(args),"project",api);
};

test("native PCB netlist reports logical terminals, empty signals and ambiguous names, binds continuation",async()=>{
    let raw="*PADS-PCB*\r\n*PART*\r\nU1 QFN\r\n*NET*\r\n*SIGNAL* GND\r\nU1.01 U.1.2\r\n*SIGNAL* EMPTY\r\n*END*";
    const read=observationHost([],{pcb_Net:{getNetlist:async type=>{assert.equal(type,"PADS");return raw;}}});
    const first=await read({view:"netlist",limit:1});
    assert.equal(first.total,3);assert.equal(first.items[0].pin_number,"01");assert.equal(first.electrical_verified,false);
    const next=await read({view:"netlist",offset:1,expected_snapshot:first.snapshot_id});
    assert.equal(next.items[0].kind,"opaque_terminal");assert.equal(next.items[0].designator,null);
    assert.deepEqual(next.items[1],{kind:"empty_signal",net:"EMPTY"});
    assert.equal((await read({view:"netlist",net:"GND",designator:"U1"})).total,1);
    const previous=await read({view:"netlist",net:"GND",limit:1});
    assert.equal((await read({view:"netlist",net:"EMPTY",offset:1,expected_snapshot:previous.snapshot_id})).issue,"pcb_observation_changed");
    assert.equal((await read({view:"netlist",net:"GND",designator:"U1",expected_snapshot:previous.snapshot_id})).issue,"pcb_observation_changed");
    assert.equal((await read({view:"netlist",net:"GND",offset:1,limit:7,expected_snapshot:previous.snapshot_id})).total,2);
    raw=raw.replace("U1.01","U2.01");
    assert.equal((await read({view:"netlist",expected_snapshot:first.snapshot_id})).issue,"pcb_observation_changed");
    for (const broken of [raw.replace("*END*",""),raw.replace("*SIGNAL* EMPTY","*SIGNAL* GND"),
        raw.replace("U2.01 U.1.2","an unexpected comment")]) {
        const r=observationHost([],{pcb_Net:{getNetlist:async()=>broken}});
        assert.equal((await r({view:"netlist"})).issue,"pcb_netlist_format");
    }
});

test("PCB rule settings retain native units and distinguish direct selectors from conflicts",async()=>{
    const rows=[["RULE_TEMPLATE","template",{name:"T"}],["RULE","r",{ruleType:"space",ruleName:"Nominal",ruleState:1,
        ruleContext:{value:5,profile:{data:"data:omit"}}}],["RULE_SELECTOR",'["RULE_SELECTOR",["NET","G"]]',
        {ruleOrder:4,ruleKeyValue:{space:["Nominal",null]}}],["RULE_SELECTOR",'["RULE_SELECTOR",["NET","wrong"]]',
        {ruleSelect:["NET","G"],ruleKeyValue:{space:"Tight"}}]];
    const read=observationHost(rows);
    const filters={view:"rules",rule_type:"space",rule_name:"Nominal"};
    const result=await read(filters);
    assert.equal(result.total,2);assert.equal(result.items[0].context_status,"partial");
    assert.deepEqual(result.items[0].context_values,[{path:["value"],value:5}]);
    assert.equal(result.items[0].state,"default");
    const direct=await read({view:"rules",net:"G"});
    assert.equal(direct.total,1);assert.equal(direct.coverage.unresolved_selectors,1);
    assert.equal(direct.items[0].assignment,"named_with_native_options");
    for(const changed of [{rule_name:"Other"},{rule_type:"Other"},{id:"other"},{net:""}])
        assert.equal((await read({...filters,...changed,expected_snapshot:result.snapshot_id})).issue,"pcb_observation_changed");
    rows[1][2].ruleState=2;
    assert.equal((await read({...filters,expected_snapshot:result.snapshot_id})).issue,"pcb_observation_changed");
});

test("net object review separates logical lookup from board source, reused pad IDs and length disagreement",async()=>{
    const part=(t,id,net,layer,parent)=>object({PrimitiveType:t,PrimitiveId:id,Net:net,Layer:layer,ParentComponentPrimitiveId:parent});
    const objects=[part("Line","a","G",1,null),part("Via","v","G",undefined,null),
        part("ComponentPad","p","G",1,"U1"),part("ComponentPad","p","G",1,"U2"),part("Poured","result",undefined,2,null)];
    const rows=[["LINE","a",{layerId:1,netName:"G"}],["VIA","v",{netName:"other"}],["PAD","p",{layerId:12,netName:"G"}],
        ["LINE","b",{layerId:2,netName:"G"}]];
    const read=observationHost(rows,{pcb_Net:{getAllNetsName:async()=>["G"],getAllPrimitivesByNet:async()=>objects,
        getNet:async()=>({net:"G",length:4}),getNetLength:async()=>6}});
    const all=await read({view:"net_objects",net:"G"});
    assert.equal(all.total,7);assert.equal(all.length_measurement.status,"native_values_conflict");
    assert.equal(all.length_measurement.unit,"native_unspecified");assert.equal(all.electrical_verified,false);
    assert.equal(all.items.find(r=>r.id==="a").evidence,"id_type_net_agree");
    assert.equal(all.items.find(r=>r.id==="v").evidence,"net_conflict");
    assert.equal(all.items.find(r=>r.id==="b").evidence,"source_only");
    assert.equal(all.items.filter(r=>r.id==="p" && r.evidence==="identity_ambiguous").length,2);
    assert.equal((await read({view:"net_objects",net:"G",layer:12})).items[0].source_record,"PAD");
    assert.equal((await read({view:"net_objects",net:"G",layer:12,expected_snapshot:all.snapshot_id})).issue,"pcb_observation_changed");
    assert.equal((await read({view:"net_objects",net:"absent"})).issue,"pcb_net_not_observed");
    objects.pop();
    assert.equal((await read({view:"net_objects",net:"G",expected_snapshot:all.snapshot_id})).issue,"pcb_observation_changed");
});

test("component bounds queries only the displayed IDs and leaves missing or inverted boxes unknown",async()=>{
    const calls=[],base={PrimitiveType:"Component",Layer:1,Footprint:{uuid:"foot"}};
    const parts=["a","b","c"].map(id=>object({...base,PrimitiveId:id,Designator:id}));
    const read=observationHost([["COMPONENT","a",{}],["COMPONENT","b",{}]],{pcb_PrimitiveComponent:{getAll:async()=>parts},
        pcb_Primitive:{getPrimitivesBBox:async ([id])=>{calls.push(id);return id==="a"?{minX:-3,minY:1,maxX:4,maxY:2}:
            id==="b"?{minX:6,minY:0,maxX:2,maxY:2}:undefined;}}});
    const first=await read({view:"component_bounds",limit:1});
    assert.deepEqual(calls,["a"]);assert.deepEqual(first.items[0].bbox_mil,{min_x:-3,min_y:1,max_x:4,max_y:2});
    const next=await read({view:"component_bounds",offset:1,expected_snapshot:first.snapshot_id});
    assert.equal((await read({view:"component_bounds",layer:1,expected_snapshot:first.snapshot_id})).issue,"pcb_observation_changed");
    assert.deepEqual(next.items.map(r=>[r.bounds_status,r.bbox_mil]),[["invalid",null],["unavailable",null]]);
    assert.equal(next.items[1].source_component,"missing");
});

test("pad links bind ownership and preserve duplicate numbers, missing names and nonplated unnumbered holes",async()=>{
    const f=padLinkHost();
    f.component("A","U1",[["Ap",1,"SIG"],["Aq","1",""],["Ah","","",{Hole:["ROUND",40,40],Layer:12,Metallization:false}],
        ["Astale","01","OTHER"],["Au","4",undefined],["floating","5","N"]]);
    f.component("B","U2",[["Bp","1","GND"]]);
    for (const [owner,num,local,net] of [["A","1","p","SIG"],["A",1,"q",""],["A","","h",""],
        ["A","1","stale","SIG"],["A","4","u","SIG"],["A","5","local5","N"],["B","1","p","GND"]]) f.mapping(owner,num,local,net);
    f.record("PAD","MH",{num:"",netName:"",plated:false,layerId:12,hole:{holeType:"ROUND",width:22,height:22}});
    const all=await f.read();
    assert.match(all.snapshot_id,/^[a-f0-9]{64}$/);
    assert.equal(all.electrical_verified,false);
    const row=(cid,pad)=>all.items.find(r=>r.kind==="component_pad" && r.component_id===cid && r.id===pad);
    assert.equal(row("A","Ap").status,"number_ambiguous");
    assert.equal(row("A","Ap").native_same_number,2);
    assert.equal(row("B","Bp").status,"owner_id_number_net_agree");
    assert.equal(row("B","Bp").source_local_id,"p");
    assert.equal(row("A","Ah").unplated_round_hole,true);
    assert.equal(row("A","Ah").status,"unnumbered_native_pad");
    assert.equal(row("A","Astale").status,"number_conflict");
    assert.equal(row("A","Au").status,"net_unknown");
    assert.equal(row("A","floating").status,"no_source_match");
    assert.ok(all.items.some(r=>r.kind==="source_mapping" && r.source_local_id==="local5"));
    assert.ok(all.items.some(r=>r.kind==="source_pad" && r.unplated_round_hole && r.source_number===""));
    const filter={component_id:"A",id:"q",net:""};
    assert.equal((await f.read({...filter,expected_snapshot:all.snapshot_id})).issue,"pad_links_changed");
    const scoped=await f.read(filter);
    assert.deepEqual(scoped.items,[row("A","Aq")]);
    assert.equal((await f.read({...filter,net:null,expected_snapshot:scoped.snapshot_id})).issue,"pad_links_changed");
});

test("a known instance with no native pads remains distinguishable from an unknown instance",async()=>{
    const f=padLinkHost();f.component("empty","J1",[]);f.record("COMPONENT","source-only",{});
    const known=await f.read({component_id:"empty"}),unlisted=await f.read({component_id:"source-only"});
    assert.equal(known.items[0].status,"native_pad_list_empty");assert.equal(known.items[0].native_component_observed,true);
    assert.equal(unlisted.items[0].status,"source_component_not_in_getter_list");
    assert.equal((await f.read({component_id:"absent"})).total,0);
});

test("pad links do not infer assignment from a missing or contradictory parent, mapped net, or nonunique ID",async()=>{
    const f=padLinkHost();
    f.component("A","Q1",[["Am","1","VCC",{ParentComponentPrimitiveId:"B"}],["Ad","2","SIG"],["Ad","2","SIG"],
        ["An","3","STALE"],["hole","","",{Layer:12,Hole:["ROUND",4,40],Metallization:false}]]);
    for (const [local,num,net] of [["m","1","VCC"],["d","2","SIG"],["n","3","GOOD"]]) f.mapping("A",num,local,net);
    f.mapping("gone","","ghost",null);
    const result=await f.read();
    assert.equal(result.items.find(r=>r.id==="Am").status,"native_parent_conflict");
    assert.equal(result.items.find(r=>r.id==="Ad").status,"native_id_missing_or_ambiguous");
    assert.equal(result.items.find(r=>r.id==="hole").unplated_round_hole,null);
    assert.ok(result.items.some(r=>r.kind==="source_mapping" && r.component_id==="gone"));
    const conflicts=await f.read({net:"GOOD",designator:"Q1"});
    assert.equal(conflicts.items.length,1);
    assert.equal(conflicts.items[0].status,"net_conflict");
    assert.equal(conflicts.items[0].native_net,"STALE");
});

test("pad links reject another source or changed native observation when continuing, with zero mutations",async()=>{
    const f=padLinkHost();
    const pins=f.component("A","Q1",[["Ap","01","N"],["Aq","1","N"]]);
    f.mapping("A","01","p","N");f.mapping("A","1","q","N");
    const a=await f.read({limit:1}),b=await f.read({offset:1,expected_snapshot:a.snapshot_id,limit:1});
    assert.notEqual(a.items[0].id,b.items[0].id);
    assert.equal(a.snapshot_id,b.snapshot_id);
    pins[1].getState_Net=()=>"C";
    assert.equal((await f.read({offset:1,expected_snapshot:a.snapshot_id})).issue,"pad_links_changed");
    const source=f.source();
    let calls=0;
    f.api.sys_FileManager.getDocumentSource=async()=>++calls===1?source:source+'\n{"type":"NET","id":"N2"}||{}|';
    assert.equal((await f.read()).issue,"pad_links_changed");
    f.api.sys_FileManager.getDocumentSource=async()=>source.replace('"uuid":"pcb"','"uuid":"other"');
    assert.equal((await f.read()).issue,"pad_links_unavailable");
    assert.deepEqual((await padLinkHost().read()).items,[]);
});

test("component via requires unique full ID, repeated local terminal, native owner, layer and net",async()=>{
    const f=padLinkHost();f.component("ab","U",[["ab1","01","S"]]);f.mapping("ab","01","1","S");
    f.mapping("ab","v","v","G");f.mapping("ab","m","m","X");
    f.vias.push(object({PrimitiveId:"abv",Net:"G"}),object({PrimitiveId:"direct",Net:"S"}));
    f.record("VIA","direct",{});
    const summary={primitiveId:"abv",type:"Via",componentId:"ab",net:"G",layerId:12};
    f.summaries.push(summary,{primitiveId:"direct",type:"Via",net:"S",layerId:12});
    let r=await f.read(),v=r.items.find(row=>row.kind==="component_via");
    assert.equal(v.status,"component_via_id_net_agree");assert.equal(v.native_number,null);
    assert.equal(v.source_local_id,"v");
    assert.deepEqual([r.coverage.native_vias,r.coverage.matched_component_pads,r.coverage.matched_component_vias,
        r.coverage.exact_id_pairs,r.coverage.unmatched_source_mappings],[2,1,1,2,1]);
    assert.equal(r.items.find(row=>row.source_local_id==="m").status,"no_native_instance_id_match");
    assert.ok(!r.items.some(row=>row.id==="direct"));
    summary.componentId="other";
    assert.equal((await f.read({expected_snapshot:r.snapshot_id})).issue,"pad_links_changed");
    assert.equal((await f.read()).items.find(row=>row.kind==="component_via").status,"native_parent_conflict");
    summary.componentId="ab";summary.layerId=1;
    assert.equal((await f.read()).items.find(row=>row.kind==="component_via").status,"via_summary_unverified");
    summary.layerId=12;summary.net="S";
    assert.equal((await f.read()).items.find(row=>row.kind==="component_via").status,"net_conflict");
    summary.net="G";f.component("a","J",[]);f.mapping("a","bv","bv","G");
    r=await f.read();
    assert.equal(r.items.find(row=>row.kind==="component_via").status,"source_instance_id_ambiguous");
    assert.equal(r.coverage.matched_component_vias,0);
});

test("wrong tab, mismatched PCB and a switch during a read", async () => {
    const api = host();
    api.dmt_SelectControl.getCurrentDocumentInfo = async () => ({...doc, documentType:12});
    assert.equal((await inspect(input({view:"layers"}), "project", api)).issue, "no_active_pcb");
    assert.equal((await inspect(input({view:"layers", pcb_id:"another"}), "project", host())).issue, "pcb_changed");
    const switching = host();
    switching.pcb_Layer = {getAllLayers:async () => {
        switching.dmt_SelectControl.getCurrentDocumentInfo = async () => ({...doc, tabId:"new"});
        return [{id:11, name:"border"}];
    }};
    assert.deepEqual(await inspect(input({view:"layers"}), "project", switching), {issue:"pcb_changed"});
});

test("outline keeps a curved path separate from the unfiltered bounds", async () => {
    const path = [0, 0, "L", 20, 12, "ARC", 90, 1, 2];
    const base = {Layer:11, PrimitiveLock:false, Net:"", LineWidth:1};
    const line = object({...base, PrimitiveId:"z", PrimitiveType:"LINE", StartX:4, StartY:2, EndX:0, EndY:0});
    const poly = object({...base, PrimitiveId:"a", PrimitiveType:"POLYLINE",
        Polygon:{getSource:() => path}});
    const bounds = {minX:-1, minY:-1, maxX:21, maxY:13};
    const api = host({
        pcb_PrimitiveLine:{getAll:async (_net, layer) => { assert.equal(layer, 11); return [line]; }},
        pcb_PrimitiveArc:{getAll:async () => []},
        pcb_PrimitivePolyline:{getAll:async () => [poly]},
        pcb_Primitive:{getPrimitivesBBox:async ids => {
            assert.deepEqual(ids.sort(), ["a", "z"]); return bounds;
        }}
    });
    const result = await inspect(input({view:"outline", id:"a"}), "project", api);
    assert.equal(result.total, 1);
    assert.deepEqual(result.items[0].path, path);
    assert.deepEqual(result.all_outline_primitives_bbox, bounds);
    assert.equal(result.closure_checked, false);
    assert.equal(result.geometry_unit, "mil");
});

test("track filters exclude other nets, outline and silkscreen even if the host returns them", async () => {
    const line = (id, layer, net) => object({PrimitiveId:id, PrimitiveType:"LINE", Layer:layer, Net:net,
        StartX:1, StartY:2, EndX:2, EndY:4, LineWidth:3, PrimitiveLock:false});
    const api = host({pcb_PrimitiveLine:{getAll:async () => [
        line("z",1,""), line("o",11,""), line("s",3,""), line("a",44,""), line("n",1,"GND")
    ]}});
    const result = await inspect(input({view:"tracks", net:"", limit:1}), "project", api);
    assert.equal(result.total, 2);
    assert.equal(result.next_offset, 1);
    assert.equal(result.items[0].id, "a");
});

test("footprint pads verify the exact owner and preserve hole dimensions", async () => {
    const state = {PrimitiveId:"pad-1", PrimitiveType:"COMPONENT_PAD", ParentComponentPrimitiveId:"part",
        PrimitiveLock:false, X:84, Y:100, Rotation:30, Layer:12, Net:"GND", PadNumber:"1",
        PadType:"THROUGH", Pad:["ELLIPSE", 80, 60], Hole:["SLOT", 20, 40], Metallization:true};
    const part = {...object({PrimitiveId:"part"}), getAllPins:async () => [object(state)]};
    const api = host({pcb_PrimitiveComponent:{get:async () => part}});
    const request = input({view:"pads", component_id:"part", net:"GND"});
    const first = await inspect(request, "project", api);
    assert.deepEqual(first.items[0].hole, ["SLOT", 20, 40]);
    assert.equal(first.items[0].rotation, 30);
    state.ParentComponentPrimitiveId = "other";
    assert.equal((await inspect(request, "project", api)).issue, "invalid_data");
});

test("cached DRC avoids a fresh check and preserves the host total independently of the page", async () => {
    const source = {getDocumentSource:async () => '{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"pcb"}|\n'};
    const api = host({sys_FileManager:source, pcb_Drc:{getDrcResult:async () => ({state:"failed", totalCount:2,
        failedItems:0, checkedAt:49, violations:[{globalIndex:"one"}, {globalIndex:"two"}]})}});
    const first = await drc(input({mode:"last", limit:1}), "project", api);
    const result = await drc(input({mode:"last", offset:1, limit:1, batch_id:first.batch_id}), "project", api);
    assert.deepEqual(result.items, [{globalIndex:"two"}]);
    assert.equal(result.checked_at, 49);
    assert.equal(result.reported_violations, 2);
    assert.equal(result.total, 2);
    const interrupted = host({sys_FileManager:source, pcb_Drc:{checkDetailed:async () => {throw {code:"INCOMPLETE_RESULT"};}}});
    assert.equal((await drc(input({mode:"run"}), "project", interrupted)).issue, "incomplete_drc");
});

test("board pad widths are taken from matching source geometry, never inferred from a mixed native tuple", async()=>{
    const raw={PrimitiveId:"pad",PrimitiveType:"Pad",PrimitiveLock:false,X:400,Y:400,Rotation:0,
        Layer:12,Net:"",PadNumber:"MH",PadType:0,Pad:["ELLIPSE",3.048,120],Hole:["ROUND",90],Metallization:false};
    const row={num:"MH",centerX:400,centerY:400,layerId:12,plated:false,defaultPad:{padType:"ELLIPSE",width:120,height:120}};
    const record='{"type":"PAD","id":"pad"}||'+JSON.stringify(row);
    const source='{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"pcb"}|\n'+record;
    const query=async s=>inspect(input({view:"pads"}),"project",host({
        pcb_PrimitivePad:{getAll:async()=>[object(raw)]},
        sys_FileManager:{getDocumentSource:async()=>s}
    }));
    const a=(await query(source)).items[0];
    assert.deepEqual(a.default_pad_mil,{type:"ELLIPSE",width:120,height:120});
    assert.deepEqual(a.default_pad_evidence,{status:"matched",reason:"matching_mixed_ellipse"});
    assert.deepEqual(a.shape,raw.Pad);
    assert.equal(a.shape_units,"raw_native_unverified");
    for(const bad of [null,source.replace("400","0"),source.replace('"pcb"','"wrong"'),source+"|\n"+record]){
        assert.equal((await query(bad)).items[0].default_pad_mil,null);
    }
    for (const [diameter,width] of [[122,3.099],[123,3.124]]) {
        raw.Pad=["ELLIPSE",width,diameter];
        const adjusted=source.replaceAll("120",String(diameter));
        const r=(await query(adjusted)).items[0];
        assert.deepEqual(r.default_pad_mil,{type:"ELLIPSE",width:diameter,height:diameter});
        assert.deepEqual(r.default_pad_evidence,{status:"matched",reason:"matching_rounded_mixed_ellipse"});
        const ellipse=adjusted.replace('"width":'+diameter,'"width":'+(diameter-0.001));
        assert.equal((await query(ellipse)).items[0].default_pad_mil,null);
        raw.Pad[1]+=0.001;
        assert.equal((await query(adjusted)).items[0].default_pad_mil,null);
    }
});

function padInventory(){
    const pad={PrimitiveId:"pad",PrimitiveType:"Pad",PrimitiveLock:false,X:20,Y:5,Rotation:0,
        Layer:12,Net:"P",PadNumber:"01",PadType:0,Pad:["RECT",30,40],Hole:null,Metallization:true};
    const native={centerX:20,centerY:5,layerId:12,num:"01",plated:true,defaultPad:{padType:"RECT",width:30,height:40}};
    const encode=(records,id="pcb",time=0)=>[
        JSON.stringify({type:"DOCHEAD"})+"||"+JSON.stringify({uuid:id,docType:"PCB",updateTime:time}),
        ...records.map(r=>JSON.stringify({type:"PAD",id:"pad"})+"||"+JSON.stringify(r))
    ].join("|\n");
    const query=async(pads,source,args={})=>inspect(input({view:"pads",...args}),"project",host({
        pcb_PrimitivePad:{getAll:async(...filter)=>{assert.deepEqual(filter,[]);return pads.map(object);}},
        sys_FileManager:{getDocumentSource:typeof source==="function"?source:async()=>source}
    }));
    return {pad,native,encode,query};
}
test("a direct OVAL pad needs matching shape, both nominal source dimensions and a complete native tuple",async()=>{
    const {pad,native,encode,query}=padInventory();
    const inspect=async(tuple,tag="OVAL")=>{
        const source=encode([{...native,defaultPad:{padType:tag,width:60,height:28}}]);
        return (await query([{...pad,Pad:tuple}],source)).items[0];
    };
    const exact=await inspect(["OVAL",60,28]);
    assert.deepEqual(exact.default_pad_mil,{type:"OVAL",width:60,height:28});
    assert.deepEqual(exact.default_pad_evidence,{status:"matched",reason:"matching_source_dimensions"});
    for(const [tuple,tag,reason] of [
        [["OVAL",28,60],"OVAL","dimension_encoding_unverified"],
        [["OVAL",1.524,28],"OVAL","dimension_encoding_unverified"],
        [["OVAL",60,28,0],"OVAL","shape_unverified"],
        [["OVAL",60,28],"OBLONG","shape_unverified"],
        [["OVAL",60,28],"ROUND","shape_unverified"],
        [["OVAL",60,28],"RECT","shape_mismatch"]
    ]){
        const r=await inspect(tuple,tag);
        assert.equal(r.default_pad_mil,null);
        assert.equal(r.default_pad_evidence.reason,reason);
    }
});
test("pad dimensions separate contradicted identifiers and shapes from unknown native unit encodings",async()=>{
    const {pad,native,encode,query}=padInventory();
    for(const [getter,source,status,reason] of [
        [{},{}, "matched","matching_source_dimensions"],
        [{PadNumber:"1"},{num:1}, "matched","matching_source_dimensions"],
        [{},{num:1}, "conflict","number_mismatch"],
        [{},{layerId:1}, "conflict","layer_mismatch"],
        [{},{centerY:6}, "conflict","center_mismatch"],
        [{},{plated:false}, "conflict","plating_mismatch"],
        [{Pad:["ELLIPSE",30,40]},{}, "conflict","shape_mismatch"],
        [{PrimitiveType:"ComponentPad"},{}, "conflict","owner_mismatch"],
        [{Pad:["RECT",60,40]},{}, "unavailable","dimension_encoding_unverified"],
        [{Pad:["CUSTOM",30,40]},{}, "unavailable","shape_unverified"],
        [{},{defaultPad:{padType:"RECT",width:0,height:40}}, "unavailable","dimensions_unverified"]
    ]){
        const r=(await query([{...pad,...getter}],encode([{...native,...source}]))).items[0];
        assert.deepEqual(r.default_pad_evidence,{status,reason});
        assert.deepEqual(r.default_pad_mil,status==="matched"?{type:"RECT",width:30,height:40}:null);
    }
});
test("pad identity ambiguity is detected before filtering and paging and retains individual native rows",async()=>{
    const {pad,native,encode,query}=padInventory();
    const embedded={...pad,Layer:1,X:900,Net:"N",PrimitiveType:"ComponentPad"};
    for(const inventory of [[pad,embedded],[embedded,pad]]){
        const result=await query(inventory,encode([native]),{id:"pad",limit:1});
        assert.equal(result.total,2);
        assert.equal(result.next_offset,1);
        assert.equal(result.items[0].kind,"ComponentPad");
        for(const row of [result.items[0],(await query(inventory,encode([native]),{net:"P",layer:12})).items[0]]){
            assert.equal(row.default_pad_mil,null);
            assert.deepEqual(row.default_pad_evidence,{status:"unavailable",reason:"duplicate_native_id"});
        }
    }
    const duplicate=await query([pad],encode([native,native]));
    assert.equal(duplicate.items[0].default_pad_evidence.reason,"duplicate_source_id");
});
test("a moving source record, wrong PCB source or absent source never confirms native dimensions",async()=>{
    const {pad,native,encode,query}=padInventory();
    let reads=0;
    const moved=(await query([pad],()=>encode([reads++?{...native,centerX:21}:native]))).items[0];
    assert.deepEqual(moved.default_pad_evidence,{status:"unavailable",reason:"source_changed"});
    for(const source of [null,encode([native],"other"),"not a record"]){
        const r=(await query([pad],source)).items[0];
        assert.deepEqual(r.default_pad_evidence,{status:"unavailable",reason:"source_unavailable"});
    }
    const r=(await query([pad],()=>encode([native],"pcb",++reads))).items[0];
    assert.equal(r.default_pad_evidence.status,"matched");
});
test("invalid track IDs, layer types and malformed geometry cannot become apparently valid inventory",async()=>{
    const base={PrimitiveId:"line",PrimitiveType:"Line",PrimitiveLock:false,Layer:1,Net:"",
        StartX:1,StartY:2,EndX:2,EndY:3,LineWidth:1};
    for(const patch of [{PrimitiveId:" "},{Layer:"15"},{Layer:15.5},{StartX:NaN},{LineWidth:-1}]){
        const r=await inspect(input({view:"tracks"}),"project",host({
            pcb_PrimitiveLine:{getAll:async()=>[object({...base,...patch})]}
        }));
        assert.equal(r.issue,"invalid_data");
        assert.equal(r.items,undefined);
    }
});
test("summary distinguishes returned net entries from named nets and rejects unlocatable inventory",async()=>{
    const h=host({
        pcb_Layer:{getAllLayers:async()=>[{id:1}]},pcb_Net:{getAllNetsName:async()=>["","P"]},
        pcb_Document:{getCanvasOrigin:async()=>({offsetX:0,offsetY:-3})}
    });
    for(const key of ["Component","Pad","Line","Arc","Polyline","Via","Pour","String"])
        h["pcb_Primitive"+key]={getAllPrimitiveId:async()=>[]};
    const read=()=>inspect(input({view:"summary"}),"project",h);
    const good=await read();
    assert.equal(good.items[0].nets,2);
    assert.equal(good.items[0].named_nets,1);
    h.pcb_PrimitiveLine.getAllPrimitiveId=async()=>[null];
    assert.equal((await read()).issue,"invalid_data");
    h.pcb_PrimitiveLine.getAllPrimitiveId=async()=>[];
    h.pcb_Document.getCanvasOrigin=async()=>({offsetY:3});
    assert.equal((await read()).issue,"invalid_data");
});
