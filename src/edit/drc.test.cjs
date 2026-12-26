const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {webcrypto,createHash} = require("node:crypto");

const script=["page","source_guard","drc"].map(f=>readFileSync(join(__dirname,"../editor",f+".js"),"utf8")).join("\n");
const invoke=new (async()=>{}).constructor("eda","req","uuid","globalThis","crypto",script);
const body='{"type":"CANVAS","id":"settings"}||{"originX":0,"originY":0}|';
const doc=(id,content=body,volatile=0)=>'{"type":"DOCHEAD"}||'+JSON.stringify({uuid:id,docType:"SCH_PAGE",version:volatile})+"|\n"+content;

function fixture(){
    const f={active:{uuid:"a",parentProjectUuid:"p",documentType:1,tabId:"t"},
        page:{uuid:"a",parentSchematicUuid:"s",name:"page"}, calls:[], groups:[], gate:true, sourceReads:0};
    f.source=()=>doc("a",body,++f.sourceReads);
    f.getGroups=()=>f.groups;
    const eda={dmt_SelectControl:{getCurrentDocumentInfo:async()=>({...f.active})},
        dmt_Schematic:{getCurrentSchematicPageInfo:async()=>({...f.page})},
        sys_FileManager:{getDocumentSource:async()=>f.source()},
        sch_Drc:{check:async(strict,panel,details)=>{
            assert.equal(strict,true);
            assert.equal(panel,false);
            f.calls.push(details?"details":"gate");
            return details?f.getGroups():f.gate;
        }}};
    f.host=eda;
    f.read=(args={})=>invoke(eda,{input:{page_id:"a",offset:0,limit:1,...args}},"p",{crypto:webcrypto},{});
    return f;
}

test("the strict gate is bracketed by two full reports and four stable-source observations",async()=>{
    const f=fixture(),r=await f.read();
    assert.deepEqual(f.calls,["details","gate","details"]);
    assert.equal(f.sourceReads,4);
    assert.equal(r.gate_passed,true);
    assert.equal(r.total,0);
    assert.deepEqual(r.items,[]);
    assert.equal(r.details_rechecked,true);
    assert.equal(r.detail_digest,createHash("sha256").update("[]").digest("hex"));
    assert.match(r.active_page_revision,/^[0-9a-f]{64}$/);
});

test("returning to the original tab does not join a different target's gate to the first page",async()=>{
    for (const when of ["details","gate"]){
        const f=fixture();
        f.host.sch_Drc.check=async(strict,panel,details)=>{
            f.calls.push(details?"details":"gate");
            if(f.calls.at(-1)===when){
                Object.assign(f.active,{uuid:"other",tabId:"tab2"});
                Object.assign(f.page,{uuid:"other",parentSchematicUuid:"other-schematic"});
            } else if(f.active.uuid==="other"){
                Object.assign(f.active,{uuid:"a",tabId:"t"});
                Object.assign(f.page,{uuid:"a",parentSchematicUuid:"s"});
            }
            return details?[]:true;
        };
        const r=await f.read();
        assert.equal(r.issue,"page_changed");
        assert.equal(r.gate_passed,undefined);
        assert.equal(f.calls.length,when==="details"?1:2);
    }
    for (const [object,key,newValue] of [["active","tabId","other"],["page","parentSchematicUuid","other"],["active","parentProjectUuid","other"]]){
        const f=fixture();
        f.getGroups=()=>{f[object][key]=newValue;return [];};
        assert.equal((await f.read()).issue,"page_changed");
    }
});

test("source edits during any native observation, wrong source and malformed headers discard the result",async()=>{
    for(const boundary of [2,3,4]){
        const f=fixture();
        f.source=()=>doc("a",++f.sourceReads===boundary?"changed geometry":body);
        assert.equal((await f.read()).issue,"drc_source_changed");
    }
    for(const value of [doc("other"), "", doc("a").replace('"SCH_PAGE"','"PCB"'),
        doc("a").replace('"uuid":"a"','"uuid":"other","uuid":"a"'),doc("a","\ud800")]){
        const f=fixture();f.source=()=>value;
        assert.equal((await f.read()).issue,"drc_source_unavailable");
        assert.deepEqual(f.calls,[]);
    }
});

test("complete details, including later groups and nested order, control the observation digest",async()=>{
    const f=fixture();
    f.groups=[{rule:"r",children:[{id:1},{id:2}]},{rule:"s",children:[{id:3}]}];
    const first=await f.read(), next=await f.read({offset:1});
    assert.deepEqual(first.items,[f.groups[0]]);
    assert.deepEqual(next.items,[f.groups[1]]);
    assert.equal(first.next_offset,1);
    assert.equal(first.detail_digest,next.detail_digest);
    f.groups=[{children:[{id:1},{id:2}],rule:"r"},f.groups[1]];
    assert.equal((await f.read()).detail_digest,first.detail_digest);
    f.groups[1].children[0].id=4;
    assert.notEqual((await f.read()).detail_digest,first.detail_digest);
    for(const mutate of [arr=>arr.reverse(),arr=>arr[0].children.reverse(),arr=>{arr[1].rule="changed";}]){
        const h=fixture(),g=[{rule:"r",children:[1,2]},{rule:"s"}];
        h.getGroups=()=>{if(h.calls.length===3)mutate(g);return g;};
        assert.equal((await h.read()).issue,"drc_result_changed");
    }
});

test("malformed and oversized reports or gates cannot return a passing observation",async()=>{
    for(const groups of [null,true,[null],[{}],[[]],[{rule:"r",x:NaN}],[{rule:"r",x:new Date()}]]){
        const f=fixture();f.groups=groups;
        assert.equal((await f.read()).issue,"invalid_drc");
    }
    const f=fixture();f.gate="true";
    assert.equal((await f.read()).issue,"invalid_drc");
    for(const groups of [Array(32769),[{description:"x".repeat(512*1024)}]]){
        const f=fixture();f.groups=groups;
        assert.equal((await f.read()).issue,"drc_too_large");
    }
    const h=fixture();h.host.sch_Drc.check=async()=>{throw Error("private");};
    assert.equal((await h.read()).issue,"drc_unavailable");
});
