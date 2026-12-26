const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');

const AsyncFunction=(async()=>{}).constructor;
const script=(...files)=>new AsyncFunction('eda','req','uuid','friendlyName','version',
    ['desktop',...files].map(f=>readFileSync(join(__dirname,f+'.js'),'utf8')).join('\n'));
const inventory=op=>script('tab_inventory',op);
const canvas=op=>script('current_document','source_guard','canvas_source',op);
const tabs=inventory('tabs'),navigate=inventory('navigate');
const view=script('source_guard','current_document','selection','view');
const observe=script('current_document','selection','selection_read');

function fixture(){
    const project={uuid:'proj',friendlyName:'Demo'};
    const parent={uuid:'sheet',name:'Circuit',parentProjectUuid:project.uuid};
    const pages=['A','B'].map(uuid=>({uuid,name:'Same title',parentSchematicUuid:parent.uuid}));
    const pcb={uuid:'C',name:'Same title',parentProjectUuid:project.uuid};
    const make=id=>({tabId:'tab-'+id,documentType:id==='C'?3:1,documentUuid:id});
    const state={tabs:[make('A'),make('C')],active:'A',selected:[],actions:[],value:'Ref',revision:1};
    const doc=()=>{
        const tab=state.tabs.find(x=>x.documentUuid===state.active);
        return tab && {uuid:state.active,parentProjectUuid:project.uuid,tabId:tab.tabId,documentType:tab.documentType};
    };
    const act=(...a)=>{state.actions.push(a);return true;};
    const editor={
        getSplitScreenTree:async()=>({children:state.tabs.map(t=>({tabs:[{...t}]}))}),
        waitForDocumentReady:async tab=>doc()?.tabId===tab,
        activateDocument:async tab=>{
            state.active=state.tabs.find(t=>t.tabId===tab)?.documentUuid;
            return act('activate',tab);
        },
        openDocument:async id=>{
            const tab=make(id);
            state.active=id;
            state.tabs.push(tab);
            act('open',id);
            return tab.tabId;
        },
        closeDocument:async tab=>{
            state.tabs=state.tabs.filter(t=>t.tabId!==tab);
            state.active=state.tabs[0]?.documentUuid;
            return act('close',tab);
        },
        zoomToRegion:async(...v)=>act('region',...v),
        getCurrentRenderedAreaImage:async tab=>{
            assert.equal(tab,doc().tabId);
            return new Blob([new Uint8Array(90)]);
        }
    };
    const selection={
        getAllSelectedPrimitives_PrimitiveId:async()=>state.selected.slice(),
        getCurrentMousePosition:async()=>({x:4,y:2}),
        clearSelected:async()=>{state.selected=[];return act('clear');},
        doSelectPrimitives:async ids=>{state.selected=ids;return act('select',...ids);}
    };
    const document={save:async()=>{state.revision++;return act('save',state.active);}};
    const source=()=>{
        const head={uuid:state.active,docType:state.active==='C'?'PCB':'SCH_PAGE',version:state.revision};
        return '{"type":"DOCHEAD"}||'+JSON.stringify(head)+'|\n{"type":"TEXT","id":"T"}||'+
            JSON.stringify({content:state.value})+'|\n';
    };
    const eda={
        dmt_EditorControl:editor,dmt_Project:{getCurrentProjectInfo:async()=>({...project})},
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>doc()},
        dmt_Schematic:{getAllSchematicsInfo:async()=>[parent],getAllSchematicPagesInfo:async()=>pages,
            getCurrentSchematicPageInfo:async()=>pages.find(p=>p.uuid===state.active)},
        dmt_Pcb:{getAllPcbsInfo:async()=>[pcb],getCurrentPcbInfo:async()=>state.active==='C'?pcb:null},
        sys_FileManager:{getDocumentSource:async()=>source()},
        sch_SelectControl:selection,pcb_SelectControl:selection,sch_Document:document,pcb_Document:document,
        sch_PrimitiveWire:{getAll:async()=>[{primitiveId:'W',line:[10,5,20,5],net:'V1'}]},
        sch_PrimitiveText:{getAll:async()=>[{primitiveId:'T',content:state.value,x:17,y:-3}]}
    };
    const call=(fn,input={})=>fn(eda,{input},project.uuid,project.friendlyName,'v');
    return {state,eda,call,make,source};
}

test('tab identifiers, navigation and selection remain scoped despite identical titles',async()=>{
    const {state,call,eda}=fixture();
    const first=await call(tabs,{document_id:'C'});
    const args={document:first.requested,binding:first.binding,change:{kind:'activate_tab',tab_id:'tab-C'}};
    assert.equal((await call(navigate,{...args,change:{...args.change,tab_id:'tab-A'}})).issue,'tab_conflict');
    assert.equal((await call(navigate,args)).verified,true);
    assert.equal((await call(navigate,args)).issue,'tabs_changed');
    state.selected=['S'];
    const target={document_id:'C',tab_id:'tab-C',expected_ids:['S']};
    assert.equal((await call(view,{...target,change:{kind:'set_selection',ids:['missing']}})).issue,'primitive_missing');
    assert.equal((await call(view,{...target,change:{kind:'set_selection',ids:['T']}})).verified,true);
    const result=await call(observe,{document_id:'C',wait_ms:100,previous_ids:['S']});
    assert.deepEqual([result.ids,result.changed,result.cursor,result.units],[['T'],true,{x:4,y:2},'mil']);
    const region={kind:'fit_region',left:0,right:400,top:0,bottom:300};
    assert.equal((await call(view,{document_id:'C',change:region})).verified,true);
    assert.deepEqual(state.actions,[['activate','tab-C'],['clear'],['select','T'],['region',0,400,0,300,'tab-C']]);
    const again=await call(tabs,{document_id:'B'});
    eda.dmt_EditorControl.waitForDocumentReady=async()=>false;
    const pending=await call(navigate,{document:again.requested,binding:again.binding,change:{kind:'open_document'}});
    assert.deepEqual([pending.dispatched,pending.state,pending.verified],[true,'unknown',false]);
});

test('PCB map accepts adjacent source doubles but still rejects a real displacement',async()=>{
    const {state,eda,call}=fixture();
    state.active='C';
    const prev=eda.sys_FileManager.getDocumentSource;
    let x=1024.0000000000002;
    eda.sys_FileManager.getDocumentSource=async()=>await prev()+
        '{"type":"COMPONENT","id":"C1"}||'+JSON.stringify({layerId:1,x,y:3})+'|\n';
    eda.pcb_PrimitiveComponent={getAll:async()=>[{
        getState_PrimitiveId:()=>'C1',getState_Designator:()=>'U1',getState_X:()=>1024,
        getState_Y:()=>3,getState_Layer:()=>1,getAllPins:async()=>[]
    }]};
    const query=()=>call(canvas('map'),{document_id:'C'});
    assert.equal((await query()).items.find(r=>r.id==='C1').basis,'anchor');
    x+=0.00001;
    assert.equal((await query()).items.some(r=>r.id==='C1'),false);
    assert.deepEqual(state.actions,[]);
});

test('geometry crops and exact highlights use an offscreen canvas and never change native zoom',async()=>{
    const {state,eda,call}=fixture();
    const src=['desktop','current_document','source_guard','canvas_source','map','geometry','viewport']
        .map(f=>readFileSync(join(__dirname,f+'.js'),'utf8')).join('\n');
    let strokes=0;
    class Surface {
        constructor(w,h){assert.deepEqual([w,h],[1600,1060]);}
        getContext(){
            return new Proxy({measureText:()=>({width:22}),stroke:()=>strokes++},{
                get:(obj,prop)=>obj[prop]??(()=>{})});
        }
        async convertToBlob(){ return new Blob([new Uint8Array(90)]); }
    }
    eda.dmt_EditorControl.getCurrentRenderedAreaImage=()=>{throw Error("must use coordinates");};
    const canvasScript=new AsyncFunction('eda','req','uuid','friendlyName','version','OffscreenCanvas',src);
    const render=props=>call((...args)=>canvasScript(...args,Surface),
        {document_id:'A',mode:'geometry',max_bytes:200,...props});
    const view=await render({bounds:[9,4,21,6],highlight_net:'V1'});
    assert.equal(view.mode,'geometry');
    assert.equal(view.geometry.objects,1);
    assert.equal(view.geometry.highlighted,1);
    assert.ok(strokes>0);
    assert.equal((await render({highlight_net:'absent'})).issue,'geometry_no_net');
    assert.equal((await render({bounds:[45,45,65,65]})).issue,'geometry_empty');
    assert.equal((await render({layer:1})).issue,'geometry_filter');
    assert.deepEqual(state.actions,[]);
});

test('canvas observations expose incomplete families and reject changes during capture',async()=>{
    const {state,call,eda}=fixture();
    const q={document_id:'A',max_bytes:200};
    const map=await call(canvas('map'),q);
    assert.equal(map.coverage.find(c=>c.family==='components').state,'unavailable');
    assert.deepEqual(map.items.find(r=>r.id==='W').bounds,[10,5,20,5]);
    assert.equal((await call(canvas('viewport'),q)).bytes,90);
    const capture=eda.dmt_EditorControl.getCurrentRenderedAreaImage;
    eda.dmt_EditorControl.getCurrentRenderedAreaImage=async id=>{state.value='Later';return capture(id);};
    assert.equal((await call(canvas('viewport'),q)).issue,'map_changed');
    assert.deepEqual(state.actions,[]);
});
