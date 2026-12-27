const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');

const AsyncFunction=(async()=>{}).constructor;
const script=(...files)=>new AsyncFunction('eda','req','uuid','friendlyName','version','Date=globalThis.Date',
    ['desktop',...files].map(f=>readFileSync(join(__dirname,f+'.js'),'utf8')).join('\n'));
const inventory=op=>script('tab_inventory',op);
const saving=op=>script('tab_inventory','source_guard','save_scope',op);
const canvas=op=>script('current_document','source_guard','canvas_source',op);
const tabs=inventory('tabs'),navigate=inventory('navigate'),scope=saving('scope_read'),save=saving('save');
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
    const plan=async (kind='save')=>{
        const s=await call(scope,{document_id:state.active});
        assert.equal(s.summary?.isolated,true);
        return {document_id:state.active,kind,binding:s.binding,document:s.summary.active,
            others:s.summary.open_documents.filter(r=>!r.active),expires:Date.now()/1000+60};
    };
    return {state,eda,call,make,plan,source};
}

test('directory uses matching board child IDs and names, never a namesake alone',async()=>{
    const {state,call,eda}=fixture();
    const directory=script('project');
    const board=id=>({uuid:id,name:'Same',parentProjectUuid:'proj'});
    const one={...board('one'),pcb:{uuid:'C'},schematic:{uuid:'sheet'}};
    const two={...board('two'),pcb:{uuid:'D'}};
    const pcb=id=>({uuid:id,name:'Layout',parentProjectUuid:'proj',parentBoardName:'Same'});
    const parent=(data,id)=>data.items.find(r=>r.id===id).parent_id;
    eda.dmt_Board={getAllBoardsInfo:async()=>[one,two]};
    eda.dmt_Pcb.getAllPcbsInfo=async()=>[pcb('C'),pcb('D'),pcb('no-link')];
    eda.dmt_Schematic.getAllSchematicsInfo=async()=>[{...board('sheet'),parentBoardName:'Same'}];
    state.active='C';
    const tree=await call(directory);
    assert.deepEqual([tree.active_kind,tree.active_id],['pcb','C']);
    assert.deepEqual(['C','D','sheet','A','no-link'].map(id=>parent(tree,id)),['one','two','one','sheet',null]);
    two.name='Renamed';
    assert.equal(parent(await call(directory),'D'),null);
    two.pcb.uuid='C';
    assert.equal(parent(await call(directory),'C'),null);
    one.schematic.parentProjectUuid='other';
    assert.equal(parent(await call(directory),'sheet'),null);
    eda.dmt_Schematic.getAllSchematicPagesInfo=async()=>[{uuid:'A',name:'A',parentSchematicUuid:'sheet',parentProjectUuid:'other'}];
    assert.equal(await call(directory),null);
    assert.deepEqual(state.actions,[]);
});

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

test('scope isolates related pages and saves once before a verified close and reopen',async()=>{
    const {state,call,make,plan}=fixture();
    state.tabs.push(make('B'));
    const together=await call(scope,{document_id:'A'});
    assert.deepEqual([together.summary.isolated,together.summary.related_documents.length],[false,2]);
    delete state.tabs[2].documentUuid;
    const lost=await call(scope,{document_id:'A'});
    assert.deepEqual([lost.summary.isolated,lost.summary.unresolved_page_tabs],[false,1]);
    state.tabs.pop();
    const q=await plan('save_reopen');
    const result=await call(save,q);
    assert.deepEqual([result.state,result.saved,result.closed,result.reopened],['verified',true,true,true]);
    assert.deepEqual(state.actions,[['save','A'],['close','tab-A'],['open','A']]);
});

test('source drift, focus changes and new sibling tabs during a handoff stop dispatch',async()=>{
    for(const cause of ['focus','source','tabs','expired']){
        const {state,call,eda,make,plan,source}=fixture();
        const q=await plan();
        if(cause==='source')state.value='Changed';
        if(cause==='expired')q.expires=0;
        if(cause==='tabs'){
            let n=0;
            eda.sys_FileManager.getDocumentSource=async()=>{
                if(++n===2)state.tabs.push(make('B'));
                return source();
            };
        }
        if(cause==='focus'){
            const project=eda.dmt_Project.getCurrentProjectInfo;
            let n=0;
            eda.dmt_Project.getCurrentProjectInfo=async()=>{
                if(++n===3)state.active='C';
                return project();
            };
        }
        assert.equal((await call(save,q)).state,'rejected',cause);
        assert.deepEqual(state.actions,[],cause);
    }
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
    const bend={primitiveId:'w',net:'V1',line:[0,0,100,0,100,0,100,100]};
    const crop={bounds:[10,70,20,80],highlight_net:'V1'};
    eda.sch_PrimitiveWire.getAll=async()=>[bend];
    assert.equal((await render(crop)).issue,'geometry_empty');
    eda.sch_PrimitiveWire.getAll=async()=>[bend,{primitiveId:'other',line:[50,75,0,75],net:'V2'}];
    assert.equal((await render(crop)).issue,'geometry_no_net');
    const hit=await render({...crop,highlight_net:'V2'});
    assert.equal(hit.geometry.objects,1);
    assert.equal(hit.geometry.highlighted,1);
    assert.deepEqual(state.actions,[]);
});

test('crop follows projected endpoints, outlines, filled boxes, disjoint segments and paths',()=>{
    const source=readFileSync(join(__dirname,'geometry.js'),'utf8');
    const intersects=new Function(source+'\nreturn intersectsCrop;')();
    const test=(shape,data,extra={})=>intersects({shape,data,bounds:[0,0,100,100],...extra},[45,45,55,55]);
    assert.equal(test('endpoints',[0,0,100,100]),false);
    assert.equal(test('segments',[0,0,10,10,90,90,100,100]),false);
    assert.equal(test('path',[0,0,10,10,90,90,100,100]),true);
    assert.equal(test('path',[0,0,100,0,100,100]),false);
    assert.equal(test('box',[0,0,100,100]),false);
    assert.equal(test('box',[0,0,100,100],{kind:'component'}),true);
    const ring={shape:'circle',bounds:[0,0,100,100],data:[50,50],radius:50};
    assert.equal(intersects(ring,[0,0,5,5]),false);
    assert.equal(intersects(ring,[45,45,55,55]),false);
    assert.equal(intersects(ring,[45,95,55,105]),true);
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

test('time spent awaiting the last binding check cannot force an unverifiable save',async()=>{
    for(const delay of ['lastCheck','nativeSave']){
        let now=1700000000000;
        const h=fixture(),native=saving('group_save');
        const visit=(...args)=>native(...args,{now:()=>now});
        h.state.tabs.push(h.make('B'));
        const {binding}=await h.call(scope,{document_id:'A'});
        const input={mode:'review',page_ids:['A','B'],binding,expires:now/1000+600};
        const scene=await h.call(visit,input);
        assert.equal(scene.state,'reviewed');
        const checks=scene.pages.map(({id,tab_id,guard})=>({id,tab_id,guard}));
        const read=h.eda.sys_FileManager.getDocumentSource;
        const save=h.eda.sch_Document.save;
        let mainReads=0;
        h.eda.sys_FileManager.getDocumentSource=async()=>{
            // Starting and restored binding, active source for sizing, then
            // the independent final binding immediately before native save.
            if(h.state.active==='A' && ++mainReads===4 && delay==='lastCheck')now+=17000;
            return read();
        };
        h.eda.sch_Document.save=async()=>{
            if(delay==='nativeSave')now+=17000;
            return save();
        };
        const reply=await h.call(visit,{...input,mode:'save',checks});
        const sent=delay==='nativeSave';
        assert.equal(reply.phase,sent?'readback_deadline':'precondition_deadline');
        assert.equal(reply.state,sent?'unknown':'rejected');
        assert.equal(reply.saved,sent);
        assert.equal(reply.dispatched,sent);
        assert.equal(reply.active_restored,null);
        assert.equal(h.state.active,'A');
        assert.equal(h.state.actions.filter(([kind])=>kind==='save').length,Number(sent));
    }
});

test('the group reply budget is independent of which page is active',async()=>{
    const h=fixture(),visit=saving('group_save');
    h.state.tabs.push(h.make('B'));
    const unit=1024*1024, read=h.eda.sys_FileManager.getDocumentSource;
    let large='x'.repeat(8*unit+1);
    h.eda.sys_FileManager.getDocumentSource=async()=>{
        h.state.value=h.state.active==='B'?large:'small';
        return read();
    };
    const review=async id=>{
        h.state.active=id;
        const {binding}=await h.call(scope,{document_id:id});
        const page_ids=id==='A'?['A','B']:['B','A'];
        const result=await h.call(visit,{mode:'review',binding,page_ids,expires:Date.now()/1000+120});
        assert.equal(h.state.active,id);
        return result;
    };
    assert.equal((await review('A')).state,'reviewed');
    assert.equal((await review('B')).state,'reviewed');
    large='图'.repeat(5*unit);
    const blocked=await review('A');
    assert.equal(blocked.phase,'reply_limit');
    assert.equal(blocked.dispatched,false);
    assert.equal(blocked.pages,undefined);
    assert.ok(h.state.actions.every(([op])=>op==='activate'));
});

test('a group whose individually valid escaped pages overflow the UTF-8 reply budget never dispatches save',async()=>{
    const h=fixture(),visit=saving('group_save');
    h.state.tabs.push(h.make('B'));
    const unit=1024*1024;
    const values={A:'测'.repeat(7*unit/2),B:'\\'.repeat(3*unit/2)};
    const read=h.eda.sys_FileManager.getDocumentSource;
    h.eda.sys_FileManager.getDocumentSource=async()=>{
        h.state.value=values[h.state.active];
        return read();
    };
    const huge=values.A;
    values.A='ok';
    const scene=await h.call(scope,{document_id:'A'});
    const small=await h.call(visit,{mode:'review',binding:scene.binding,page_ids:['A','B'],expires:Date.now()/1000+120});
    assert.equal(small.state,'reviewed');
    const checks=small.pages.map(({id,tab_id,guard})=>({id,tab_id,guard}));
    values.A=huge;
    const {binding}=await h.call(scope,{document_id:'A'});
    const input={mode:'review',page_ids:['A','B'],binding,expires:Date.now()/1000+120};
    const checked=await h.call(visit,input);
    assert.equal(checked.phase,'reply_limit');
    assert.equal(checked.dispatched,false);
    assert.equal(checked.pages,undefined);
    const stopped=await h.call(visit,{...input,mode:'save',checks});
    assert.equal(stopped.phase,'reply_limit');
    assert.equal(stopped.dispatched,false);
    assert.equal(stopped.saved,false);
    assert.equal(h.state.active,'A');
    assert.ok(h.state.actions.every(([op])=>op==='activate'));
});

test('sibling visits return to the starting tab and a later revision invalidates the whole save',async()=>{
    const visit=saving('group_save'),h=fixture();
    h.state.tabs.push(h.make('B'));
    const {binding}=await h.call(scope,{document_id:'A'});
    const input={mode:'review',page_ids:['A','B'],binding,expires:Date.now()/1000+100};
    const first=await h.call(visit,input);
    assert.equal(first.state,'reviewed');
    assert.equal(first.active_restored,true);
    assert.deepEqual(h.state.actions,[['activate','tab-B'],['activate','tab-A']]);
    const checks=first.pages.map(({id,tab_id,guard})=>({id,tab_id,guard}));
    const saveInput={...input,mode:'save',checks};
    const output=await h.call(visit,saveInput);
    assert.deepEqual([output.state,output.saved,output.active_restored],['verified',true,true]);
    const read=h.eda.sys_FileManager.getDocumentSource;
    h.eda.sys_FileManager.getDocumentSource=async()=>h.state.active==='B'?(await read()).replace('Ref','Moved'):read();
    assert.equal((await h.call(visit,saveInput)).state,'rejected');
    assert.equal(h.state.actions.filter(([op])=>op==='save').length,1);
    assert.equal(h.state.active,'A');
});

test('a known sibling with missing or contradictory type cannot disappear from save scope',async()=>{
    for(const tab of [
        {tabId:'tab-B',documentUuid:'B'},
        {tabId:'tab-B',documentUuid:'B',documentType:'1'},
        {tabId:'tab-B',documentUuid:'B',documentType:3},
        {tabId:'opaque',data:{pid:'proj','data-model-sheet-uuid':'B'}},
        {tabId:'B',documentType:-1}
    ]){
        const {state,call,plan}=fixture();
        state.tabs.unshift({tabId:'home',documentType:-1});
        const prior=await plan();
        state.tabs.push(tab);
        assert.equal((await call(scope,{document_id:'A'})).issue,'save_scope_changed');
        assert.equal((await call(save,prior)).state,'rejected');
        assert.deepEqual(state.actions,[]);
    }
});

test('project-scoped split-screen metadata can bind an inactive page without guessing from a tab ID',async()=>{
    const {state,call,eda,make}=fixture();
    state.tabs.push(make('B'),{tabId:'home',documentType:-1});
    // Keep the simulated native focus and document getters independent of
    // the split-tree metadata. Even a tab ID containing A may belong to B.
    state.tabs[2].tabId='opaque-A-token';
    const desk=eda.dmt_EditorControl, tree=desk.getSplitScreenTree;
    let alter=()=>{};
    desk.getSplitScreenTree=async()=>{
        const root=await tree();
        for(const node of root.children){
            const t=node.tabs[0];
            if(t.documentType!==1)continue;
            const id=t.documentUuid;
            delete t.documentUuid;
            t.data={pid:'proj',doctype:1,'data-model-sheet-uuid':id,'data-schematic-uuid':'sheet'};
            alter(t,id);
        }
        return root;
    };
    const first=await call(scope,{document_id:'A'});
    assert.equal(first.summary.isolated,false);
    assert.equal(first.summary.all_tabs_identified,true);
    assert.deepEqual(first.summary.related_documents.map(t=>t.id),['A','B']);
    assert.equal(first.summary.related_documents[1].tab_id,'opaque-A-token');
    const input={mode:'review',page_ids:['A','B'],binding:first.binding,expires:Date.now()/1000+60};
    const visit=saving('group_save');
    assert.equal((await call(visit,{...input,expires:0})).state,'interrupted');
    assert.deepEqual(state.actions,[]);
    assert.equal((await call(visit,input)).state,'reviewed');
    assert.deepEqual(state.actions,[['activate','opaque-A-token'],['activate','tab-A']]);
    state.actions.length=0;
    for(const change of [
        t=>delete t.data.pid,
        t=>t.data.pid='another',
        t=>delete t.data['data-schematic-uuid'],
        t=>t.data['data-schematic-uuid']='another',
        t=>delete t.data['data-model-sheet-uuid'],
        t=>t.data['data-model-sheet-uuid']='absent'
    ]){
        alter=(t,id)=>{if(id==='B')change(t);};
        const pending=await call(scope,{document_id:'A'});
        assert.equal(pending.summary.unresolved_page_tabs,1);
        assert.equal(pending.summary.isolated,false);
        assert.equal((await call(visit,input)).state,'interrupted');
        assert.deepEqual(state.actions,[]);
    }
    alter=(t,id)=>{if(id==='B')t.documentUuid='A';};
    assert.equal((await call(scope,{document_id:'A'})).issue,'save_scope_changed');
    alter=(t,id)=>{if(id==='A')t.data.pid='another';};
    assert.equal((await call(scope,{document_id:'A'})).issue,'save_scope_changed');
    alter=(t,id)=>{if(id==='A')t.data['data-schematic-uuid']='another';};
    assert.equal((await call(scope,{document_id:'A'})).issue,'save_scope_changed');
    alter=(t,id)=>{if(id==='B')t.tabId='A@proj';};
    assert.equal((await call(scope,{document_id:'A'})).issue,'save_scope_changed');
});

test('a group save interrupted by a user focus change never claims restoration or forces focus back',async()=>{
    const visit=saving('group_save');
    for(const [ack,expected] of [[true,'unknown'],[false,'save_failed'],[null,'unknown']]){
        const {state,eda,call,make}=fixture();
        state.tabs.push(make('B'));
        const {binding}=await call(scope,{document_id:'A'});
        const input={mode:'review',page_ids:['A','B'],binding,expires:Date.now()/1000+60};
        const review=await call(visit,input);
        const checks=review.pages.map(({id,tab_id,guard})=>({id,tab_id,guard}));
        eda.sch_Document.save=async()=>{
            state.actions.push(['save',state.active]);
            state.active='C';
            if(ack===null)throw Error('interrupted');
            return ack;
        };
        const result=await call(visit,{...input,mode:'save',checks});
        assert.equal(result.state,expected);
        assert.equal(result.active_restored,null);
        assert.equal(state.active,'C');
        assert.deepEqual(state.actions.at(-1),['save','A']);
        assert.equal(state.actions.filter(([key])=>key==='save').length,1);
    }
});

test('opening a PCB keeps the previous sheet identified and requires the PCB project to match',async()=>{
    const {state,call,eda}=fixture();
    state.tabs.pop();
    const desk=eda.dmt_EditorControl, tree=desk.getSplitScreenTree;
    let pcbProject='proj';
    desk.getSplitScreenTree=async()=>{
        const root=await tree();
        for(const node of root.children){
            const t=node.tabs[0];
            t.data=t.documentType===1 ? {pid:'proj',doctype:1,'data-model-sheet-uuid':'A',
                'data-schematic-uuid':'sheet'} : {pid:pcbProject,doctype:3};
            delete t.documentUuid;
        }
        return root;
    };
    const before=await call(tabs,{document_id:'C'});
    const navigation=await call(navigate,{document:before.requested,binding:before.binding,
        change:{kind:'open_document'}});
    assert.equal(navigation.verified,true);
    assert.deepEqual(state.actions,[['open','C']]);
    const current=await call(scope,{document_id:'C'});
    assert.equal(current.summary.all_tabs_identified,true);
    pcbProject='foreign';
    assert.equal((await call(scope,{document_id:'C'})).issue,'save_scope_changed');
});

test('inactive PCB binding requires the entire native key, matching project and type',async()=>{
    const {state,call,eda}=fixture();
    const board=id=>({uuid:id,name:'Same title',parentProjectUuid:'proj'});
    const boards=[board('C'),board('D'),board('C@D')];
    eda.dmt_Pcb.getAllPcbsInfo=async()=>boards;
    const inspect=async(tabId,data,extra={})=>{
        state.tabs[1]={tabId,documentType:3,data,...extra};
        return call(scope,{document_id:'A'});
    };
    const data={pid:'proj',doctype:3};
    const first=await inspect('C@proj',data);
    assert.equal(first.summary.all_tabs_identified,true);
    assert.deepEqual(first.summary.open_documents.map(row=>row.id),['A','C']);
    assert.equal((await inspect('D@proj',data)).summary.open_documents[1].id,'D');
    for(const [tabId,metadata] of [
        ['C@proj',{pid:'proj'}],['C@proj',{doctype:3}],['C@proj',{...data,pid:'other'}],
        ['C@other',data],['C@D@proj',data],['prefix-C@proj',data],['C@proj-suffix',data]
    ]){
        const read=await inspect(tabId,metadata);
        assert.equal(read.summary.all_tabs_identified,false);
        assert.equal(read.summary.unresolved_pcb_tabs,1);
    }
    assert.equal((await inspect('C@proj',{...data,doctype:1})).issue,'save_scope_changed');
    assert.equal((await inspect('C@proj',data,{documentUuid:'D'})).issue,'save_scope_changed');
    assert.equal((await inspect('A@proj',data)).issue,'save_scope_changed');
    boards.push(board('C@proj'));
    assert.equal((await inspect('C@proj',data)).summary.unresolved_pcb_tabs,1);
    assert.deepEqual(state.actions,[]);
});
