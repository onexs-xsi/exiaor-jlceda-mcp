const {test}=require('node:test');
const assert=require('node:assert/strict');
const {assetChoices}=require('./asset_choices.js');
const {createDom,named}=require('./test_dom.cjs');

const target={project:'示例',project_id:'proj',window_id:'a'.repeat(64)};
const base={editor:target,observed_at:'2026-12-26T00:00:00Z'};
const page={offset:0,total:1,next_offset:null};
const library_id='project';
const declared=id=>({status:'declared',id});
const summary=(asset_type,id,fields={})=>{
  const asset={id,name:'示例'};
  return {...base,...page,role:'project',asset_type,library_id,asset,
    view:'summary',units:null,items:[{...asset,...fields}]};
};
const next=(id,args,v,index,context=target)=>assetChoices(id,args,v,index,context).map(r=>r.next);

test('library to keyword search to selected hit never carries previous authorizations or search terms',()=>{
  const v={...base,items:[{library_id,role:'project',status:'available'},
    {library_id:null,role:'system',status:'unavailable'}]};
  const stale={...target,save:true,confirmed_scope:'stale',query:'old',page:8};
  const searches=next('parts.libraries',stale,v,0);
  assert.deepEqual(searches.map(r=>r.args.asset_type),['device','symbol','footprint','model']);
  assert.deepEqual(searches[0],{id:'parts.assets',args:{...target,library_id,asset_type:'device'}});
  assert.deepEqual(next('parts.libraries',stale,v,1),[]);
  const a={...searches[0].args,query:'芯片',page_size:2};
  const hits={...base,role:'project',asset_type:'device',library_id,page:1,page_size:2,
    may_have_more:true,items:[{id:'d1'},{id:'d2'}]};
  assert.deepEqual(next('parts.assets',a,hits,1),[
    {id:'parts.asset',args:{...target,library_id,id:'d2',asset_type:'device',view:'summary'}}
  ]);
  for(const index of [null,2,-1,0.5]) assert.deepEqual(next('parts.assets',a,hits,index),[]);
  for(const drift of [{window_id:'b'.repeat(64)},{project_id:'other'},{project:'other'}])
    assert.deepEqual(next('parts.assets',a,hits,0,{...target,...drift}),[]);
  assert.deepEqual(next('parts.assets',a,{...hits,library_id:'system'},0),[]);
});

test('expanded rows of device and footprint summaries keep the exact link target',()=>{
  const args={...target,library_id,asset_type:'device',id:'d'};
  const d=summary('device','d',{symbol:declared('s'),footprint:declared('fp')});
  const symbol=next('parts.asset',args,d,0)[0];
  const footprint=next('parts.asset',args,d,1)[0];
  assert.deepEqual(symbol.args,{...target,library_id,id:'s',asset_type:'symbol',view:'summary'});
  assert.deepEqual(footprint.args,{...target,library_id,id:'fp',asset_type:'footprint',view:'summary'});
  const f=summary('footprint','fp',{model_3d:declared('m')});
  assert.deepEqual(next(footprint.id,footprint.args,f,0)[0].args,{...footprint.args,view:'pads'});
  const model=next(footprint.id,footprint.args,f,1)[0];
  assert.deepEqual(model.args,{...target,library_id,id:'m',asset_type:'model',view:'summary'});
  assert.deepEqual(next(model.id,model.args,summary('model','m'),0),[]);
  for(const status of ['outside_scope','not_reported','unqualified','inconsistent']){
    d.items[0].footprint={status};
    assert.deepEqual(next('parts.asset',args,d,1),[]);
  }
});

test('unit choice is exact and explicit, with no guesses for duplicate or partial lists',()=>{
  const args={...target,library_id,asset_type:'symbol',id:'s'};
  const select=(names,i,n=names.length)=>next('parts.asset',args,summary('symbol','s',{
    sub_parts:names,sub_part_count:n,sub_parts_truncated:n>names.length
  }),i);
  const selected=select(['A','B'],1)[0];
  assert.deepEqual(selected.args,{...args,sub_part:'B',view:'pins'});
  assert.deepEqual(select([],0)[0].args,{...args,view:'pins'});
  assert.deepEqual(select(['A','A'],0),[]);
  assert.deepEqual(select(['A',null],1),[]);
  assert.deepEqual(select(Array.from({length:256},(_,i)=>String(i)),1,300),[]);
  const v={...summary('symbol','s'),view:'pins',asset:{id:'s',selected_sub_part:'B'},
    items:[],total:0,units:{symbol:'10 mil',rotation:'deg'}};
  assert.deepEqual(next('parts.asset',selected.args,v,null)[0].args,{...args,view:'summary'});
  assert.deepEqual(next('parts.asset',{...selected.args,sub_part:'A'},v,null),[]);
});

test('instance drill-down uses confirmed project lookups, never a library paired with a getter',()=>{
  const req={...target,id:'c',page_id:'sheet'};
  const refs=id=>({status:'present',lookup_id:id,page_attribute:{id,status:'present'},
    reported:{id,library_id:'foreign'},reported_library:'non_project',id_agreement:true});
  const references={device:refs('d'),symbol:refs('s'),footprint:refs('fp')};
  const summary={pins:{total:2},symbol_pins:{total:2},pads:{total:2},numbers:2};
  const v={...base,...page,view:'summary',items:[summary],summary,references,available:true,
    project_library_id:library_id,project_device:{id:'d'},instance:{id:'c'},page:{id:'sheet'},
    units:{pins:'10 mil',symbol_pins:'10 mil',pads:'mil',rotation:'deg'}};
  const select=(i,ctx=req)=>next('parts.instance',req,v,i,ctx);
  assert.deepEqual(select(2),[{id:'parts.asset',args:{...target,library_id,id:'fp',asset_type:'footprint',view:'summary'}}]);
  assert.ok(select(null).some(link=>link.id==='parts.instance' && link.args.view==='numbers'));
  Object.assign(references.footprint,{association_basis:'getter_only',page_attribute:{id:null,status:'empty'},
    project_item:{id:'fp',library_id},id_agreement:null});
  assert.deepEqual(select(null).find(link=>link.id==='parts.binding')?.args,
    {...target,library_id,symbol_id:'s',footprint_id:'fp'});
  references.footprint.project_item={id:'fp',library_id:'foreign'};
  assert.deepEqual(select(2),[]);
  const original=v.project_library_id;
  v.project_library_id='project';
  references.footprint.project_item=null;
  references.footprint.status='identity_mismatch';
  assert.deepEqual(select(null).find(link=>link.id==='parts.binding')?.args,
    {...target,library_id:'project',scope:'project_geometry',symbol_id:'s',footprint_id:'fp'});
  references.footprint.reported.id='different';
  assert.equal(select(null).find(link=>link.id==='parts.binding'),undefined);
  v.project_library_id=original;
  references.footprint=refs('fp');
  for(const drift of [{page_id:'other'},{pcb_id:'board'}]) assert.deepEqual(select(2,{...req,...drift}),[]);
  v.project_device.id='other';
  assert.deepEqual(select(0),[]);
  const r=references.symbol;
  r.id_agreement=false;
  assert.deepEqual(select(1),[]);
  r.id_agreement=null;
  r.page_attribute={id:null,status:'absent'};
  assert.deepEqual(select(1),[]);
  r.reported_library='project';
  r.reported.library_id=library_id;
  assert.equal(select(1)[0].args.id,'s');
  r.status='unit_unresolved';
  assert.deepEqual(select(1),[]);
});

test('only a known system code can prepare the first side of a comparison',()=>{
  const detail=summary('device','d1',{symbol:declared('s'),footprint:declared('fp'),part:'C1'});
  const args={...target,asset_type:'device',library_id,id:'d1'};
  assert.deepEqual(next('parts.asset',args,detail,null),[
    {id:'parts.binding',args:{...target,library_id,symbol_id:'s',footprint_id:'fp',scope:'project_geometry'}},
    {id:'parts.binding',args:{...target,library_id,symbol_id:'s',footprint_id:'fp'}}
  ]);
  const system={...detail,role:'system',library_id:'system'};
  const a={...args,library_id:'system',save:true,right:{id:'old'}};
  assert.deepEqual(next('parts.asset',a,system,null),[
    {id:'parts.compare',args:{...target,left:{device_id:'d1',expected_part:'C1'},view:'summary'}}
  ]);
  system.items[0].part=null;
  assert.deepEqual(next('parts.asset',a,system,null),[]);
});

test('only a project inventory and detail match can seed one existing definition on an active page',()=>{
  const page={...target,page_id:'sheet',document_id:'sheet',pcb_id:''};
  for(const asset_type of ['symbol','footprint']){
    const fields=asset_type==='symbol'?{symbol_type:2,sub_part_count:1,sub_parts:['A'],sub_parts_truncated:false}:
      {model_3d:{status:'not_reported'}};
    const v={...summary(asset_type,'obj',fields),identity_evidence:'project_search_and_get'};
    if(asset_type==='symbol')v.asset.symbol_type=2;
    const a={...target,asset_type,id:'obj',library_id,plan_id:'stale',symbol_id:'old',footprint_id:'old',save:true};
    const choices=(ctx=page,extra={})=>next('parts.asset',a,{...v,...extra},null,ctx);
    assert.deepEqual(choices(),[{id:'parts.link_preview',args:{...target,library_id,page_id:'sheet',
      [asset_type+'_id']:'obj',[asset_type+'_name']:'示例'}}]);
    for(const drift of [{window_id:''},{project_id:'another'},{page_id:''},{document_id:'other'},{pcb_id:'board'}])
      assert.deepEqual(choices({...page,...drift}),[]);
    for(const drift of [{role:'system'},{identity_evidence:'get'},{items:[{...v.items[0],name:'改名'}]}])
      assert.deepEqual(choices(page,drift),[]);
    const outOfScope=asset_type==='symbol'?{sub_part_count:2,sub_parts:['A','B']}:
      {model_3d:declared('model')};
    assert.deepEqual(choices(page,{items:[{...v.items[0],...outOfScope}]}),[]);
  }
});

function pairFixture(){
  const {window,root}=createDom('window.doc=document;','asset-pair');
  const pair=assetChoices.pairing(window.doc);
  const opened=[],errors=[];
  const ctx={...target,page_id:'sheet',document_id:'sheet',tab_id:'tab',pcb_id:''};
  function attach(type){
    const sym=type==='symbol',id=sym?'s':'f';
    const fields=sym?{symbol_type:2,sub_part_count:1,sub_parts:['A'],sub_parts_truncated:false}:
      {model_3d:{status:'not_reported'}};
    const v={...summary(type,id,fields),identity_evidence:'project_search_and_get'};
    v.items[0].name=v.asset.name=sym?'双端 · A':'顶层焊盘';
    if(sym)v.asset.symbol_type=2;
    const a={...target,asset_type:type,id,library_id,view:'summary'};
    const now={args:{...a},context:{...ctx}};
    root.replaceChildren();
    pair.attach(root,v,a,ctx,()=>now,next=>opened.push(next),msg=>errors.push(msg));
    return {v,now};
  }
  return {root,pair,opened,errors,ctx,attach};
}

test('a scoped choice opens the other search then carries only the two exact assets into one preview form',async()=>{
  for(const first of ['symbol','footprint']){
    const f=pairFixture(),symbol=first==='symbol',other=symbol?'footprint':'symbol';
    f.attach(first);
    const start=named(f.root,symbol?'暂选此符号 · 查封装':'暂选此封装 · 查符号');
    await start.fire();
    assert.ok(start.disabled);
    assert.deepEqual(f.opened,[{id:'parts.assets',args:{...target,library_id,asset_type:other}}]);
    f.pair.sync('parts.assets',f.ctx,{...f.opened[0].args,query:'只用于查询'});
    f.attach(other);
    const take=named(f.root,'带入符号和封装 · 填写关联器件');
    await take.fire();
    assert.ok(take.disabled);
    assert.deepEqual(f.opened[1],{id:'parts.link_preview',args:{...target,library_id,page_id:'sheet',
      symbol_id:'s',symbol_name:'双端 · A',footprint_id:'f',footprint_name:'顶层焊盘'}});
    f.attach(other);
    assert.doesNotMatch(f.root.textContent,/已暂选/);
    assert.deepEqual(f.errors,[]);
  }
});

test('switching context, editing the result or clearing the selection cannot combine old evidence',async()=>{
  for(const alter of ['window','args','result','clear','tab','library','list']){
    const f=pairFixture();
    f.attach('symbol');
    await named(f.root,'暂选此符号 · 查封装').fire();
    if(alter==='tab')f.pair.sync('parts.assets',{...f.ctx,tab_id:'elsewhere'});
    if(alter==='library')f.pair.sync('parts.assets',f.ctx,{library_id:'system'});
    if(alter==='list')f.pair.sync(null,f.ctx);
    const {v,now}=f.attach('footprint');
    if(alter==='args')now.args.id='changed';
    if(alter==='window')now.context.window_id='b'.repeat(64);
    if(alter==='result')v.items[0].name=v.asset.name='another';
    if(['window','args','result'].includes(alter)){
      await named(f.root,'带入符号和封装 · 填写关联器件').fire();
      assert.equal(f.errors.length,1);
    }else if(alter==='clear')await named(f.root,'清空暂选').fire();
    f.attach('footprint');
    assert.doesNotMatch(f.root.textContent,/已暂选|带入符号和封装/);
    assert.equal(f.opened.length,1);
  }
});

test('only a bound active page can receive a project placement, without a location or save permission',()=>{
  const detail=summary('device','d1',{symbol:declared('s'),footprint:declared('fp'),part:'C1'});
  const args={...target,asset_type:'device',library_id,id:'d1',save:true,x:10,y:20};
  const choice=(c,r=detail)=>next('parts.asset',args,r,null,c).find(x=>x.id==='schematic.preview');
  const page={...target,page_id:'p',x:91,y:22,save:true};
  assert.deepEqual(choice(page),{id:'schematic.preview',kind:'add_part',args:{...target,page_id:'p',save:false,
    change:{kind:'add_part',library_id,device_id:'d1',expected_part:'C1'}}});
  for(const p of [{page_id:''},{pcb_id:'board'},{project_id:'other'},{window_id:undefined},{window_id:'b'.repeat(64)}]){
    assert.equal(choice({...page,...p}),undefined);
  }
  for(const p of [{part:'c1'},{part:null},{symbol:{status:'external',id:null}}]){
    assert.equal(choice(page,{...detail,items:[{...detail.items[0],...p}]}),undefined);
  }
});

test('comparison view changes keep both exact IDs and confirmed units and drop stale offsets',()=>{
  const side=(device_id,part)=>({device_id,part,selected_sub_part:'A',sub_parts:['A','B'],sub_part_count:2,
    symbol:{id:'s',status:'present'},footprint:{id:'fp',status:'present'},
    datasheet:{status:'not_reported',content_read:false,url:null}});
  const a={...target,left:{device_id:'a',expected_part:'C1',sub_part:'A'},
    right:{device_id:'b',expected_part:'C2',sub_part:'A'},attributes:['Voltage']};
  const counts={left:{total:1},right:{total:1}};
  const v={...base,...page,source:'system',library_id:'system',left:side('a','C1'),right:side('b','C2'),
    attributes:['Voltage'],summary:{numbers:1,pins:counts,pads:counts},
    units:{pins:'10 mil',pads:'mil',rotation:'deg'},view:'summary',items:[{}]};
  const links=next('parts.compare',{...a,offset:0,limit:3},v,null);
  assert.deepEqual(links.find(r=>r.id==='parts.select').args,{...target,candidates:[a.left,a.right]});
  assert.deepEqual(links.find(r=>r.args.view==='terminals'),{id:'parts.compare',args:{...a,view:'terminals'}});
  assert.equal(links.filter(r=>r.id==='parts.asset').length,2);
  assert.deepEqual(next('parts.compare',a,{...v,left:{...v.left,selected_sub_part:'B'}},null),[]);
});
