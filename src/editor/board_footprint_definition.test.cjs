const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {webcrypto}=require("node:crypto");
const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;
const observe=new AsyncFunction("eda","uuid","globalThis","parts","same",
    ["source_guard","board_compare_common","board_footprint_definition"]
        .map(name=>readFileSync(join(__dirname,name+".js"),"utf8")).join("\n")+
    "\nawait boardFootprintDefinitions(parts,same);return parts;");
const part=(id,library_id="reported")=>({footprint:{id,library_id}});
const row=(type,id,data,ticket=1)=>JSON.stringify({type,id,ticket,firstTicket:ticket})+"||"+JSON.stringify(data)+"|";
function definition(id,n=1,patch={}){
    const head={uuid:id,docType:"FOOTPRINT",client:"editor-"+n,updateTime:n,version:n,editVersion:7};
    return [row("DOCHEAD","h",head,n),row("META","m",{title:"示例||封装"},n),
        row("DOCHEAD","inner",head,n+1),row("PAD","pin",{num:"01",centerX:5},n+2),
        row("EXTRA","extra",{ticket:15,points:[1,2],...patch},n+3)].join("\n");
}
function fixture(){
    const f={team:"owner",project:"demo",selector:"project",active:true,calls:[],
        asset:id=>({uuid:id,libraryType:"4",libraryUuid:"owner"}),
        source:id=>definition(id)};
    const eda={
        dmt_Project:{getCurrentProjectInfo:()=>({uuid:f.project,teamUuid:f.team})},
        lib_LibrariesList:{getProjectLibraryUuid:()=>f.selector},
        lib_Footprint:{
            get:(id,library)=>{f.calls.push(["get",id,library]);return f.asset(id);},
            getDocumentSource:(id,library)=>{f.calls.push(["source",id,library]);return f.source(id);}
        }
    };
    f.run=(rows=[part("fp")])=>observe(eda,"demo",{crypto:webcrypto,TextEncoder},rows,()=>f.active);
    return f;
}
const read=async f=>(await f.run())[0].footprint.project_definition_sha256;

test("two instance namespaces use one exact project-worker lookup and expose only the digest",async()=>{
    const f=fixture();
    const rows=await f.run([part("fp"),part("fp","demo"),part("../bad"),{}]);
    assert.deepEqual(f.calls,[["get","fp","project"],["source","fp","project"]]);
    const hash=rows[0].footprint.project_definition_sha256;
    assert.match(hash,/^[0-9a-f]{64}$/);
    assert.deepEqual(rows,[{footprint:{id:"fp",library_id:"reported",project_definition_sha256:hash}},
        {footprint:{id:"fp",library_id:"demo",project_definition_sha256:hash}},part("../bad"),{}]);
    f.asset=id=>({uuid:id,libraryType:4,libraryUuid:"owner",type:0});
    f.source=id=>definition(id,8).slice(0,-1).replaceAll("\n","\r\n");
    assert.equal(await read(f),hash);
    for(const patch of [{points:[2,1]},{ticket:16},{unknown:true}]){
        f.source=id=>definition(id,1,patch);
        const changed=await read(f);
        assert.match(changed,/^[0-9a-f]{64}$/);
        assert.notEqual(changed,hash);
    }
});

test("only the current team metadata and a single matching definition qualify",async()=>{
    const f=fixture();
    for(const selector of ["other","demo","owner",undefined]){
        f.selector=selector;
        assert.equal(await read(f),undefined);
    }
    assert.deepEqual(f.calls,[]);
    f.selector="project";
    const original=f.asset;
    for(const patch of [{uuid:"other"},{libraryType:2},{libraryType:undefined},
        {libraryUuid:"project"},{libraryUuid:"demo"},{libraryUuid:"other"}]){
        f.asset=id=>({...original(id),...patch});
        assert.equal(await read(f),undefined);
    }
    assert.ok(f.calls.every(([method])=>method==="get"));
    f.asset=original;
    const raw=definition("fp");
    for(const source of [definition("other"),raw.replace("FOOTPRINT","SYMBOL"),
        raw.replace('"uuid":"fp"','"uuid":"fp","uuid":"fp"'),
        raw.replace('|\n','\n'),raw.slice(0,-2),raw+"\n"+raw,
        raw.split("\n").map((s,i)=>i===2?s.replace("FOOTPRINT","PCB"):s).join("\n")]){
        f.source=()=>source;
        assert.equal(await read(f),undefined);
    }
});

test("errors omit only affected hashes and cannot retain stale evidence or escape byte and item limits",async()=>{
    const f=fixture(),rows=[part("broken"),part("large"),part("fp")];
    rows[0].footprint.project_definition_sha256="a".repeat(64);
    f.source=id=>{
        if(id==="broken")throw Error("detail unavailable");
        return id==="large"?definition(id,1,{extra:"中".repeat(710000)}):definition(id);
    };
    await f.run(rows);
    assert.deepEqual(rows.slice(0,2),[part("broken"),part("large")]);
    assert.match(rows[2].footprint.project_definition_sha256,/^[0-9a-f]{64}$/);
    f.calls=[];
    const many=Array.from({length:130},(_,i)=>part("f"+String(i).padStart(3,"0")));
    await f.run(many);
    assert.equal(f.calls.length,128*2);
    assert.equal(many.filter(p=>p.footprint.project_definition_sha256).length,128);
    assert.equal(many[128].footprint.project_definition_sha256,undefined);
});

test("tab, owner or selector changes stop before any hash is attached",async()=>{
    for(const drift of [{active:false},{team:"different"},{selector:"other"},{project:"other"}]){
        const f=fixture(),rows=[part("fp")];
        f.source=id=>{Object.assign(f,drift);return definition(id);};
        await assert.rejects(f.run(rows),e=>e.boardIssue==="board_changed");
        assert.deepEqual(rows,[part("fp")]);
    }
    const f=fixture(),asset=f.asset;
    f.asset=id=>{f.active=false;return asset(id);};
    await assert.rejects(f.run(),e=>e.boardIssue==="board_changed");
    assert.deepEqual(f.calls,[["get","fp","project"]]);
});
