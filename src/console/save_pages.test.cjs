'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {scope,review,canSend,receipt,summary}=require('./save_pages.js');
const {previewTarget}=require('./tools.js');
const digest=c=>c.repeat(64);
const now=100;

function sample(){
  const editor={project:'示例',project_id:'P',window_id:digest('a')};
  const args={...editor,document_id:'a',after_save:'close'};
  const ctx={...editor,page_id:'a',document_id:'a',schematic_id:'sch'};
  const page=id=>({id,name:'同名图页',tab_id:'tab-'+id,kind:'page',schematic_id:'sch',active:id==='a'});
  const active=page('a'),other=page('b');
  const open=[other,{...page('x'),name:'非目标',schematic_id:'second'},active,page('c')];
  const request={...editor,document_id:'a',scope_id:digest('b'),page_ids:['a','b','c']};
  const initial={editor,active,open_documents:open,related_documents:[other,active,open[3]],
    all_tabs_identified:true,can_confirm_export_scope:true,unsaved_changes_known:false,other_sources_verified:false,
    can_save:false,same_document_multiple_tabs:false,isolated:false,applied:false,
    unresolved_page_tabs:0,unresolved_pcb_tabs:0,after_save:'close',plan_id:null,request:null,expires_unix:null,
    review_request:request,scope_id:request.scope_id,revision:digest('c')};
  const checked={editor,request:{...request,pages_sha256:digest('d')},scope_id:request.scope_id,
    pages:request.page_ids.map((id,i)=>({id,tab_id:'tab-'+id,revision:digest(String(i||'c'))})),
    expires_unix:500,plan_id:'500-'+digest('e'),applied:false,saved:false,active_restored:true,sequential:true};
  const saved={plan_id:checked.plan_id,operation:'save_pages',page_id:'a',state:'verified',phase:'complete',
    before_revision:initial.revision,after_revision:initial.revision,scope_id:request.scope_id,
    dispatched:true,transport_error:null,
    host_accepted:true,verified:true,saved:true,active_restored:true,verified_pages:3,independent_persistence_verified:false};
  return {args,ctx,initial,checked,saved};
}

test('原页优先，关联页保持标签顺序。交接清单不可变且不携带其他文档名称',()=>{
  const {args,ctx,initial,checked,saved}=sample();
  const visit=scope(initial,args,ctx);
  assert.deepEqual(visit.args,initial.review_request);
  assert.deepEqual(visit.pages.map(p=>p.id),['a','b','c']);
  assert.ok(Object.isFrozen(visit.args.page_ids));
  assert.doesNotMatch(JSON.stringify(visit),/非目标/);
  assert.match(summary(visit).join(' '),/本步不保存.*另有 1 个.*不执行单页/);
  assert.ok(canSend(visit,'editor.review_pages',visit.args,ctx,now));
  const save=review(checked,visit.args,ctx,visit,now);
  assert.deepEqual(save.args,{request:checked.request,plan_id:checked.plan_id});
  assert.ok(canSend(save,'editor.save_pages',save.args,ctx,now));
  assert.match(summary(save).join(' '),/待保存修改.*逐页备份/);
  assert.ok(receipt(saved,save.args,save));
  assert.equal(previewTarget('editor.save_scope',false,{...initial,...save.args,expires_unix:500},args,args,now),null);
  checked.request.pages_sha256=digest('4');
  assert.equal(save.args.request.pages_sha256,digest('d'));
  assert.equal(canSend(save,save.id,{...save.args,request:checked.request},ctx,now),false);
});

test('无活动页、跨窗口、混入异图或遗漏对应标签都不能准备多页保存',()=>{
  for(const edit of [
    x=>x.initial.active=null, x=>x.ctx.document_id='other', x=>x.ctx.window_id=digest('f'),
    x=>x.ctx.project='另一个工程', x=>x.ctx.project_id='other', x=>x.ctx.pcb_id='pcb',
    x=>x.initial.unresolved_pcb_tabs=1, x=>x.initial.other_sources_verified=true,
    x=>x.initial.open_documents[1].schematic_id='sch', x=>x.initial.related_documents.pop(),
    x=>x.initial.review_request.page_ids=['a','c','b'], x=>x.initial.review_request.page_ids=['a','b','b'],
    x=>x.initial.review_request.extra=true, x=>x.initial.related_documents[0].tab_id='tab-c',
    x=>x.initial.review_request.page_ids=Array.from({length:13},(_,i)=>String(i))
  ]) {
    const x=sample();
    edit(x);
    assert.equal(scope(x.initial,x.args,x.ctx),null);
  }
});

test('逐页回读必须对应原窗口、页序、原活动页修订与单个标签，过期或切换后停用',()=>{
  const {args,ctx,initial,checked,saved}=sample();
  const visit=scope(initial,args,ctx);
  for(const change of [
    x=>x.pages[1].tab_id='different',x=>x.pages[1].tab_id=x.pages[0].tab_id,
    x=>x.pages[0].revision=digest('4'),x=>x.pages[2].id='b',x=>x.active_restored=false,
    x=>x.request.pages_sha256='invalid',x=>x.request.scope_id=digest('f'),x=>x.editor.window_id=digest('f'),
    x=>x.request.page_ids.reverse(),x=>x.saved=true,x=>x.sequential=false,x=>x.expires_unix=501
  ]){
    const incorrect=structuredClone(checked);
    change(incorrect);
    assert.equal(review(incorrect,visit.args,ctx,visit,now),null);
  }
  const save=review(checked,visit.args,ctx,visit,now);
  assert.equal(canSend(save,save.id,save.args,ctx,500),false);
  for(const key of ['window_id','document_id','project','project_id','page_id','schematic_id']){
    const next={...ctx,[key]:'changed'};
    assert.equal(canSend(visit,visit.id,visit.args,next,now),false);
    assert.equal(canSend(save,save.id,save.args,next,now),false);
  }
  for(const patch of [{dispatched:false},{transport_stage:"reply_unbound"},{dispatched:undefined},{transport_error:'cli_timeout'},
    {active_restored:false},{saved:false},{verified_pages:2},{page_id:'c'},
    {before_revision:digest('5'),after_revision:digest('5')},{scope_id:digest('e')},{independent_persistence_verified:true}])
    assert.equal(receipt({...saved,...patch},save.args,save),false);
});
