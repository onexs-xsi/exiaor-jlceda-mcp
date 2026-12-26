"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const script=file=>readFileSync(join(__dirname,"../editor",file+".js"),"utf8");
const guard=script("source_guard");
const stamp=new Function("source","id","kind","allowEmpty",guard+"\nreturn guardSource(source,id,kind,allowEmpty);");
const line=(kind,extra={},meta={})=>JSON.stringify({type:"DOCHEAD",...meta})+"||"+
    JSON.stringify({uuid:"d",docType:kind,...extra});
const body='{"type":"CANVAS"}||{"note":"输入||输出"}';

for(const kind of ["SCH_PAGE","PCB"]){
    test(kind+" requires both separators and the target UUID and type, including in a fresh document",()=>{
        const header=line(kind);
        for(const raw of [null,{},true,"",header,header+"|",header+"|\r"+body,
            header+"\n"+body,header+"X\n"+body,header+"||\n"+body,
            header.replace("||","|")+"|\n"+body,header.replace("||","||X")+"|\n"+body,
            header.replace("DOCHEAD","OTHER")+"|\n"+body,header.replace('"uuid":"d"','"uuid":"other"')+"|\n"+body,
            header.replace('"uuid":"d"','"uuid":"other","u\\u0075id":"d"')+"|\n"+body,
            header.replace('"type":"DOCHEAD"','"type":"OTHER","type":"DOCHEAD"')+"|\n"+body,
            header.replace('"uuid":"d"','"uuid":"d","hint":"\\ud800"')+"|\n"+body,
            "\ufeff"+header+"|\n"+body,header+"|\ufeff\n"+body]){
            for(const fresh of [false,true]) assert.throws(()=>stamp(raw,"d",kind,fresh));
        }
        const raw=header+"|\n"+body;
        assert.throws(()=>stamp(raw,"d",kind==="PCB"?"SCH_PAGE":"PCB"));
        assert.throws(()=>stamp(raw,"other",kind));
        assert.throws(()=>stamp(raw,undefined,kind));
    });

    test(kind+" accepts pipes in either object, UTF-8, CRLF and EOF without a last pipe",()=>{
        const header=line(kind,{title:"图页||A",client:"a",version:1,updateTime:1},
            {note:'⚡\\"||escaped"',extra:[{"a||b":"||"},{"a||b":true}]});
        const raw=header+"|\n"+body;
        const id=stamp(raw,"d",kind);
        assert.equal(stamp(header+"|\r\n"+body,"d",kind),id);
        assert.equal(stamp(raw.replace('"client":"a"','"client":"new"').replace('"updateTime":1','"updateTime":2')
            .replace('"version":1','"version":"v"'),"d",kind),id);
        for(const changed of [raw+"|",raw+"\r\n",raw.replace("图页","其他"),raw.replace("输入","I")])
            assert.notEqual(stamp(changed,"d",kind),id);
        assert.throws(()=>stamp(header+"|\n","d",kind));
        assert.throws(()=>stamp(header+"|\r\n \r\n","d",kind));
    });
}
test("only a just-created page explicitly opts in to the empty source body",()=>{
    const empty=line("SCH_PAGE")+"|\r\n";
    assert.ok(stamp(empty,"d","SCH_PAGE",true));
    assert.throws(()=>stamp(empty,"d","SCH_PAGE"));
    assert.throws(()=>stamp(empty,"other","SCH_PAGE",true));
    assert.throws(()=>stamp(empty.replace("|\r\n","X\r\n"),"d","SCH_PAGE",true));
});

test("a damaged terminator during readback stops the save, even with identical body and metadata",async()=>{
    const raw=line("SCH_PAGE")+"|\n"+body;
    const finish=new Function("eda","page",guard+"\n"+script("page_commit")+"\nreturn finishPageChange;");
    for(const damagedAt of [1,2,3]){
        let reads=0,saves=0;
        const eda={
            sys_FileManager:{getDocumentSource:async()=>++reads===damagedAt?raw.replace("|\n","X\n"):raw},
            sch_Document:{save:async()=>{saves++;return true;}}
        };
        const result=await finish(eda,{uuid:"d"})({id:"t",save:true,matches:async()=>true,verify:async()=>true});
        assert.equal(result.verified,false);
        assert.equal(result.state,"unknown");
        assert.equal(saves,damagedAt===3?1:0);
    }
});
