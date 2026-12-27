const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {webcrypto} = require("node:crypto");

const sourceCode = ["pcb_guard.js", "source_guard.js", "pcb_drc.js"]
    .map(name => readFileSync(join(__dirname, "..", "editor", name), "utf8")).join("\n");
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const observe = new AsyncFunction("req", "uuid", "eda", "globalThis", "crypto", sourceCode);
const cache = () => ({state:"failed", failedItems:0, totalCount:3, checkedAt:127,
    violations:["a","b","c"].map((globalIndex,i) => ({globalIndex, position:{x:i,y:2}, layerIds:[1,3]}))});
const source = (id, body="row|", revision=0) =>
    '{"type":"DOCHEAD"}||' + JSON.stringify({docType:"PCB",uuid:id,version:revision}) + "|\n" + body;

function fixture({project="project", pcb="board"}={}) {
    const doc = {documentType:3, parentProjectUuid:project, uuid:pcb, tabId:"tab"};
    const calls = [];
    const f = {cached:cache(), fresh:cache(), source:() => source(pcb), doc};
    const globals = {crypto:webcrypto, TextEncoder};
    const host = {
        dmt_SelectControl:{getCurrentDocumentInfo:async () => ({...f.doc})},
        dmt_Pcb:{getCurrentPcbInfo:async () => ({uuid:pcb,parentProjectUuid:project})},
        sys_FileManager:{getDocumentSource:async () => {calls.push("source"); return f.source();}},
        pcb_Drc:{
            checkDetailed:async () => {calls.push("refresh"); return f.fresh;},
            getDrcResult:async () => {calls.push("cache"); return f.cached;}
        }
    };
    return Object.assign(f, {calls,host,globals, read:(args={}) =>
        observe({input:{mode:"last",offset:0,limit:1,pcb_id:pcb,...args}},project,host,globals,{subtle:null})});
}

test("fresh run reads cache and board source; run to last to last preserves the complete observation", async () => {
    const f = fixture();
    let reads = 0;
    f.source = () => source("board","row|",reads++);
    const first = await f.read({mode:"run"});
    assert.match(first.batch_id, /^[a-f0-9]{64}$/);
    assert.equal(first.source_stable,true);
    assert.equal(first.items[0].globalIndex,"a");
    assert.deepEqual(f.calls,["source","refresh","cache","source"]);
    const second = await f.read({offset:first.next_offset,batch_id:first.batch_id});
    const third = await f.read({offset:second.next_offset,batch_id:second.batch_id});
    assert.equal(third.items[0].globalIndex,"c");
    assert.equal(third.next_offset,null);
    assert.equal(third.batch_id,first.batch_id);
    assert.equal(f.calls.filter(x=>x==="refresh").length,1);
});

test("continuations bind the entire original order and contents including rows outside this page", async () => {
    for (const change of [
        f => {f.cached.violations[2].position.y++;},
        f => {f.cached.violations.reverse();},
        f => {f.cached.violations[0].layerIds.reverse();},
        f => {f.cached.checkedAt++;}, f => {f.cached.state="incomplete";},
        f => {f.cached.failedItems++;}, f => {f.cached.totalCount++;},
        f => {f.cached.groups=[{name:"width",count:1}];},
        f => {f.source=()=>source("board","new geometry|");}
    ]) {
        const f = fixture(), first = await f.read();
        change(f);
        const next = await f.read({offset:1,batch_id:first.batch_id});
        assert.equal(next.issue,"drc_batch_changed");
        assert.equal(next.items,undefined);
        assert.equal(f.calls.includes("refresh"),false);
    }
    const f = fixture(), first = await f.read();
    const row = f.cached.violations[1];
    f.cached.violations[1] = {position:{y:2,x:1},layerIds:row.layerIds,globalIndex:"b"};
    assert.equal((await f.read({offset:1,batch_id:first.batch_id})).batch_id,first.batch_id);
    for (const target of [{project:"elsewhere"},{pcb:"other"}]) {
        assert.equal((await fixture(target).read({offset:1,batch_id:first.batch_id})).issue,"drc_batch_changed");
    }
});

test("source identity and content are required on cached and fresh paths, stale refresh is rejected", async () => {
    for (const mode of ["last","run"]) {
        const f = fixture();
        let count = 0;
        f.source = () => source("board",String(++count));
        assert.equal((await f.read({mode})).issue,"drc_source_changed");
        for (const invalid of [source("elsewhere"),'{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"board"}\nrow|', ""]) {
            f.calls.length=0;
            f.source=()=>invalid;
            assert.equal((await f.read({mode})).issue,"drc_source_unavailable");
            assert.equal(f.calls.includes("refresh"),false);
        }
    }
    const f = fixture();
    f.cached.checkedAt++;
    assert.equal((await f.read({mode:"run"})).issue,"drc_result_changed");
    f.host.pcb_Drc.checkDetailed = async () => {
        f.doc.tabId="other";
        return f.fresh;
    };
    assert.equal((await f.read({mode:"run"})).issue,"pcb_changed");
});

test("continuations require a batch, cannot refresh and cannot proceed without a check timestamp", async () => {
    const f = fixture();
    for (const args of [{mode:"run",offset:1}, {mode:"run",batch_id:"a".repeat(64)}, {offset:1}]) {
        assert.equal((await f.read(args)).issue,"invalid_drc_page");
    }
    assert.deepEqual(f.calls,[]);
    for (const checkedAt of [null,0,undefined]) {
        f.cached.checkedAt = checkedAt;
        const first = await f.read();
        assert.equal(first.batch_id,null);
        assert.equal(first.state,"failed");
        assert.equal(first.reported_violations,3);
        assert.equal((await f.read({offset:1,batch_id:"a".repeat(64)})).issue,"drc_batch_changed");
    }
    delete f.globals.crypto;
    assert.equal((await f.read({mode:"run"})).issue,"drc_digest_unavailable");
    assert.equal(f.calls.includes("refresh"),false);
});

test("DRC preserves quoted header separators and refuses duplicate identity fields before refreshing",async()=>{
    const f=fixture(),raw=(outer,inner)=>outer+"||"+inner+"|\nrecord|";
    const outer=JSON.stringify({type:"DOCHEAD",comment:'literal "||" in header'}),
        inner=JSON.stringify({uuid:"board",docType:"PCB",note:"left||right"});
    f.source=()=>raw(outer,inner);
    const first=await f.read({mode:"run"});
    assert.equal(first.state,"failed");
    assert.equal((await f.read({offset:1,batch_id:first.batch_id})).batch_id,first.batch_id);
    for(const invalid of [raw(outer,'{"uuid":"other","uuid":"board","docType":"PCB"}'),
        raw('{"type":"foreign","type":"DOCHEAD"}',inner)]){
        f.calls.length=0;f.source=()=>invalid;
        assert.equal((await f.read({mode:"run"})).issue,"drc_source_unavailable");
        assert.equal(f.calls.includes("refresh"),false);
    }
});

test("malformed, partial and excessive native data remain distinguishable", async () => {
    for (const [field,value] of [["violations",[null]],["violations",[{}]],["checkedAt","x"],
        ["violations",[{globalIndex:"x",position:{x:1}}]],["violations",[{globalIndex:"x",layerIds:["1"]}]],
        ["groups",[{name:"width",count:-1}]],["failedItems",-1],["totalCount",1.5],["state","other"]]) {
        const f = fixture();
        f.cached[field] = value;
        assert.equal((await f.read()).issue,"invalid_drc");
    }
    const f = fixture();
    f.cached.state="incomplete";
    f.cached.failedItems=3;
    f.cached.totalCount=20;
    const partial = await f.read();
    assert.equal(partial.total,3);
    assert.equal(partial.reported_violations,20);
    assert.equal(partial.failed_rules,3);
    f.cached.violations[2].explanation = "x".repeat(65537);
    assert.equal((await f.read()).issue,"drc_too_large");
    f.cached.violations = Array(32769);
    assert.equal((await f.read()).issue,"drc_too_large");
});
