const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const Async=Object.getPrototypeOf(async()=>{}).constructor;
const compare=new Async('eda','req',['parts_fields','parts_public','parts_compare'].map(file=>
    readFileSync(join(__dirname,'editor',file+'.js'),'utf8')).join('\n'));

function fixture(){
    const ref=uuid=>({uuid,libraryUuid:'system'});
    const device=(uuid,supplierId)=>({...ref(uuid),name:'示例',subPartNames:['A','B'],
        association:{symbol:ref(uuid+'s'),footprint:ref(uuid+'f')},
        property:{supplierId,otherProperty:{Value:'100nF',Datasheet:'https://datasheet.lcsc.com/sample.pdf',
            ignored:'hidden',Inline:'data:text/plain,hidden'}}});
    const d1=device('d1','C1'),d2=device('d2','C2');
    const calls=[];
    const eda={
        lib_LibrariesList:{getProjectLibraryUuid:async()=>'project',getSystemLibraryUuid:async()=>'system'},
        lib_Device:{get:async(id,lib)=>{
            calls.push([id,lib]);
            return id==='d1'?d1:d2;
        }},
        lib_Symbol:{getGeometry:async(id,lib,unit)=>{
            calls.push([id,lib,unit]);
            return {uuid:id,subPartName:unit,pins:[{pinId:'p',pinNumber:'01',pinName:'VDD',x:2,y:3}]};
        }},
        lib_Footprint:{getGeometry:async(id,lib)=>{
            calls.push([id,lib]);
            return {uuid:id,pads:[{padId:'a',padNumber:'1',x:3,y:4}]};
        }}
    };
    const input={left:{device_id:'d1',expected_part:'C1',sub_part:'B'},
        right:{device_id:'d2',expected_part:'C2',sub_part:'A'},attributes:['Value','Inline','Unknown']};
    return {d1,d2,input,eda,calls,read:()=>compare(eda,{input})};
}

test('explicit units, leading zeroes, requested scalar properties and unvisited HTTPS references',async()=>{
    const f=fixture();
    const out=await f.read();
    assert.equal(out.left.details.selected_sub_part,'B');
    assert.equal(out.left.pins[0].number,'01');
    assert.equal(out.left.pads[0].number,'1');
    assert.ok(f.calls.every(r=>r[1]==='system'));
    assert.deepEqual(out.right.specs.map(r=>r.status),['present','omitted','not_reported']);
    assert.deepEqual(out.left.details.datasheet,{status:'declared_https',url:'https://datasheet.lcsc.com/sample.pdf',content_read:false});
    assert.doesNotMatch(JSON.stringify(out),/hidden/);
});

test('wrong, foreign and unavailable references do not become a default part or unit',async()=>{
    const f=fixture();
    delete f.input.left.sub_part;
    f.d1.association.footprint={libraryUuid:'other',uuid:'hidden'};
    f.d2.association.footprintUuid='mismatch';
    f.eda.lib_Symbol.getGeometry=async id=>({uuid:id,subPartName:'B',pins:[]});
    const out=await f.read();
    assert.equal(out.left.details.symbol.status,'unit_unresolved');
    assert.equal(out.left.details.footprint.status,'outside_scope');
    assert.equal(out.right.details.symbol.status,'unit_unresolved');
    assert.equal(out.right.details.footprint.status,'inconsistent');
    assert.equal(out.left.pins,null);
    assert.equal(out.right.pads,null);
    assert.doesNotMatch(JSON.stringify(out),/hidden/);
    assert.ok(f.calls.every(([id])=>id==='d1'||id==='d2'));
    f.input.left.sub_part='other';
    assert.equal((await f.read()).issue,'unknown_sub_part');
});

test('identity mismatches and unstable library selection never report a completed comparison',async()=>{
    const f=fixture();
    f.d1.property.supplierId='C2';
    assert.equal((await f.read()).issue,'device_changed');
    f.d1.libraryUuid='project';
    assert.equal((await f.read()).issue,'device_missing');
    const g=fixture();
    let run=0;
    g.eda.lib_LibrariesList.getSystemLibraryUuid=async()=>run++?'changed':'system';
    assert.equal((await g.read()).issue,'system_library_unavailable');
    const h=fixture();
    h.eda.lib_Footprint.getGeometry=async()=>({uuid:'other',pads:[]});
    assert.equal((await h.read()).left.details.footprint.status,'identity_mismatch');
});

test('sensitive or unsupported links are omitted, never followed or marked read',async()=>{
    const f=fixture();
    for(const url of ['https://lcsc.com/hidden?a=b','https://lcsc.com.example.invalid/hidden',
        'data:application/pdf,hidden','https://user:pass@lcsc.com/hidden','file:///hidden']){
        f.d1.property.otherProperty.Datasheet=url;
        assert.deepEqual((await f.read()).left.details.datasheet,{url:null,status:'omitted',content_read:false});
    }
});
