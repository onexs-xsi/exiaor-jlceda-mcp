const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const Async=Object.getPrototypeOf(async()=>{}).constructor;
const compare=new Async('eda','req',['parts_fields','parts_public','parts_candidates','parts_compare'].map(file=>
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

const select=new Async('eda','req',['parts_fields','parts_public','parts_candidates','parts_select'].map(file=>
    readFileSync(join(__dirname,'editor',file+'.js'),'utf8')).join('\n'));

function selection(){
    const f=fixture();
    const input={candidates:[f.input.left,f.input.right],counts:{pins:true,pads:true},attributes:['Value','Inline']};
    return {...f,input,select:()=>select(f.eda,{input})};
}

test('selection keeps exact system units and row counts, omitting unrelated values',async()=>{
    const f=selection();
    f.d1.association.footprint.name='R0603';
    f.d2.association.footprint={libraryUuid:'other',uuid:'foreign',name:'R0603'};
    const out=await f.select();
    assert.equal(out.items[0].details.package,'R0603');
    assert.equal(out.items[1].details.package,null);
    assert.deepEqual(out.items.map(x=>[x.details.selected_sub_part,x.pins,x.pads]),[['B',1,1],['A',1,null]]);
    assert.equal(out.items[0].specs[0].value,'100nF');
    assert.equal(out.items[0].specs[1].status,'omitted');
    assert.doesNotMatch(JSON.stringify(out),/hidden|foreign/);
    assert.ok(f.calls.every(([_,library])=>library==='system'));
    assert.ok(!f.calls.some(([id])=>id==='d2f'));
});

test('a stale ID, changed part or invalid unit never borrows values from another candidate',async()=>{
    const f=selection();
    f.d1.property.supplierId='C999';
    delete f.input.candidates[1].sub_part;
    const out=await f.select();
    assert.deepEqual(out.items[0],{issue:'device_changed'});
    assert.equal(out.items[1].details.symbol.status,'unit_unresolved');
    assert.equal(out.items[1].pins,null);
    assert.equal(out.items[1].pads,1);
    f.d1.libraryUuid='project';
    f.input.candidates[1].sub_part='C';
    assert.deepEqual((await f.select()).items,[{issue:'device_missing'},{issue:'unknown_sub_part'}]);
});

test('attribute-only selection skips geometry and a changed system scope discards the batch',async()=>{
    const f=selection();
    f.input.counts={pins:false,pads:false};
    await f.select();
    assert.deepEqual(f.calls,[['d1','system'],['d2','system']]);
    let calls=0;
    f.eda.lib_LibrariesList.getSystemLibraryUuid=async()=>calls++?'changed':'system';
    assert.deepEqual(await f.select(),{issue:'system_library_unavailable'});
});

test('selection never substitutes 0 or a guessed terminal count for absent or foreign geometry',async()=>{
    const f=selection();
    f.eda.lib_Footprint.getGeometry=async id=>({uuid:id,pads:[{}]});
    f.eda.lib_Symbol.getGeometry=async id=>({uuid:id,libraryUuid:'other',pins:[{pinNumber:'1'}]});
    const {items}=await f.select();
    assert.ok(items.every(item=>item.pins===null && item.pads===null));
    assert.equal(items[0].details.symbol.status,'identity_mismatch');
    assert.equal(items[0].details.footprint.status,'invalid_geometry');
});

test('a failed exact device lookup does not hide the next candidate or echo an exception',async()=>{
    const f=selection();
    const get=f.eda.lib_Device.get;
    f.eda.lib_Device.get=async(id,lib)=>{
        if(id==='d1') throw Error('fixture secret');
        return get(id,lib);
    };
    const out=await f.select();
    assert.deepEqual(out.items[0],{issue:'device_unavailable'});
    assert.equal(out.items[1].details.device_id,'d2');
    assert.doesNotMatch(JSON.stringify(out),/fixture secret/);
});

test('selection returns only projected supplier and restricted sheet metadata without extra service calls',async()=>{
    const f=selection();
    Object.assign(f.d1.property,{manufacturer:'Maker',manufacturerId:'Model',supplier:'Catalog'});
    const attrs=f.d2.property.otherProperty;
    Object.assign(attrs,{Datasheet:'https://datasheet.lcsc.com/demo.pdf?token=hidden',Stock:'hidden',Price:'hidden'});
    f.input.counts={pins:false,pads:false};
    const out=await f.select();
    assert.deepEqual(f.calls,[['d1','system'],['d2','system']]);
    const [a,b]=out.items;
    assert.equal(a.details.manufacturer,'Maker');
    assert.equal(a.details.model,'Model');
    assert.equal(a.details.supplier,'Catalog');
    assert.equal(b.details.supplier,null);
    assert.deepEqual(a.details.datasheet,{status:'declared_https',url:'https://datasheet.lcsc.com/sample.pdf',content_read:false});
    assert.deepEqual(b.details.datasheet,{status:'omitted',url:null,content_read:false});
    assert.doesNotMatch(JSON.stringify(out),/hidden|token|Stock|Price/);
    delete attrs.Datasheet;
    assert.deepEqual((await f.select()).items[1].details.datasheet,{status:'not_reported',url:null,content_read:false});
});
