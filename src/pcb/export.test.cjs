const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {deflateRawSync,deflateSync,crc32}=require("node:zlib");
const read = name => readFileSync(join(__dirname,"..","editor",name),"utf8");
const Async = Object.getPrototypeOf(async () => {}).constructor;
const run = new Async("eda","req","uuid",["pcb_guard.js","source_guard.js","pcb_export.js"].map(read).join("\n"));
const rawSource='{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"board","version":1}|\n{"type":"CANVAS"}||{}|\n';
const gerber=Buffer.from("G04 sample*\n%FSLAX45Y45*%\n%MOMM*%\nM02*\n");
function zip(payload=gerber,method=8,name="layer.gtl",size=payload.length) {
    const member=Buffer.from(name),body=method===8?deflateRawSync(payload):payload;
    const l=Buffer.alloc(30),c=Buffer.alloc(46),end=Buffer.alloc(22);
    l.writeUInt32LE(0x04034b50);l[4]=20;l.writeUInt16LE(method,8);l.writeUInt32LE(crc32(payload),14);
    l.writeUInt32LE(body.length,18);l.writeUInt32LE(size,22);l.writeUInt16LE(member.length,26);
    c.writeUInt32LE(0x02014b50);c[4]=20;l.copy(c,6,4,26);c.writeUInt16LE(member.length,28);
    end.writeUInt32LE(0x06054b50);end[8]=1;end[10]=1;end.writeUInt32LE(46+member.length,12);
    end.writeUInt32LE(l.length+member.length+body.length,16);
    return Buffer.concat([l,member,body,c,member,end]);
}
const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNo+A8AAgIBgG5WixMAAAAASUVORK5CYII=","base64");

function fixture(format, overrides = {}) {
    const calls = [];
    const doc = {uuid:"board",tabId:"tab",documentType:3,parentProjectUuid:"project"};
    const contents=format==="viewport_png"?png:format==="gerber_zip"?zip():Buffer.from("test file");
    const content = new Blob([contents]);
    const file = method => async (...args) => {
        calls.push([method,...args]);
        return overrides.makeBlob ? overrides.makeBlob(doc) : content;
    };
    const eda = {
        sys_FileManager:{getDocumentSource:overrides.source??(async()=>rawSource)},
        dmt_SelectControl:{getCurrentDocumentInfo:async () => ({...doc})},
        dmt_Pcb:{getCurrentPcbInfo:async () => ({uuid:"board",name:"Board",parentProjectUuid:"project"})},
        dmt_EditorControl:{getCurrentRenderedAreaImage:file("canvas")},
        pcb_ManufactureData:{getBomFile:file("bom"),getPickAndPlaceFile:file("placement"),getGerberFile:file("gerber")}
    };
    const input = {pcb_id:"board",format,max_bytes:1024,...overrides.input};
    return {calls,contents,invoke:() => run(eda,{input},"project")};
}
test("the requested native export only returns bytes from the selected PCB tab", async () => {
    const options = [
        ["viewport_png",["canvas","tab"]], ["bom_csv",["bom","materials","csv"]],
        ["pick_place_csv",["placement","placement","csv","mm"]],
        ["gerber_zip",["gerber","fabrication",false,"mm",{integerNumber:4,decimalNumber:5},
            {metallicDrillingInformation:true,nonMetallicDrillingInformation:true,drillTable:false,flyingProbeTestingFile:false}]]
    ];
    for (const [format,expected] of options) {
        const {calls,contents,invoke}=fixture(format);
        const result=await invoke();
        assert.equal(result.pcb.id,"board");
        assert.deepEqual(Buffer.from(result.encoded,"base64"),contents);
        assert.equal(result.source_stability.body_equal,true);
        assert.deepEqual(calls,[expected]);
    }
});
test("native revision comparison ignores volatile metadata and rejects actual content churn",async()=>{
    let reads=0;
    const stable=await fixture("bom_csv",{source:async()=>rawSource.replace('"version":1','"version":'+ ++reads)}).invoke();
    assert.ok(stable.encoded);
    reads=0;
    const changed=await fixture("bom_csv",{source:async()=>reads++?rawSource.replace("CANVAS","LINE"):rawSource}).invoke();
    assert.equal(changed.issue,"export_revision_changed");assert.equal(changed.encoded,undefined);
});
test("real deflate and stored Gerber members require format, terminator, length and CRC",async()=>{
    const check=async bytes=>fixture("gerber_zip",{makeBlob:()=>new Blob([bytes])}).invoke();
    for (const method of [0,8]){
        const r=await check(zip(gerber,method));
        assert.equal(r.content.entries[0].crc32,crc32(gerber));
        assert.equal(r.content.entries[0].unit,"mm");
        assert.equal((await check(zip(Buffer.from("not a Gerber"),method))).issue,"invalid_file");
    }
    assert.equal((await check(zip(gerber,8,"drilling.GDL"))).content.entries[0].kind,"gerber");
    assert.equal((await check(zip(Buffer.from("invalid"),8,"drilling.GDL"))).issue,"invalid_file");
    const wrong=zip(gerber,8,"layer.gbr",gerber.length-1);
    assert.equal((await check(wrong)).issue,"invalid_file");
    const crc=zip();crc[crc.readUInt32LE(crc.length-6)+16]^=1;
    assert.equal((await check(crc)).issue,"invalid_file");
    const partial=zip(Buffer.from("%FSLAX45Y45*%\n%MOMM*%"));
    assert.equal((await check(partial)).issue,"invalid_file");
});
test("PNG decompression validates the filter byte and exact output size",async()=>{
    const check=async bytes=>fixture("viewport_png",{makeBlob:()=>new Blob([bytes])}).invoke();
    assert.equal((await check(png)).content.inflated_bytes,3);
    const bad=raw=>{
        const packed=deflateSync(Buffer.from(raw)),chunk=Buffer.alloc(12+packed.length);
        chunk.writeUInt32BE(packed.length);chunk.write("IDAT",4);packed.copy(chunk,8);
        chunk.writeUInt32BE(crc32(chunk.subarray(4,-4)),chunk.length-4);
        return Buffer.concat([png.subarray(0,33),chunk,png.subarray(-12)]);
    };
    assert.equal((await check(bad([5,0,255]))).issue,"invalid_file");
    assert.equal((await check(bad([0,255]))).issue,"invalid_file");
});
test("mismatched PCB, concurrent switch, empty and oversized exports yield no bytes", async () => {
    const wrong=fixture("gerber_zip",{input:{pcb_id:"other"}});
    assert.deepEqual(await wrong.invoke(),{issue:"pcb_changed"});
    assert.deepEqual(wrong.calls,[]);
    const switched=fixture("viewport_png",{makeBlob:doc=>{doc.tabId="next";return new Blob(["old"]);}});
    assert.deepEqual(await switched.invoke(),{issue:"pcb_changed"});
    const empty=await fixture("bom_csv",{makeBlob:()=>new Blob([])}).invoke();
    assert.equal(empty.issue,"no_file");
    const large=await fixture("bom_csv",{input:{max_bytes:1}}).invoke();
    assert.equal(large.issue,"too_large");
    assert.ok(!("encoded" in large));
});
