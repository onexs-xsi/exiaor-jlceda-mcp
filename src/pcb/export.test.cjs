const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {deflateRawSync,deflateSync,inflateSync,crc32}=require("node:zlib");
const read = name => readFileSync(join(__dirname,"..","editor",name),"utf8");
const Async = Object.getPrototypeOf(async () => {}).constructor;
const run = new Async("eda","req","uuid","CompressionStream",["pcb_guard.js","source_guard.js","../export/workbook.js","../export/transfer.js","pcb_export.js"].map(read).join("\n"));
const rawSource='{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"board","version":1}|\n{"type":"CANVAS"}||{}|\n';
const gerber=Buffer.from("G04 sample*\n%FSLAX45Y45*%\n%MOMM*%\nM02*\n");
function zip(payload=gerber,method=8,name="layer.gtl",size=payload.length) {
    return archive([{payload,method,name,size}]);
}
function archive(members) {
    const locals=[],directory=[];
    let offset=0;
    for (const {payload,method=8,name,size=payload.length} of members) {
        const member=Buffer.from(name),body=method===8?deflateRawSync(payload):payload;
        const l=Buffer.alloc(30),c=Buffer.alloc(46);
        l.writeUInt32LE(0x04034b50);l[4]=20;l.writeUInt16LE(method,8);l.writeUInt32LE(crc32(payload),14);
        l.writeUInt32LE(body.length,18);l.writeUInt32LE(size,22);l.writeUInt16LE(member.length,26);
        c.writeUInt32LE(0x02014b50);c[4]=20;l.copy(c,6,4,26);c.writeUInt16LE(member.length,28);
        c.writeUInt32LE(offset,42);offset+=l.length+member.length+body.length;
        locals.push(l,member,body);directory.push(c,member);
    }
    const entries=Buffer.concat(directory),end=Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50);end.writeUInt16LE(members.length,8);end.writeUInt16LE(members.length,10);
    end.writeUInt32LE(entries.length,12);end.writeUInt32LE(offset,16);
    return Buffer.concat([...locals,entries,end]);
}
const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNo+A8AAgIBgG5WixMAAAAASUVORK5CYII=","base64");

function nativeWorkbook(sheetTarget="worksheets/sheet1.xml"){
    const office="http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const pkg="http://schemas.openxmlformats.org/package/2006";
    const sheet="http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    return archive([
        ["[Content_Types].xml",`<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`],
        ["_rels/.rels",`<Relationships xmlns="${pkg}/relationships"><Relationship Id="r1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
        ["xl/workbook.xml",`<workbook xmlns="${sheet}" xmlns:r="${office}"><sheets><sheet name="Sheet1" sheetId="1" r:id="p1"/></sheets></workbook>`],
        ["xl/_rels/workbook.xml.rels",`<Relationships xmlns="${pkg}/relationships"><Relationship Id="p1" Type="${office}/worksheet" Target="${sheetTarget}"/></Relationships>`],
        ["xl/worksheets/sheet1.xml",`<worksheet xmlns="${sheet}"><sheetData/></worksheet>`]
    ].map(([name,xml])=>({name,payload:Buffer.from(xml)})));
}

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
        sys_FileManager:{getDocumentSource:async()=>overrides.source?overrides.source(doc):rawSource},
        dmt_SelectControl:{getCurrentDocumentInfo:async () => ({...doc})},
        dmt_Pcb:{getCurrentPcbInfo:async () => ({uuid:"board",name:"Board",parentProjectUuid:"project"})},
        dmt_EditorControl:{getCurrentRenderedAreaImage:file("canvas")},
        pcb_Document:overrides.origin && {getCanvasOrigin:()=>overrides.origin(doc)},
        pcb_ManufactureData:{getBomFile:file("bom"),getTestPointFile:file("test-points"),getPickAndPlaceFile:file("placement"),getGerberFile:file("gerber"),get3DFile:file("step")}
    };
    const input = {pcb_id:"board",format,max_bytes:1024,...overrides.input};
    const compressor=Object.hasOwn(overrides,"compressor")?overrides.compressor:globalThis.CompressionStream;
    return {calls,contents,invoke:() => run(eda,{input},"project",compressor)};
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
test("STEP uses native assembly bytes without generated substitutes and refuses a changed source or tab",async()=>{
    // These bytes exercise transfer only; the independent Part 21 parser checks structure before publishing.
    const raw=Buffer.from("ISO-10303-21;\r\n","ascii");
    const native=()=>new Blob([raw]);
    const request=fixture("assembly_step",{makeBlob:native});
    const result=await request.invoke();
    assert.deepEqual(request.calls,[["step","assembly","step",["Component Model"],"Outfit",false]]);
    assert.deepEqual(Buffer.from(result.encoded,"base64"),raw);
    assert.equal(result.source_stability.body_equal,true);
    let observations=0;
    const changed=fixture("assembly_step",{makeBlob:native,source:()=>observations++?rawSource.replace("CANVAS","LINE"):rawSource});
    assert.equal((await changed.invoke()).issue,"export_revision_changed");
    const switched=fixture("assembly_step",{makeBlob:doc=>{doc.tabId="other";return native();}});
    assert.equal((await switched.invoke()).issue,"pcb_changed");
    assert.equal((await fixture("assembly_step",{makeBlob:()=>undefined}).invoke()).issue,"no_file");
});
test("large exports use one native file in bounded chunks; zlib preserves every byte and the original CRC",async()=>{
    const limit=32*1024*1024,threshold=5*1024*1024;
    const raw=Buffer.alloc(threshold+1);
    for(let i=0;i<raw.length;i++)raw[i]=i%251;
    for(const format of ["assembly_step","bom_csv"]){
        const original=new Blob([raw]);
        let end=0;
        const file={size:raw.length,slice(start,stop){
            assert.equal(start,end);
            assert.ok(stop>start && stop-start<=256*1024);
            end=stop;
            return original.slice(start,stop);
        }};
        const host=fixture(format,{input:{max_bytes:limit},makeBlob:()=>file});
        const result=await host.invoke();
        assert.equal(host.calls.length,1);
        assert.equal(end,raw.length);
        assert.equal(result.size,raw.length);
        assert.deepEqual(result.transfer,{method:"zlib_base64",crc32:crc32(raw)});
        assert.deepEqual(inflateSync(Buffer.from(result.encoded,"base64")),raw);
    }
    const small=fixture("assembly_step",{input:{max_bytes:limit},compressor:undefined,
        makeBlob:()=>new Blob([raw.subarray(0,threshold)])});
    const r=await small.invoke();
    assert.ok(!Object.hasOwn(r,"transfer"));
    assert.deepEqual(Buffer.from(r.encoded,"base64"),raw.subarray(0,threshold));
    let reads=0;
    const changed=fixture("assembly_step",{input:{max_bytes:limit},makeBlob:()=>new Blob([raw]),
        source:()=>++reads>=3?rawSource.replace("CANVAS","LINE"):rawSource});
    const discarded=await changed.invoke();
    assert.equal(discarded.issue,"export_revision_changed");
    assert.equal(discarded.encoded,undefined);
    assert.equal(discarded.transfer,undefined);
});

test("compressed transfer rejects unavailable codecs, failing streams, and packed bytes over the cap",async()=>{
    const limit=32*1024*1024,maxPacked=6*1024*1024-65536;
    const raw=Buffer.alloc(6*1024*1024);
    let x=123456789;
    for(let i=0;i<raw.length;i++){x^=x<<13;x^=x>>>17;x^=x<<5;raw[i]=x>>>24;}
    assert.ok(deflateSync(raw).length>maxPacked);
    const file=new Blob([raw]),input={max_bytes:limit};
    const check=async(options,issue)=>{
        const r=await fixture("assembly_step",{input,makeBlob:()=>file,...options}).invoke();
        assert.equal(r.issue,issue);assert.equal(r.encoded,undefined);assert.equal(r.transfer,undefined);
    };
    await check({},"transfer_too_large");
    await check({compressor:undefined},"transfer_unavailable");
    await check({compressor:class { constructor(){throw Error("unavailable");} }},"transfer_unavailable");
    await check({compressor:class { constructor(){return new TransformStream({transform(){throw Error("stream broke");}});} }},"transfer_unavailable");
    await check({makeBlob:()=>({size:limit+1})},"too_large");
    await check({makeBlob:()=>({size:raw.length,slice:()=>new Blob([])})},"transfer_unavailable");
});
test("placement and Gerber capture two independent finite canvas offsets in mil without inferring manufacturing origin",async()=>{
    for(const format of ["pick_place_csv","pick_place_xlsx","gerber_zip"]){
        let reads=0;
        const options={input:{max_bytes:65536},origin:()=>{reads++;return {offsetX:-2.5,offsetY:0};}};
        if(format==="pick_place_xlsx")options.makeBlob=()=>new Blob([nativeWorkbook()]);
        const r=await fixture(format,options).invoke();
        assert.equal(reads,2);
        assert.deepEqual(r.source_stability.canvas_origin,{offset_x_mil:-2.5,offset_y_mil:0,manufacturing_origin_verified:false});
    }
    for(const format of ["viewport_png","bom_csv"]){
        let reads=0;
        const r=await fixture(format,{origin:()=>{reads++;}}).invoke();
        assert.equal(reads,0);assert.ok(!Object.hasOwn(r.source_stability,"canvas_origin"));
    }
    const known={offsetX:0,offsetY:-1},bad={offsetX:NaN,offsetY:-1};
    for(const [first,second,expected] of [[known,{...known,offsetY:1},"pcb_origin_changed"],
        [known,undefined,"pcb_origin_changed"],[bad,known,"pcb_origin_changed"],[bad,undefined,null]]){
        let reads=0;
        const r=await fixture("pick_place_csv",{origin:()=>reads++===0?first:second}).invoke();
        assert.equal(reads,2);
        if(expected){assert.equal(r.issue,expected);assert.equal(r.encoded,undefined);}
        else assert.equal(r.source_stability.canvas_origin,null);
    }
    const missing=await fixture("pick_place_csv").invoke();
    assert.equal(missing.source_stability.canvas_origin,null);
    const failed=await fixture("pick_place_csv",{origin:()=>{throw Error("unavailable");}}).invoke();
    assert.equal(failed.source_stability.canvas_origin,null);
});

test("switching tabs before or during the origin getter cannot hand off foreign evidence",async()=>{
    let reads=0;
    const before=fixture("gerber_zip",{source:doc=>{doc.tabId="other";return rawSource;},origin:()=>{reads++;}});
    assert.equal((await before.invoke()).issue,"pcb_changed");assert.equal(reads,0);assert.deepEqual(before.calls,[]);
    const during=fixture("gerber_zip",{origin:doc=>{if(++reads===2)doc.tabId="other";return {offsetX:1,offsetY:2};}});
    const result=await during.invoke();
    assert.equal(reads,2);assert.equal(result.issue,"pcb_changed");assert.equal(result.encoded,undefined);
});
test("placement XLSX comes directly from the mm workbook API and preserves the exact returned bytes",async()=>{
    const bytes=nativeWorkbook(),input={max_bytes:65536};
    const pick=extra=>fixture("pick_place_xlsx",{input,makeBlob:()=>new Blob([bytes]),...extra});
    const native=pick(),result=await native.invoke();
    assert.deepEqual(native.calls,[["placement","placement","xlsx","mm"]]);
    assert.deepEqual(Buffer.from(result.encoded,"base64"),bytes);
    assert.equal(result.content.crc32,crc32(bytes));
    assert.equal(result.content.worksheets,1);
    assert.equal(result.content.workbook_sheet_links_checked,true);
    assert.equal(result.content.member_checksums_verified,true);
    const corrupt=Buffer.from(bytes);corrupt[corrupt.readUInt32LE(corrupt.length-6)+16]^=1;
    for(const bad of [Buffer.from("Designator,X,Y\nR1,1,2"),zip(),nativeWorkbook("worksheets/sheet9.xml"),corrupt]){
        const rejected=await pick({makeBlob:()=>new Blob([bad])}).invoke();
        assert.equal(rejected.issue,"invalid_file");assert.equal(rejected.encoded,undefined);
    }
    let count=0;
    const changed=await pick({source:async()=>count++?rawSource.replace("CANVAS","LINE"):rawSource}).invoke();
    assert.equal(changed.issue,"export_revision_changed");assert.equal(changed.encoded,undefined);
    const wrong=pick({input:{...input,pcb_id:"another"}});
    assert.equal((await wrong.invoke()).issue,"pcb_changed");assert.deepEqual(wrong.calls,[]);
});
test("BOM and test reports use the selected native format, preserve original bytes and stay bound to the active board",async()=>{
    const rows=[
        ["bom_xlsx",["bom","materials","xlsx"]],
        ["test_point_xlsx",["test-points","test-points","xlsx"]],
        ["test_point_csv",["test-points","test-points","csv"]]
    ];
    for(const [format,expected] of rows){
        const xlsx=format.endsWith("_xlsx"),input={max_bytes:65536};
        // CSV is parsed in Rust. Keep the host test independent of the report language and encoding.
        const raw=xlsx?nativeWorkbook():Buffer.from([0xff,0xfe,84,0,9,0,88,0]);
        let originReads=0;
        const sample=(options={})=>fixture(format,{input,origin:()=>{originReads++;},
            makeBlob:()=>new Blob([raw]),...options});
        const request=sample(),result=await request.invoke();
        assert.deepEqual(request.calls,[expected]);
        assert.deepEqual(Buffer.from(result.encoded,"base64"),raw);
        assert.equal(result.source_stability.body_equal,true);
        assert.ok(!Object.hasOwn(result.source_stability,"canvas_origin"));
        if(xlsx){
            assert.equal(result.content.worksheets,1);
            assert.equal(result.content.member_checksums_verified,true);
            assert.equal(result.content.crc32,crc32(raw));
            const bad=await sample({makeBlob:()=>new Blob([zip()])}).invoke();
            assert.equal(bad.issue,"invalid_file");assert.equal(bad.encoded,undefined);
        }
        assert.equal((await sample({makeBlob:()=>undefined}).invoke()).issue,"no_file");
        let count=0;
        const changed=await sample({source:()=>count++?rawSource.replace("CANVAS","LINE"):rawSource}).invoke();
        assert.equal(changed.issue,"export_revision_changed");assert.equal(changed.encoded,undefined);
        const switched=await sample({makeBlob:doc=>{doc.tabId="other";return new Blob([raw]);}}).invoke();
        assert.equal(switched.issue,"pcb_changed");assert.equal(switched.encoded,undefined);
        assert.equal(originReads,0);
    }
});
test("real deflate and stored Gerber members require format, terminator, length and CRC",async()=>{
    const check=async bytes=>fixture("gerber_zip",{makeBlob:()=>new Blob([bytes])}).invoke();
    for (const method of [0,8]){
        const r=await check(zip(gerber,method));
        assert.equal(r.content.entries[0].crc32,crc32(gerber));
        assert.equal(r.content.entries[0].unit,"mm");
        assert.equal(r.content.entries[0].coordinate_format,"X45Y45");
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
test("artwork must declare the requested mm and X/Y precision before bytes can leave the reader",async()=>{
    const check=async(text,name="inner.G21")=>fixture("gerber_zip",{
        makeBlob:()=>new Blob([zip(Buffer.from(text),8,name)])
    }).invoke();
    const art=(...commands)=>commands.join("\n")+"\nM02*";
    const fs="%FSLAX45Y45*%",mm="%MOMM*%",inch="%MOIN*%",other="%FSLAX24Y24*%";
    for (const [text,issue] of [
        [art(fs,inch),"gerber_unit_mismatch"],
        [art(other,inch),"gerber_settings_mismatch"],
        [art("%FSLAX45Y46*%",mm),"gerber_precision_mismatch"],
        [art("%FSLAX4Y45*%",mm),"gerber_declaration_invalid"],
        [art(fs,"%MOFT*%"),"gerber_declaration_invalid"],
        [art(fs,other,mm),"gerber_declarations_conflict"],
        [art(fs,mm,inch),"gerber_declarations_conflict"],
        [art(fs,mm,"G70*"),"gerber_declarations_conflict"],
        [art(fs),"gerber_declarations_unknown"],
        [art(mm),"gerber_declarations_unknown"],
        [art("G04 example FSLAX45Y45*","%TF.Example,MOMM*%"),"gerber_declarations_unknown"],
        [art("%AMDEMO*MOMM*FSLAX45Y45*%"),"gerber_declarations_unknown"],
        ["a spreadsheet","invalid_file"]
    ]) {
        const result=await check(text);
        assert.equal(result.issue,issue,text);
        assert.equal(result.encoded,undefined,text);
    }
    const result=await check(art("%FSLAX45Y45*MOMM*%",fs));
    assert.equal(result.content.entries[0].coordinate_format,"X45Y45");
});
test("variable layer sets, content-identified artwork and drill units are assessed independently",async()=>{
    const check=async members=>fixture("gerber_zip",{input:{max_bytes:65536},
        makeBlob:()=>new Blob([archive(members.map(([name,text])=>({name,payload:Buffer.from(text)})))])
    }).invoke();
    const base=[["Top.GTL",gerber],["mid.G17",gerber],["profile.art",gerber],
        ["drill.txt","M48\r\nMETRIC,LZ\r\n%\r\nM30"],["job.gbrjob",'{"LayerCount":3}'],["extra/",""]];
    const result=await check(base);
    assert.deepEqual(result.content.entries.map(e=>e.kind),["gerber","gerber","gerber","drill","auxiliary","auxiliary"]);
    assert.equal(result.content.entries[2].identified_by,"content");
    assert.equal(result.content.entries[3].unit,"mm");
    assert.equal(result.content.entries[3].coordinate_format,undefined);
    for (const [text,issue] of [
        ["M48\nINCH,TZ\n%\nM30","gerber_unit_mismatch"],
        ["M48\nM71\nM72\n%\nM30","gerber_declarations_conflict"],
        ["M48\n;METRIC,LZ\n%\nM30","gerber_declarations_unknown"],
        ["arbitrary report","invalid_file"]
    ]) {
        const result=await check([...base,["drills.DRL",text]]);
        assert.equal(result.issue,issue);
        assert.equal(result.encoded,undefined);
    }
    const auxiliary=await check([["guide.txt","Use mm for this board"],["job.gbrjob","{}"]]);
    assert.equal(auxiliary.issue,"invalid_file");
    assert.equal(auxiliary.encoded,undefined);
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
