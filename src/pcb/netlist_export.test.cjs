const test=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {webcrypto,createHash}=require("node:crypto");
const AsyncFunction=(async()=>{}).constructor;
const script=["pcb_guard","source_guard","pcb_netlist","../export/workbook","../export/transfer","pcb_export"]
    .map(n=>readFileSync(join(__dirname,"..","editor",n+".js"),"utf8")).join("\n");
const invoke=new AsyncFunction("req","uuid","eda","globalThis",script);
const source='{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"b","version":1}|\n{"type":"CANVAS"}||{}|';
const power=(clock="12:00:01")=>[
    "\uFEFF!PADS-POWERPCB-V9.0-MILS-CP936! Created by EasyEDA Pro V4.1.140.A",
    "*REMARK* 电源  -- 2026-01-01 "+clock,"*PART* ITEMS","U1 封装","J2 第二件","*NET*",
    "*SIGNAL* 电源"," U1.01  J2.a.b  ","*SIGNAL* EMPTY","*END* OF ASCII OUTPUT FILE",""
].join("\r\n");
function fixture(net,readSource=()=>source,maxBytes=4096){
    const doc={documentType:3,parentProjectUuid:"p",uuid:"b",tabId:"tab"};
    let read=0,sources=0;
    const eda={sys_FileManager:{getDocumentSource:async()=>readSource(++sources)},
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>({...doc})},
        dmt_Pcb:{getCurrentPcbInfo:async()=>({uuid:"b",parentProjectUuid:"p"})},
        pcb_Net:{getNetlist:async format=>{assert.equal(format,"PADS");return net(++read,doc);}}};
    return {run:()=>invoke({input:{pcb_id:"b",format:"pads_netlist_asc",max_bytes:maxBytes}},"p",eda,{crypto:webcrypto}),
        counts:()=>[read,sources]};
}
test("publishes the first native string exactly in UTF-8, keeping BOM, CP936 declaration, Unicode and clock",async()=>{
    const f=fixture(n=>power(n===1?"12:00:01":"12:00:02")),r=await f.run();
    const actual=Buffer.from(r.encoded,"base64"),expected=Buffer.from(power(),"utf8");
    assert.deepEqual(actual,expected);assert.deepEqual(f.counts(),[2,2]);assert.equal(r.size,expected.length);
    assert.equal(r.content.utf8_sha256,createHash("sha256").update(expected).digest("hex"));
    assert.equal(r.content.encoding,"UTF-8");assert.ok(Number.isSafeInteger(r.content.captured_at_unix_ms));
    assert.equal(r.content.declarations_repeat_equal,true);assert.equal(r.content.embedded_pcb_id,null);
    assert.deepEqual([r.content.recognized_part_rows,r.content.signals,r.content.declared_terminals,
        r.content.opaque_terminals,r.content.empty_signals],[2,2,2,1,1]);
    assert.equal(r.source_stability.active_tab_id,"tab");assert.equal(r.source_stability.body_equal,true);
});
test("supported PADS headers with an empty network section keep their original line endings and absence of BOM",async()=>{
    for(const head of ["*PADS-PCB*","*PADS2000*"]){
        const raw=head+"\r*NET*\r*END*";
        const r=await fixture(()=>raw).run();
        assert.deepEqual(Buffer.from(r.encoded,"base64"),Buffer.from(raw));assert.equal(r.content.signals,0);
    }
});
test("incomplete text, oversized UTF-8, unpaired surrogates and changed declarations yield no bytes",async()=>{
    const large="*PADS-PCB*\n*PART*\nU1 "+"名".repeat(50)+"\n*NET*\n*END*";
    for(const [net,limit,issue] of [
        [()=>power().replace("*END* OF ASCII OUTPUT FILE",""),4096,"pcb_netlist_format"],
        [()=>power().replace("封装","\ud800"),4096,"pcb_netlist_format"],
        [()=>large,large.length,"pads_export_size"],
        [n=>n===1?power():power().replace("U1.01","U1.1"),4096,"pads_export_changed"],
        [n=>n===1?power():power().replace("U1 封装","U1 替代封装"),4096,"pads_export_changed"]
    ]){
        const r=await fixture(net,undefined,limit).run();assert.equal(r.issue,issue);assert.equal(r.encoded,undefined);
    }
});
test("a changed board source or tab before completion discards the capture",async()=>{
    const changed=fixture(()=>power(),n=>n===1?source:source.replace('CANVAS','LAYER'));
    assert.equal((await changed.run()).issue,"export_revision_changed");
    const switched=fixture((n,doc)=>{if(n===2)doc.tabId="other";return power();});
    assert.deepEqual(await switched.run(),{issue:"pcb_changed"});
});
