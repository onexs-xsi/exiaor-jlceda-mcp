const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const run = new AsyncFunction("eda","req","uuid",
    ["page.js","schematic_index.js"].map(name => readFileSync(join(__dirname,name),"utf8")).join("\n"));

function sample() {
    const pages = ["输入","输出","空页","未取得"].map((name,i) =>
        ({name,uuid:"p"+i,parentSchematicUuid:"s"}));
    pages.push({uuid:"other",name:"输入",parentSchematicUuid:"unrelated"});
    const doc = {uuid:"p0",documentType:1,parentProjectUuid:"project",tabId:"active"};
    const placed = {type:"Component",primitiveId:"part",designator:"U1",x:10,y:-3,rotation:90,mirror:false};
    const flag = {type:"NetFlag",primitiveId:"flag",net:"CLK",x:1,y:2,rotation:0,mirror:false};
    const wire = {type:"Wire",primitiveId:"wire",net:"CLK",line:[[1,2],[3,2]]};
    const label = {type:"NetLabel",primitiveId:"label",net:"~CLK~",parentId:"wire",x:3,y:2};
    const regions = [], sources = [], local = [{...flag,componentType:"netport"}];
    const eda = {
        dmt_Schematic:{
            getCurrentSchematicPageInfo:async () => pages[0],
            getAllSchematicsInfo:async () => [{uuid:"s",name:"电源",parentProjectUuid:"project"},
                {uuid:"unrelated",name:"另一张图",parentProjectUuid:"project"}],
            getAllSchematicPagesInfo:async () => pages
        },
        dmt_SelectControl:{getCurrentDocumentInfo:async () => doc},
        sch_Document:{getElementsInRegion:async args => {
            regions.push(args);
            if (args.pageName === "未取得") return {ok:false,error:{code:"INTERNAL_ERROR"}};
            return {ok:true,value:args.pageName === "空页" ? [] : [flag,wire,placed,label]};
        }},
        sch_PrimitiveComponent:{getAll:async (_,cross) => cross ? [] : local},
        sch_SourcePrimitiveComponent:{get:async args => {
            sources.push(args);
            return {ok:true,value:{...placed,subPartName:args.pageName === "输入" ? "A" : "B",
                properties:{"Unique ID":"one",Device:"device",Extra:"unrelated property"},
                pins:[{pinId:"contact",pinNumber:"01",pinName:"CLK",x:10,y:-5}]}};
        }}
    };
    const read = (view,args={}) => run(eda,{input:{page_id:"p0",schematic_id:"s",view,...args}},"project");
    return {read,eda,doc,pages,regions,sources,local};
}

test("sibling addresses isolate repeated part and pin IDs; empty and failed pages stay distinct",async () => {
    const {read,regions,sources} = sample();
    const result = await read("parts",{designator:"U1"});
    assert.deepEqual(result.items.map(r => [r.page_id,r.component_id,r.unit,r.designator_relation]),
        [["p0","part","A","possible_multi_unit"],["p1","part","B","possible_multi_unit"]]);
    assert.deepEqual(result.coverage.pages.map(r => r.status),["included","included","included","unavailable"]);
    assert.equal(result.counts.parts,2);
    assert.ok(!JSON.stringify(result).includes("unrelated property"));
    assert.equal(regions.length,8);
    assert.equal(sources.length,4);
    assert.ok([...regions,...sources].every(r => r.schematicName === "电源" && r.projectId === "project"));
    assert.ok(sources.every(r => r.primitiveId === "part"));
    const pins = await read("pins",{component_id:"part",pin_number:"01"});
    assert.deepEqual(pins.items.map(r => [r.page_id,r.pin_id,r.x,r.y]),
        [["p0","contact",10,-5],["p1","contact",10,-5]]);
    assert.equal((await read("pins",{pin_number:"1"})).items.length,0);
});

test("group names, label originals, local port identity and same-name pages remain separate",async () => {
    const {read,local,sources} = sample();
    const nets = await read("nets",{net:"CLK"});
    assert.equal(nets.scope.electrical_connectivity_verified,false);
    assert.deepEqual(nets.items.map(n => [n.page_id,n.same_name_pages,n.wires,n.labels,n.symbols]),
        [["p0",2,1,0,1],["p1",2,1,0,1]]);
    const labels = await read("markers",{net:"~CLK~"});
    assert.ok(labels.items.every(r => r.wire_found && r.wire_net === "CLK"));
    assert.deepEqual((await read("markers",{net:"CLK"})).items.map(r => r.marker_type),["netport",null]);
    local[0].x++;
    assert.equal((await read("markers",{net:"CLK"})).items[0].marker_type,null);
    assert.equal(sources.length,0);
});

test("only the targeted page is read; changing observations exclude the page",async () => {
    const {read,eda,regions} = sample();
    const original = eda.sch_Document.getElementsInRegion;
    eda.sch_Document.getElementsInRegion = async args => {
        const result = await original(args);
        if (regions.length === 2) result.value[1] = {...result.value[1],line:[[1,2],[4,2]]};
        return result;
    };
    const wires = await read("wires",{target_page_id:"p1"});
    assert.deepEqual(wires.items,[]);
    assert.equal(wires.coverage.pages[1].reason,"region_changed");
    assert.equal(wires.coverage.not_requested,3);
    assert.deepEqual(regions.map(r => r.pageName),["输出","输出"]);
    assert.equal((await read("summary",{target_page_id:"other"})).issue,"page_missing");
    assert.equal((await read("pages",{schematic_id:"unrelated"})).issue,"tree_changed");
});

test("ambiguous addresses never drive a read, and losing the active tab invalidates the index",async () => {
    const {read,pages,regions,eda,doc} = sample();
    pages[1].name = pages[0].name;
    const report = await read("pages");
    assert.equal(report.items[0].reason,"ambiguous_page_name");
    assert.ok(regions.every(r => r.pageName !== pages[0].name));
    eda.sch_Document.getElementsInRegion = async () => {
        doc.tabId = "other";
        return {ok:true,value:[]};
    };
    assert.equal((await read("summary")).issue,"page_changed");
});

test("source disagreement leaves no invented pins; changing pin coordinates exclude the page",async () => {
    const {read,eda,sources} = sample();
    const original = eda.sch_SourcePrimitiveComponent.get;
    eda.sch_SourcePrimitiveComponent.get = async args => {
        const result = await original(args);
        if (args.pageName === "输入") result.value.primitiveId = "unexpected";
        else result.value.pins[0].x = sources.length;
        return result;
    };
    const pins = await read("pins");
    assert.deepEqual(pins.items,[]);
    assert.equal(pins.coverage.pages[0].detail_issues.source_mismatch,1);
    assert.equal(pins.coverage.pages[1].reason,"source_changed");
    assert.equal(pins.counts.parts,1);
    const parts = await read("parts",{target_page_id:"p0"});
    assert.equal(parts.items[0].pin_count,null);
    assert.equal(parts.items[0].detail_status,"source_mismatch");
});
