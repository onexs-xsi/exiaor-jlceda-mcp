const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");

const load=op=>{
    const source=["desktop","source_guard","structure_inventory","structure_"+op]
        .map(f=>readFileSync(join(__dirname,"..","editor",f+".js"),"utf8")).join("\n");
    return new Function("eda","req","uuid","friendlyName","version","setTimeout",
        "return (async()=>{\n"+source+"\n})();");
};
const preview=load("preview"), apply=load("apply");
const base={document_id:"page",kind:"add_pcb",name:"电源"};

function host(){
    const project={uuid:"project",friendlyName:"Synthetic"};
    const active={uuid:"page",tabId:"tab",documentType:1,parentProjectUuid:"project"};
    const tree={board:[],pcb:[],schematic:[],page:[]}, writes=[];
    const append=(type,id,name,parent)=>{
        const item={uuid:id,name,itemType:{board:"Board",pcb:"PCB",schematic:"Schematic",page:"Schematic Page"}[type]};
        if(type==="page") item.parentSchematicUuid=parent.uuid;
        else {
            item.parentProjectUuid=project.uuid;
            if(parent){
                parent[type]=item;
                item.parentBoardName=parent.name;
            }
        }
        tree[type].push(item);
        return item;
    };
    const board=(suffix,name)=>{
        const b=append("board","board"+suffix,name);
        append("pcb","pcb"+suffix,"PCB"+suffix,b);
        append("page","page"+suffix,"P",append("schematic","sch"+suffix,"Sch"+suffix,b));
        return b;
    };
    board("","Main");
    const api={
        dmt_Project:{getCurrentProjectInfo:async()=>structuredClone(project),
            waitForReady:async(id,t)=>id==="project" && t===1500},
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>structuredClone(active)},
        sys_FileManager:{getDocumentSource:async()=>{
            const head={uuid:active.uuid,docType:active.documentType===1?"SCH_PAGE":"PCB"};
            return '{"type":"DOCHEAD"}||'+JSON.stringify(head)+"|\n"+"data";
        }}
    };
    for(const [label,type] of [["Board","board"],["Pcb","pcb"],["Schematic","schematic"]]){
        const methods=api["dmt_"+label]={};
        methods["getAll"+label+"sInfo"]=async()=>structuredClone(tree[type]);
        methods["create"+label]=async(...args)=>{
            writes.push(["create",type,...args]);
            if(type==="board") return board("2","Temporary").name;
            const item=append(type,type+"2","Default");
            if(type==="schematic") append("page","page2","P",item);
            return item.uuid;
        };
        methods["modify"+label+"Name"]=async(key,name)=>{
            const item=tree[type].find(r=>r[type==="board"?"name":"uuid"]===key);
            writes.push(["rename",type,key,name]);
            item.name=name;
            if(type==="board") item.pcb.parentBoardName=item.schematic.parentBoardName=name;
            return true;
        };
    }
    api.dmt_Schematic.getAllSchematicPagesInfo=async()=>structuredClone(tree.page);
    const call=(fn,input)=>fn(api,{input},"project","Synthetic","current",cb=>cb());
    const plan=async(args={})=>{
        const opts={...base,...args};
        const {issue,guard,tab,list}=await call(preview,opts);
        assert.equal(issue,undefined);
        return {...opts,guard,tab,list,version:"current",expires:Date.now()/1000+600};
    };
    return {api,project,tree,active,append,board,writes,plan,
        preview:args=>call(preview,{...base,...args}),apply:args=>call(apply,args)};
}

test("all creates omit existing board and document arguments; board naming takes its current name",async()=>{
    for(const [type,id,key] of [["pcb","pcb2","pcb2"],["schematic","schematic2","schematic2"],["board","board2","Temporary"]]){
        const h=host();
        const q=await h.plan({kind:"add_"+type});
        assert.deepEqual(h.writes,[]);
        const result=await h.apply(q);
        assert.equal(result.state,"verified");
        assert.equal(result.id,id);
        assert.deepEqual(h.writes,[["create",type],["rename",type,key,"电源"]]);
        assert.equal(h.tree.board[0].name,"Main");
        if(type==="board") assert.equal(h.tree.pcb[1].parentBoardName,"电源");
    }
});

test("a native default board and activation must belong only to this creation",async()=>{
    const h=host();
    h.api.dmt_Pcb.createPcb=async()=>{
        h.writes.push(["create","pcb"]);
        h.board("2","Auto");
        Object.assign(h.active,{uuid:"page2",tabId:"tab2"});
        return "pcb2";
    };
    const result=await h.apply(await h.plan());
    assert.equal(result.state,"verified");
    assert.equal(result.active_id,"page2");
    assert.equal(result.list.find(row=>row[1]==="pcb2")[3],"board2");
    assert.deepEqual(h.writes,[["create","pcb"],["rename","pcb","pcb2","电源"]]);
});

test("a PCB anchor is distinct from all three rename targets",async()=>{
    for(const [type,id,key] of [["board","board","Main"],["schematic","sch","sch"],["pcb","pcb","pcb"]]){
        const h=host();
        Object.assign(h.active,{uuid:"pcb",documentType:3});
        const q=await h.plan({kind:"rename_"+type,document_id:"pcb",target_id:id});
        assert.deepEqual(h.writes,[]);
        const result=await h.apply(q);
        assert.equal(result.state,"verified");
        assert.equal(result.id,id);
        assert.deepEqual(h.writes,[["rename",type,key,"电源"]]);
    }
});

test("typed IDs, normalized names, reuse blocks and parent links are checked on preview",async()=>{
    const h=host();
    assert.equal((await h.preview({kind:"rename_schematic",target_id:"page"})).issue,"invalid_structure_target");
    assert.equal((await h.preview({name:"ｐｃｂ"})).issue,"structure_name_conflict");
    h.tree.schematic[0].cbbSymbol={};
    assert.equal((await h.preview({kind:"rename_pcb",target_id:"pcb"})).issue,"reuse_block");
    delete h.tree.schematic[0].cbbSymbol;
    h.tree.pcb[0].itemType="CBB PCB";
    assert.equal((await h.preview({kind:"rename_board",target_id:"board"})).issue,"reuse_block");
    h.tree.pcb[0].parentBoardName="Elsewhere";
    assert.equal((await h.preview()).issue,"structure_ambiguous");
    assert.deepEqual(h.writes,[]);
});

test("stale source, versions, tabs, foreign projects and tree drift cannot dispatch",async()=>{
    for(const change of [
        h=>h.api.sys_FileManager.getDocumentSource=async()=> '{"type":"DOCHEAD"}||{"uuid":"page","docType":"SCH_PAGE"}|\nnew',
        h=>h.active.tabId="changed", h=>h.project.uuid="other", h=>h.tree.schematic[0].name="other",
        h=>h.tree.pcb[0].parentProjectUuid="other", h=>h.tree.page[0].uuid="pcb",
        h=>h.board("2","ＭＡＩＮ"), (_,q)=>q.version="other", (_,q)=>q.expires=0
    ]){
        const h=host(), q=await h.plan();
        change(h,q);
        assert.equal((await h.apply(q)).state,"rejected");
        assert.deepEqual(h.writes,[]);
    }
});

test("a fresh ID alone cannot authorize naming if a peer changed or the project switched",async()=>{
    for(const drift of [
        h=>h.append("pcb","peer","Other"), h=>h.tree.page[0].name="unrelated",
        h=>h.tree.pcb[1].parentBoardName="Main", h=>h.project.uuid="other",
        h=>Object.assign(h.active,{uuid:"pcb",documentType:3,tabId:"peer"})
    ]){
        const h=host(), create=h.api.dmt_Pcb.createPcb;
        h.api.dmt_Pcb.createPcb=async()=>{const id=await create();drift(h);return id;};
        const result=await h.apply(await h.plan());
        assert.equal(result.state,"partial");
        assert.equal(result.id,"pcb2");
        assert.deepEqual(h.writes,[["create","pcb"]]);
    }
});

test("no repeated write after an exception, a stale tree or a false acknowledgement",async()=>{
    for(const fail of ["throw","stale","false"]){
        const h=host();
        h.api.dmt_Pcb.modifyPcbName=async()=>{
            h.writes.push(["attempt"]);
            if(fail==="throw") throw Error();
            return fail==="stale";
        };
        assert.equal((await h.apply(await h.plan())).state,"partial");
        assert.deepEqual(h.writes,[["create","pcb"],["attempt"]]);
    }
    const h=host();
    h.api.dmt_Pcb.createPcb=async()=>"pcb";
    assert.equal((await h.apply(await h.plan())).state,"unknown");
    assert.deepEqual(h.writes,[]);
});

test("a rename that unexpectedly changes another document is not verified",async()=>{
    const h=host(), rename=h.api.dmt_Pcb.modifyPcbName;
    h.api.dmt_Pcb.modifyPcbName=async(...args)=>{
        h.tree.schematic[0].name="Side effect";
        return rename(...args);
    };
    assert.equal((await h.apply(await h.plan({kind:"rename_pcb",target_id:"pcb"}))).state,"unknown");
    assert.equal(h.writes.length,1);
});
