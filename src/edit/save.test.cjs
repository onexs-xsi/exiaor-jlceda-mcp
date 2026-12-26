const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const {join}=require("node:path");
const body=names=>names.map(file=>fs.readFileSync(join(__dirname,'../editor',file+'.js'),'utf8')).join("\n");
const AsyncFunction=(async()=>{}).constructor;
const code="const confirmSaveBinding=async()=>true;\n"+body(["page","source_guard","page_commit","drawing","item_evidence","components","replace_part","apply"]);
const run=new AsyncFunction("eda","req","uuid","friendlyName","version",code);
const stamp=new Function("page","source",body(["source_guard"])+"\nreturn guardSource(source);");
function host() {
    const page={uuid:"here",name:"Example",parentSchematicUuid:"s"};
    const current={uuid:"here",parentProjectUuid:"p",tabId:"tab",documentType:1};
    const counts={save:0,write:0};
    let value="initial",other=0,time=0;
    const cfg={};
    const source=()=>JSON.stringify({type:"DOCHEAD"})+"||"+JSON.stringify({
        uuid:"here",docType:"SCH_PAGE",updateTime:time++
    })+'|\n{"type":"CANVAS","id":"base"}||'+JSON.stringify({other})+'|\n'+
        (value==="initial" && !cfg.pending || cfg.stale?"":'{"type":"TEXT","id":"a"}||'+
            JSON.stringify({value:cfg.changedTarget?"different":value,x:10,y:-20,rotation:0})+"|");
    const eda={
        dmt_Project:{getCurrentProjectInfo:async()=>({uuid:"p",friendlyName:"Project"})},
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>({...current})},
        dmt_Schematic:{getCurrentSchematicPageInfo:async()=>page},
        sch_PrimitiveText:{
            create:async(x,y,text)=>{++counts.write;value=text;return {primitiveId:"a"};},
            get:async()=>({primitiveId:"a",content:value,x:10,y:20,rotation:0}),
            modify:async(id,patch)=>{++counts.write;value=patch.content;return {primitiveId:id};},
            getAll:async()=>{
                if(cfg.changeDuringRead) ++other;
                return [{primitiveId:"a",content:value,x:10,y:20}];
            }
        },
        sys_FileManager:{getDocumentSource:async()=>{
            if(cfg.afterFirstRead && time===2)++other;
            return source();
        }},
        sch_Document:{save:async()=>{
            ++counts.save;
            if(cfg.disconnected)throw Error("acknowledgement lost");
            if(cfg.duringSave)++other;
            if(cfg.switchOnSave) current.tabId="another";
            if("ack" in cfg) return cfg.ack;
            return cfg.refused!==true;
        }}
    };
    const input={page_id:"here",tab:"tab",version:"v",expires:Date.now()/1000+120,save:true,
        change:{kind:"add_text",x:10,y:20,text:"result"},guard:stamp(page,source())};
    return {cfg,counts,input,replace(){
        cfg.pending=true;
        input.change={kind:"replace_text",id:"a",text:"result"};
        input.guard=stamp(page,source());
    },go:()=>run(eda,{input},"p","Project","v")};
}
test("a changed getter with a missing or contradictory text record never reaches save",async()=>{
    for(const field of ["stale","changedTarget"]){
        const ctx=host();
        ctx.cfg[field]=true;
        assert.equal((await ctx.go()).state,"unknown");
        assert.deepEqual(ctx.counts,{save:0,write:1});
    }
    const ctx=host();
    ctx.replace();
    const r=await ctx.go();
    assert.equal(r.state,"verified");
    assert.deepEqual(ctx.counts,{save:1,write:1});
});

test("saving an unchanged page confirms the original body, even with fresh metadata",async()=>{
    const ctx=host();
    ctx.input.change={kind:"save_document"};
    const r=await ctx.go();
    assert.equal(r.state,"verified");
    assert.equal(r.saved,true);
    assert.deepEqual(ctx.counts,{save:1,write:0});
});
test("unrelated change before standalone save prevents dispatch",async()=>{
    const ctx=host();
    ctx.input.change={kind:"save_document"};
    ctx.cfg.afterFirstRead=true;
    const r=await ctx.go();
    assert.notEqual(r.state,"verified");
    assert.deepEqual(ctx.counts,{save:0,write:0});
});
test("a second edit during readback cannot be saved as part of the requested change",async()=>{
    const ctx=host();
    ctx.cfg.changeDuringRead=true;
    const r=await ctx.go();
    assert.equal(r.state,"unknown");
    assert.equal(r.phase,"before_save");
    assert.deepEqual(ctx.counts,{save:0,write:1});
});
test("post-save mismatch, rejected save and verified edit have distinct outcomes",async()=>{
    for (const [flag,state] of [["duringSave","unknown"],["refused","save_failed"],["stable","verified"]]){
        const ctx=host();
        ctx.cfg[flag]=true;
        const r=await ctx.go();
        assert.equal(r.state,state);
        assert.equal(r.saved,flag!=="refused");
        assert.deepEqual(ctx.counts,{save:1,write:1});
    }
});
test("a save is never implied by an edit",async()=>{
    const ctx=host();
    ctx.input.save=false;
    const r=await ctx.go();
    assert.ok(r.verified&&!r.saved);
    assert.deepEqual(ctx.counts,{save:0,write:1});
});

test("losing a save acknowledgement does not claim success or a known failure",async()=>{
    const ctx=host();
    ctx.cfg.disconnected=true;
    const r=await ctx.go();
    assert.equal(r.state,"unknown");
    assert.equal(r.phase,"save");
    assert.equal(r.saved,null);
    assert.deepEqual(ctx.counts,{save:1,write:1});
});

test("lost or malformed acknowledgements keep the save result unknown",async()=>{
    for (const ack of [null,undefined,"true",1,{}]){
        const ctx=host();
        ctx.cfg.ack=ack;
        const r=await ctx.go();
        assert.equal(r.state,"unknown");
        assert.equal(r.saved,null);
        assert.equal(r.verified,false);
        assert.equal(r.phase,"save");
        assert.deepEqual(ctx.counts,{save:1,write:1});
    }
});
test("a tab switch during save retains the acknowledgement but never returns a document body",async()=>{
    const ctx=host();
    ctx.cfg.switchOnSave=true;
    const r=await ctx.go();
    assert.equal(r.state,"unknown");
    assert.equal(r.phase,"after_save");
    assert.equal(r.page.id,"here");
    assert.equal(r.id,"a");
    assert.equal(r.saved,true);
    assert.equal(r.verified,false);
    assert.ok(!("source" in r));
    assert.deepEqual(ctx.counts,{save:1,write:1});
});
