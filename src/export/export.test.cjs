const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {crc32,deflateRawSync,inflateSync}=require("node:zlib");
const read=name=>readFileSync(join(__dirname,name+".js"),"utf8");
const Async=Object.getPrototypeOf(async()=>{}).constructor;
const shared=["desktop","tab_inventory","save_scope","page","source_guard"].map(n=>read("../editor/"+n)).join("\n");
const make=tail=>new Async("eda","req","uuid","friendlyName","version",shared+"\n"+tail);
const getBinding=make("return (await saveScene(page.uuid)).binding;");
const run=make(read("workbook")+"\n"+read("transfer")+"\n"+read("../editor/export"));

function scene(format="pdf",scope="page"){
    const doc={uuid:"p",tabId:"tab",documentType:1,parentProjectUuid:"pr"};
    const p={uuid:"p",name:"电源",parentSchematicUuid:"s"};
    const sibling={...p,uuid:"q",name:"备用"};
    const pages=[p,sibling,{...p,uuid:"other",parentSchematicUuid:"t"}];
    const tabs=[{...doc,documentUuid:doc.uuid}];
    const model={body:'{"type":"TEXT","id":"t"}||{"value":"test"}|',bytes:"file"};
    const input={page_id:"p",schematic_id:"s",format,scope,max_bytes:10*1024*1024};
    const calls=[];
    const factory={};
    for(const name of ["getSvgFile","getPngFile","getBomFile","getNetlistFile","getExportDocumentFile"]){
        factory[name]=async(...args)=>{
            calls.push([name,...args]);
            model.onExport?.();
            return new Blob([model.bytes]);
        };
    }
    const eda={
        dmt_Project:{getCurrentProjectInfo:async()=>({uuid:"pr",friendlyName:"Project"})},
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>doc},
        dmt_Schematic:{
            getCurrentSchematicPageInfo:async()=>p,getAllSchematicPagesInfo:async()=>pages,
            getAllSchematicsInfo:async()=>[{uuid:"s",parentProjectUuid:"pr",name:"电路"},
                {uuid:"t",parentProjectUuid:"pr",name:"其他"}]
        },
        dmt_Pcb:{getAllPcbsInfo:async()=>[]},
        dmt_EditorControl:{getSplitScreenTree:async()=>({tabs})},
        sys_FileManager:{getDocumentSource:async()=>'{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"p"}|\n'+model.body},
        sch_ManufactureData:factory
    };
    const invoke=fn=>fn(eda,{input},"pr","Project","test");
    return {doc,calls,model,pages,tabs,input,factory,read:()=>invoke(run),confirm:async()=>{input.save_binding=await invoke(getBinding);}};
}

test("a large scoped drawing uses a single generator call and lossless transfer after confirmation",async()=>{
    const f=scene("pdf","schematic");
    await f.confirm();
    f.model.bytes=Buffer.alloc(7*1024*1024,65);
    const result=await f.read();
    assert.equal(result.scope,"schematic");
    assert.equal(f.calls.length,1);
    assert.equal(result.size,f.model.bytes.length);
    assert.equal(result.transfer.method,"zlib_base64");
    assert.equal(result.transfer.crc32,crc32(f.model.bytes));
    assert.deepEqual(inflateSync(Buffer.from(result.encoded,"base64")),f.model.bytes);
    f.model.onExport=()=>{f.model.body+="revision changed";};
    assert.equal((await f.read()).issue,"export_revision_changed");
    assert.equal(f.calls.length,2);
});

test("bound drawings use exactly the selected scope and reject unavailable APIs without fallback",async()=>{
    for(const scope of ["page","schematic"]){
        const f=scene("pdf",scope);
        await f.confirm();
        const v=await f.read();
        assert.equal(v.scope,scope);
        assert.deepEqual(v.schematic_page_ids,["p","q"]);
        assert.equal(v.source_stability.body_equal,true);
        assert.deepEqual(f.calls,[["getExportDocumentFile","drawing","PDF",undefined,
            scope==="page"?"Current Schematic Page":"Current Schematic",
            scope==="page"?undefined:{range:"All",outputMethod:"Merged sheet"}]]);
    }
    const f=scene("png","page");
    await f.confirm();
    delete f.factory.getExportDocumentFile;
    assert.equal((await f.read()).issue,"export_unsupported");
    assert.equal(f.calls.length,0);
});

test("missing confirmation and changed source or tabs block risky methods before dispatch",async()=>{
    for(const args of [["svg","native"],["svg","page"],["png","schematic"],["pdf","page"],["json","schematic"]]){
        const f=scene(...args);
        assert.equal((await f.read()).issue,"save_scope_changed");
        await f.confirm();
        f.model.body+="\n";
        assert.equal((await f.read()).issue,"save_scope_changed");
        await f.confirm();
        f.tabs.push({documentUuid:"q",documentType:1,tabId:"tab2"});
        assert.equal((await f.read()).issue,"save_scope_changed");
        assert.equal(f.calls.length,0);
    }
    const f=scene("json","schematic");
    await f.confirm();
    assert.equal((await f.read()).method,"getNetlistFile");
    assert.deepEqual(f.calls,[["getNetlistFile","netlist","JLCEDA"]]);
});

test("native default drawings, BOM and changed inventories are not mislabelled",async()=>{
    const png=scene("png","native");
    assert.equal((await png.read()).method,"getPngFile");
    png.model.bytes=Buffer.from("PK\x03\x04");
    assert.equal((await png.read()).issue,"drawing_archive");
    const sheet=scene("csv","schematic");
    sheet.input.schematic_id="another";
    assert.equal((await sheet.read()).issue,"schematic_mismatch");
    assert.equal(sheet.calls.length,0);
    sheet.input.schematic_id="s";
    sheet.model.onExport=()=>{sheet.pages[1].name="renamed";};
    assert.equal((await sheet.read()).issue,"export_revision_changed");
    assert.deepEqual(sheet.calls,[["getBomFile","materials","csv"]]);
    const changed=scene();
    await changed.confirm();
    changed.model.onExport=()=>{changed.model.body+="\n";};
    assert.equal((await changed.read()).issue,"export_revision_changed");
    assert.equal(changed.calls.length,1);
});

test("post-generator byte failures and active-tab drift stay distinct from preflight refusals",async()=>{
    for(const file of [
        {size:3,arrayBuffer:async()=>{throw Error("private bytes");}},
        {size:3,arrayBuffer:async()=>new ArrayBuffer(2)},
        {size:3},
    ]){
        const f=scene("svg","page");
        await f.confirm();
        f.factory.getExportDocumentFile=async()=>file;
        const got=await f.read();
        assert.equal(got.issue,"invalid_file");
        assert.equal(got.encoded,undefined);
        assert.ok(!JSON.stringify(got).includes("private"));
    }
    const drift=scene("png","native");
    drift.model.onExport=()=>{drift.doc.tabId="other-tab";};
    const changed=await drift.read();
    assert.equal(changed.issue,"export_revision_changed");
    assert.equal(drift.calls.length,1);
    assert.equal(changed.encoded,undefined);
    const bom=scene("csv","schematic");
    bom.model.bytes=Buffer.from("PK\x03\x04");
    assert.equal((await bom.read()).issue,"invalid_file");
    assert.equal(bom.calls.length,1);
});

function workbook(target="worksheets/sheet1.xml",method=8,edit=(_file,xml)=>xml){
    const pkg="http://schemas.openxmlformats.org/package/2006";
    const office="http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const sheet="http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    const files=[
        ["[Content_Types].xml",`<Types xmlns="${pkg}/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`],
        ["_rels/.rels",`<Relationships xmlns="${pkg}/relationships"><Relationship Id="r1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
        ["xl/workbook.xml",`<workbook xmlns="${sheet}" xmlns:r="${office}"><sheets><sheet name="物料" sheetId="1" r:id="r1"/></sheets></workbook>`],
        ["xl/_rels/workbook.xml.rels",`<Relationships xmlns="${pkg}/relationships"><Relationship Id="r1" Type="${office}/worksheet" Target="${target}"/></Relationships>`],
        ["xl/worksheets/sheet1.xml",`<worksheet xmlns="${sheet}"><sheetData/></worksheet>`]
    ];
    const records=[],directory=[];
    let start=0;
    for(const [path,xml] of files){
        const name=Buffer.from(path),bytes=Buffer.from(edit(path,xml));
        const payload=method===8?deflateRawSync(bytes):bytes;
        const header=Buffer.alloc(30),entry=Buffer.alloc(46);
        header.writeUInt32LE(0x04034b50);
        header.writeUInt16LE(20,4);
        header.writeUInt16LE(method,8);
        header.writeUInt32LE(crc32(bytes),14);
        header.writeUInt32LE(payload.length,18);
        header.writeUInt32LE(bytes.length,22);
        header.writeUInt16LE(name.length,26);
        entry.writeUInt32LE(0x02014b50);
        header.copy(entry,6,4,28);
        entry.writeUInt32LE(start,42);
        records.push(header,name,payload);
        directory.push(entry,name);
        start+=header.length+name.length+payload.length;
    }
    const table=Buffer.concat(directory),end=Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50);
    end.writeUInt16LE(files.length,8);
    end.writeUInt16LE(files.length,10);
    end.writeUInt32LE(table.length,12);
    end.writeUInt32LE(start,16);
    return Buffer.concat([...records,table,end]);
}

test("XLSX requires bounded member decoding, valid checksums and a linked worksheet",async()=>{
    const f=scene("xlsx","schematic");
    for(const method of [0,8]){
        f.model.bytes=workbook(undefined,method);
        const v=await f.read();
        assert.equal(v.content.worksheets,1);
        assert.equal(v.content.crc32,crc32(f.model.bytes));
        assert.equal(v.content.zip_entries,5);
    }
    assert.deepEqual(f.calls[0],["getBomFile","materials","xlsx"]);
    const broken=workbook(undefined,0);
    broken[broken.indexOf("sheetData")]^=1;
    const misnamed=workbook();
    misnamed[30]^=1;
    for(const bytes of [broken,misnamed,workbook("worksheets/sheet2.xml"),workbook().subarray(0,-1)]){
        f.model.bytes=bytes;
        assert.equal((await f.read()).issue,"invalid_file");
    }
});

test("workbook and sheet relationships must be unique, internal and in the correct XML namespace",async()=>{
    const f=scene("xlsx","schematic");
    const rels="xl/_rels/workbook.xml.rels", book="xl/workbook.xml", root="_rels/.rels";
    const changes=[
        [root,s=>s.replace(' Target=', ' TargetMode="External" Target=')],
        [root,s=>s.replace('/officeDocument"', '/image"')],
        [root,s=>s.replace(' Target=', ' DummyTarget=')],
        [root,s=>s.replace(' Target=', ' Note=\' Target="xl/workbook.xml"\' Dummy=')],
        [rels,s=>s.replace(' Target=', ' TargetMode="External" Target=')],
        [rels,s=>s.replace(' Type=', ' Note=')],
        [rels,s=>s.replace(' Target=', ' Target="worksheets/sheet1.xml" Target=')],
        [rels,s=>s.replace(' Id=', ' x:Id=')],
        [rels,s=>s.replace('<Relationship Id=', '<Relationship Id="r1" Type="other" Target="styles.xml"/><Relationship Id=')],
        [rels,s=>s.replace('<Relationship Id=', '<![CDATA[<Relationship Id=').replace('/></Relationships>', '/>]]></Relationships>')],
        [rels,s=>s.replace('<Relationship Id=', '<ext><Relationship Id=').replace('</Relationships>', '</ext></Relationships>')],
        [book,s=>s.replace(' r:id=', ' wrong:id=').replace('<sheets>', '<sheets xmlns:wrong="urn:other">')],
        [book,s=>s.replace('<sheet name=', '<other:sheet xmlns:other="urn:other" name=')],
        ["[Content_Types].xml",s=>s.replace(' PartName=', ' Other=')]
    ];
    for(const [file,change] of changes){
        f.model.bytes=workbook(undefined,0,(path,xml)=>path===file?change(xml):xml);
        assert.equal((await f.read()).issue,"invalid_file",file);
    }
    for(const target of ["../../xl/worksheets/sheet1.xml","//xl/worksheets/sheet1.xml","worksheets/sheet1.xml/.",
        "worksheets/sheet1.xml#bookmark","https://example.invalid/xl/worksheets/sheet1.xml"]){
        f.model.bytes=workbook(target);
        assert.equal((await f.read()).issue,"invalid_file",target);
    }
    for(const target of ["/xl/worksheets/sheet1.xml","./worksheets/sheet1.xml","../xl/worksheets/sheet1.xml"]){
        f.model.bytes=workbook(target,8,(path,xml)=>path===book?xml.replaceAll("r:","rel:").replace("xmlns:r=","xmlns:rel="):
            path===rels?xml.replace(' Target='," TargetMode = 'Internal' Target=").replace('</Relationships>',
                '<Relationship Id="help" Type="other" TargetMode="External" Target="https://example.invalid/"/></Relationships>'):xml);
        assert.equal((await f.read()).content.workbook_sheet_links_checked,true,target);
    }
    f.model.bytes=workbook(undefined,0,(path,xml)=>path==="[Content_Types].xml"?
        xml.replace('Override PartName="/xl/workbook.xml"', 'Default Extension="xml"'):
        xml.replaceAll("http://schemas.openxmlformats.org/officeDocument/2006/relationships","http://purl.oclc.org/ooxml/officeDocument/relationships")
            .replaceAll("http://schemas.openxmlformats.org/spreadsheetml/2006/main","http://purl.oclc.org/ooxml/spreadsheetml/main"));
    assert.equal((await f.read()).content.workbook_sheet_links_checked,true);
});
