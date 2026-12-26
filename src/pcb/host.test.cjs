const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");

const script = name => readFileSync(join(__dirname, "..", "editor", name), "utf8");
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const withGuard = name => new AsyncFunction("req", "uuid", "eda",
    script("pcb_guard.js") + "\n" + script(name));
const inspect = new AsyncFunction("req","uuid","eda",["pcb_guard.js","pcb_source.js","pcb_inspect.js"].map(script).join("\n"));
const drc = withGuard("pcb_drc.js");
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
