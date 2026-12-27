const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"), path=require("node:path");
const load=name=>fs.readFileSync(path.join(__dirname,"..","editor",name+".js"),"utf8");
const prefix=["desktop","source_guard","structure_inventory","structure_recheck"].map(load).join("\n");
const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;
const observe=new AsyncFunction("eda","req","uuid","friendlyName","version",
    prefix+"\nreturn observeStructure(async()=>{\n"+load("recheck")+"\n});");

function scene(kind="page"){
    const parent={uuid:"sch",name:"Schematic",itemType:"Schematic",parentProjectUuid:"P",parentBoardName:"Board"};
    const pcb={uuid:"pcb",name:"PCB",itemType:"PCB",parentProjectUuid:"P",parentBoardName:"Board"};
    const page={uuid:"page",name:"Drawing",itemType:"Schematic Page",parentSchematicUuid:"sch"};
    const board={uuid:"b",name:"Board",itemType:"Board",parentProjectUuid:"P",schematic:parent,pcb};
    const project={uuid:"P",friendlyName:"Demo"};
    const active={uuid:kind,tabId:"tab",documentType:kind==="page"?1:3,parentProjectUuid:"P"};
    const doc=structuredClone(kind==="page"?page:pcb);
    const tree={board,pcb,page,parent,active,doc,project,reads:0,lists:0};
    const api={
        dmt_Project:{getCurrentProjectInfo:async()=>structuredClone(project),waitForReady:async()=>true},
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>structuredClone(active)},
        dmt_Board:{getAllBoardsInfo:async()=>[structuredClone(board)]},
        dmt_Pcb:{getAllPcbsInfo:async()=>[structuredClone(pcb)],getCurrentPcbInfo:async()=>structuredClone(doc)},
        dmt_Schematic:{getAllSchematicsInfo:async()=>[structuredClone(parent)],
            getAllSchematicPagesInfo:async()=>{
                ++tree.lists;
                tree.onRead?.();
                return [structuredClone(page)];
            },
            getCurrentSchematicPageInfo:async()=>structuredClone(doc)},
        sys_FileManager:{getDocumentSource:async()=>{
            ++tree.reads;
            const head={uuid:kind,docType:kind==="page"?"SCH_PAGE":"PCB"};
            return '{"type":"DOCHEAD"}||'+JSON.stringify(head)+"|\n"+(tree.version??"data");
        }}
    };
    return Object.assign(tree,{api,read:()=>observe(api,{input:{kind,document_id:kind}},"P","Demo","current")});
}

test("structure recheck brackets an anchor snapshot without requiring any create, rename or switch API",async()=>{
    for(const kind of ["page","pcb"]){
        const h=scene(kind), result=await h.read();
        assert.equal(result.issue,undefined);
        assert.equal(h.lists,2);
        assert.equal(h.reads,2);
        assert.deepEqual(result.document,{id:kind,kind,name:h.doc.name,tab_id:"tab"});
        assert.deepEqual(result.list.map(r=>r[3]),[null,"sch","b","b"]);
        assert.equal(result.list.length,4);
    }
});

test("incomplete ownership or a competing identity cannot be repaired with a same-title row",async()=>{
    for(const change of [
        h=>{h.doc.parentSchematicUuid="other";},
        h=>{h.doc.parentProjectUuid="foreign";},
        h=>{h.active.parentProjectUuid="foreign";},
        h=>{h.doc.uuid="another";},
        h=>{h.doc.name="another";},
        h=>{h.page.parentSchematicUuid="missing";},
        h=>{h.parent.parentProjectUuid="other";},
        h=>{h.pcb.uuid=h.parent.uuid;},
        h=>{h.board.pcb=undefined;},
        h=>{h.project.friendlyName="changed";},
        h=>{h.api.dmt_Project.waitForReady=async()=>false;}
    ]){
        const h=scene();
        change(h);
        assert.ok((await h.read()).issue);
    }
    const h=scene("pcb");
    h.doc.parentBoardName="elsewhere";
    assert.ok((await h.read()).issue);
});

test("an inventory change, source drift or last-minute tab or project swap invalidates the comparison",async()=>{
    for(const change of [
        h=>{h.page.name="changed";},
        h=>{h.active.tabId="new";},
        h=>{h.project.uuid="different";},
        h=>{h.doc.parentSchematicUuid="different";},
    ]){
        const h=scene();
        h.onRead=()=>{if(h.lists===1)change(h);};
        assert.ok((await h.read()).issue);
    }
    for(const field of ["tab","project","source"]){
        const h=scene(), read=h.api.sys_FileManager.getDocumentSource;
        h.api.sys_FileManager.getDocumentSource=async()=>{
            if(h.reads===1){
                if(field==="tab")h.active.tabId="other";
                if(field==="project")h.project.uuid="other";
                if(field==="source")h.version="modified";
            }
            return await read();
        };
        assert.ok((await h.read()).issue);
    }
});

test("a concurrent rename outside the active schematic is an unstable inventory too",async()=>{
    const h=scene();
    // Both native lists in a single Promise.all() can already have
    // cloned their rows. Mutate between inventory reads, at the anchor.
    const read=h.api.sys_FileManager.getDocumentSource;
    h.api.sys_FileManager.getDocumentSource=async()=>{
        const source=await read();
        h.pcb.name="another";
        return source;
    };
    assert.equal((await h.read()).issue,"structure_changed");
});
