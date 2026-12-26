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
    assert.deepEqual(a.shape,raw.Pad);
    assert.equal(a.shape_units,"raw_native_unverified");
    for(const bad of [null,source.replace("400","0"),source.replace('"pcb"','"wrong"'),source+"|\n"+record]){
        assert.equal((await query(bad)).items[0].default_pad_mil,null);
    }
});
