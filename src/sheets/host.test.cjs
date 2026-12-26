const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");

// Load the same fixed scripts as the Rust handler, with in-memory APIs only.
const execute = operation => {
    const code=["page","source_guard","sheets_inventory","sheets_"+operation]
        .map(file=>readFileSync(join(__dirname,"..","editor",file+".js"),"utf8")).join("\n");
    return new Function("eda","req","uuid","friendlyName","version","return (async()=>{\n"+code+"\n})();");
};
const preview=execute("preview");
const apply=execute("apply");
const request={kind:"add_page",page_id:"old",schematic_id:"main",name:"Supply"};

function host(){
    const pages=[
        {uuid:"old",name:"Base",parentSchematicUuid:"main"},
        {uuid:"peer",name:"Other",parentSchematicUuid:"second"}
    ];
    const parents=["main","second"].map(uuid=>({uuid,name:uuid,parentProjectUuid:"project"}));
    const doc={uuid:"old",parentProjectUuid:"project",documentType:1,tabId:"first"};
    const writes=[];
    let body="synthetic";
    const selected=()=>pages.find(p=>p.uuid===doc.uuid);
    const sheets={
        getAllSchematicsInfo:async()=>structuredClone(parents),
        getAllSchematicPagesInfo:async()=>structuredClone([...pages].reverse()),
        getCurrentSchematicPageInfo:async()=>structuredClone(selected()),
        createSchematicPage:async parent=>{
            writes.push(["create",parent]);
            pages.push({uuid:"new",name:"Default",parentSchematicUuid:parent});
            doc.uuid="new";
            doc.tabId="added";
            return doc.uuid;
        },
        modifySchematicPageName:async (id,name)=>{
            writes.push(["rename",id,name]);
            pages.find(p=>p.uuid===id).name=name;
            return true;
        }
    };
    const files={
        getDocumentSource:async()=>{
            const head={docType:"SCH_PAGE",uuid:doc.uuid,version:1};
            return '{"type":"DOCHEAD"}||'+JSON.stringify(head)+"|\n"+body;
        }
    };
    const eda={
        dmt_Project:{getCurrentProjectInfo:async()=>({uuid:"project",friendlyName:"Demo"}),
            waitForReady:async(id,timeout)=>id==="project" && timeout===1500},
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>structuredClone(doc)},
        dmt_Schematic:sheets,sys_FileManager:files
    };
    const call=(fn,input)=>fn(eda,{input},"project","Demo","v");
    const plan=async (options={})=>{
        const args={...request,...options};
        const {guard,tab,list,issue,previous_order,other_pages}=await call(preview,args);
        assert.equal(issue,undefined);
        return {...args,guard,tab,list,previous_order,other_pages,version:"v",expires:Date.now()/1000+600};
    };
    return {pages,parents,writes,files,sheets,doc,plan,project:eda.dmt_Project,apply:q=>call(apply,q),
        preview:q=>call(preview,q),edit:()=>{body+=".";}};
}

test("page names are unique within the parent, including normalized equivalents",async()=>{
    const h=host();
    assert.equal((await h.preview({...request,name:"other"})).issue,undefined);
    h.pages[1].parentSchematicUuid="main";
    for(const name of ["Base","other","ＯＴＨＥＲ"]){
        assert.equal((await h.preview({...request,name})).issue,"page_name_conflict");
    }
    assert.equal((await h.preview({...request,schematic_id:"second"})).issue,"page_changed");
    h.parents[1].parentProjectUuid="foreign";
    assert.equal((await h.preview(request)).issue,"page_changed");
    assert.deepEqual(h.writes,[]);
});

test("waiting for tree refresh never repeats create or rename when readiness fails",async()=>{
    for(const stage of [0,1,2]){
        const h=host();
        const plan=await h.plan();
        h.project.waitForReady=async()=>h.writes.length!==stage;
        assert.equal((await h.apply(plan)).state,["rejected","partial","partial"][stage]);
        assert.equal(h.writes.length,stage);
    }
});

test("a missing readiness method still requires an exact tree readback",async()=>{
    const h=host();
    delete h.project.waitForReady;
    const before=structuredClone(h.pages);
    const plan=await h.plan();
    h.sheets.getAllSchematicPagesInfo=async()=>structuredClone(before);
    const result=await h.apply(plan);
    assert.equal(result.state,"partial");
    assert.equal(result.id,"new");
    assert.deepEqual(h.writes,[["create","main"]]);
});

test("rename preserves the active ID, parent, tab and all other rows",async()=>{
    const h=host();
    const plan=await h.plan({kind:"rename_page"});
    assert.deepEqual(h.writes,[]);
    const result=await h.apply(plan);
    assert.equal(result.state,"verified");
    assert.equal(result.id,"old");
    assert.equal(result.opened_new_tab,false);
    assert.deepEqual(h.writes,[["rename","old","Supply"]]);
    assert.equal(h.pages[1].name,"Other");
});

test("creation names only the newly returned page, after automatic tab activation",async()=>{
    const h=host();
    const plan=await h.plan();
    h.pages.reverse();
    const result=await h.apply(plan);
    assert.equal(result.state,"verified");
    assert.equal(result.opened_new_tab,true);
    assert.equal(result.id,"new");
    assert.equal(result.name,"Supply");
    assert.deepEqual(h.writes,[["create","main"],["rename","new","Supply"]]);
});

test("changes to the tab, source, version, inventory or expiry prevent dispatch",async()=>{
    for(const change of [
        h=>h.edit(),
        h=>{h.doc.tabId="switched";},
        h=>{h.pages[1].name="Changed";},
        h=>{h.pages[1].parentSchematicUuid="main";},
        h=>{h.pages.push({...h.pages[0]});},
        (_,p)=>{p.expires=0;},
        (_,p)=>{p.version="changed";},
        h=>{const read=h.files.getDocumentSource;h.files.getDocumentSource=()=>{
            h.pages[1].name="Concurrent edit";
            return read();
        };}
    ]){
        const h=host();
        const p=await h.plan();
        change(h,p);
        assert.equal((await h.apply(p)).state,"rejected");
        assert.deepEqual(h.writes,[]);
    }
});

test("unexpected identity, project tree or focus after creation blocks the second mutation",async()=>{
    for(const change of [
        h=>{h.doc.uuid="old";},
        h=>{h.pages[1].name="Unexpected";},
        h=>{h.pages[2].parentSchematicUuid="second";},
        h=>{h.doc.parentProjectUuid="foreign";},
        h=>{h.doc.tabId="first";}
    ]){
        const h=host();
        const create=h.sheets.createSchematicPage;
        h.sheets.createSchematicPage=async parent=>{
            const id=await create(parent);
            change(h);
            return id;
        };
        const receipt=await h.apply(await h.plan());
        assert.equal(receipt.state,"partial");
        assert.equal(receipt.id,"new");
        assert.deepEqual(h.writes,[["create","main"]]);
    }
});

test("a failed or unconfirmed name change keeps the new ID and never repeats a mutation",async()=>{
    for(const bad of [async()=>false,async()=>true,async()=>{throw Error("lost");}]){
        const h=host();
        let calls=0;
        h.sheets.modifySchematicPageName=async()=>{calls++;return bad();};
        const result=await h.apply(await h.plan());
        assert.equal(result.state,"partial");
        assert.equal(result.id,"new");
        assert.equal(calls,1);
        assert.deepEqual(h.writes,[["create","main"]]);
        assert.equal(h.pages[2].name,"Default");
    }
});

test("a delayed name in the active tab is confirmed without retrying the operation",async()=>{
    const h=host();
    const plan=await h.plan();
    const inspect=h.sheets.getCurrentSchematicPageInfo;
    let reads=0;
    h.sheets.getCurrentSchematicPageInfo=async()=>{
        const row=await inspect();
        if(row.name==="Supply" && reads++<2) row.name="Default";
        return row;
    };
    const result=await h.apply(plan);
    assert.equal(result.state,"verified");
    assert.deepEqual(h.writes,[["create","main"],["rename","new","Supply"]]);
});

test("order requires the complete parent scope and passes native page objects through",async()=>{
    const h=host(),other=h.pages[1];
    h.pages.push({uuid:"last",name:"Last",parentSchematicUuid:"main",extension:{keep:true}});
    h.sheets.reorderSchematicPages=async(id,pages)=>{
        h.writes.push([id,pages.map(r=>r.uuid)]);
        assert.deepEqual(pages[1].extension,{keep:true});
        h.pages.splice(0,h.pages.length,...pages.slice().reverse(),other);
        return true;
    };
    const q={kind:"reorder_pages",name:undefined,page_ids:["old","last"]};
    const bad=await h.preview({...request,...q,page_ids:["old","peer"]});
    assert.equal(bad.issue,"invalid_order");
    const plan=await h.plan(q);
    assert.deepEqual(plan.previous_order,["last","old"]);
    const result=await h.apply(plan);
    assert.equal(result.state,"verified");
    assert.deepEqual(result.page_ids,q.page_ids);
    assert.equal((await h.apply(plan)).state,"rejected");
    assert.deepEqual(h.writes,[["main",q.page_ids]]);
});
