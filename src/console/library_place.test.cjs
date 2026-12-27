'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createDom}=require('./test_dom.cjs');
const create=require('./library_create.js'),api=require('./library_place.js');

const project={project:'演示',project_id:'p',window_id:'1'.repeat(64),page_id:'s'};
const context={...project,document_id:'s',pcb_id:''};
const revision='2'.repeat(64),creation_plan_id='12345-'+'3'.repeat(64),plan_id='12346-'+'4'.repeat(64);
const draft={request:create.template(project,'pair'),plan_id:creation_plan_id};
const ids={device_id:'dev',symbol_id:'sym',footprint_id:'fp',library_id:'project'};
const device={...ids,name:draft.request.name,window_id:project.window_id,terminal_count:2,
  layout_sha256:'a'.repeat(64),definition_sha256:'b'.repeat(64),readback_sha256:'c'.repeat(64)};
const verified={state:'verified',phase:'complete',verified:true,page_id:'s',project_id:'p',window_id:project.window_id,
  before_revision:revision,saved:false,independent_persistence_verified:false};
const created={...verified,...device,operation:'create_project_device',plan_id:creation_plan_id,
  after_revision:revision,device_evidence:'project_search'};
const args={...project,creation_plan_id,x:250.5,y:-100};
const request={...args,rotation:0,mirror:false};
const preview={request,editor:project,page_id:'s',device,plan_id,expires_unix:12346,revision,applied:false,
  designator_template:'R?',supplier_part:null,units:{xy:'10 mil',rotation:'deg'},
  pins:[{number:'01',x:200.5,y:-100},{number:'02',x:300.5,y:-100}]};
const submitted={request,plan_id};
const receipt={...verified,...ids,operation:'place_project_device',plan_id,creation_plan_id,primitive_id:'i',
  after_revision:'d'.repeat(64),pins_sha256:'e'.repeat(64),readback_sha256:device.readback_sha256,
  post_library_sha256:device.readback_sha256,library_content_sha256:'1'.repeat(64),reference_evidence:'qualified_refs',
  terminal_count:2,footprint_source:'empty',unique_id:'',uid_pending:true,designator:'R?',designator_pending:true};

test('only a verified creation and original active schematic page can open an unpositioned draft',()=>{
  const expected={id:'parts.place_preview',args:{...project,creation_plan_id}};
  assert.deepEqual(api.target(created,draft,context),expected);
  for(const change of [{project:'别处'},{project_id:'other'},{window_id:'8'.repeat(64)},{page_id:'other'},
      {document_id:'other'},{page_id:''},{pcb_id:'pcb'}]){
    assert.equal(api.target(created,draft,{...context,...change}),null);
  }
  for(const change of [{state:'unknown',verified:false},{device_id:'fp'},{definition_sha256:null},{saved:true}]){
    assert.equal(api.target({...created,...change},draft,context),null);
  }
  const scripts=['library_create','library_place'].map(s=>readFileSync(require.resolve('./'+s+'.js'),'utf8')).join('\n');
  const {window}=createDom(scripts,require.resolve('./library_place.js'));
  assert.deepEqual(JSON.parse(JSON.stringify(window.libraryPlace.target(created,draft,context))),expected);
});

test('preview checks defaults, project, plan, grid, revision and contact identity',()=>{
  assert.deepEqual(api.preview(preview,args).rows[0],[['01'],['200.5'],['-100']]);
  for(const change of [{x:250},{rotation:180},{mirror:true},{window_id:'f'.repeat(64)},
      {expected_revision:'e'.repeat(64)},{creation_plan_id:plan_id}]){
    assert.equal(api.preview(preview,{...args,...change}),null);
  }
  for(const change of [{device:{...device,window_id:'9'.repeat(64)}},{units:{xy:'mm',rotation:'deg'}},
      {device:{...device,terminal_count:1}},{plan_id:creation_plan_id},{applied:true}]){
    assert.equal(api.preview({...preview,...change},args),null);
  }
  for(const change of [{number:'02'},{x:200.25},{x:200},{x:300.5},{y:'0'}]){
    assert.equal(api.preview({...preview,pins:[{...preview.pins[0],...change},preview.pins[1]]},args),null);
  }
});

test('a verified link keeps the two original names and permits half-step local terminals',()=>{
  const source={...ids,operation:'link_project_device',name:'自有器件',symbol_name:'自有符号',
    footprint_name:'自有封装',window_id:project.window_id,terminal_count:2,
    assets_sha256:'a'.repeat(64),mapping_sha256:'b'.repeat(64),readback_sha256:'c'.repeat(64)};
  const linked={...verified,...source,plan_id:creation_plan_id,after_revision:revision,
    device_evidence:'project_search',inventory_sha256:'d'.repeat(64)};
  const submitted={plan_id:creation_plan_id,request:{...project,library_id:'project',name:source.name,
    symbol_name:source.symbol_name,symbol_id:ids.symbol_id,footprint_name:source.footprint_name,
    footprint_id:ids.footprint_id,designator:'R?'}};
  assert.deepEqual(api.target(linked,submitted,context),{id:'parts.place_preview',args:{...project,creation_plan_id}});
  for(const change of [{symbol_name:'异名'},{footprint_name:undefined},{state:'unknown'}, {assets_sha256:null}])
    assert.equal(api.target({...linked,...change},submitted,context),null);
  const plan={...preview,device:source,pins:[{number:'01',x:200,y:-100},preview.pins[1]]};
  const summary=api.preview(plan,args);
  assert.match(JSON.stringify(summary.facts),/自有封装/);
  assert.equal(summary.rows[0][1][0],'200');
  assert.equal(api.preview({...plan,device:{...source,mapping_sha256:null}},args),null);
});

test('another instance keeps both plan IDs but not the original position or confirmation',()=>{
  const target=api.target(receipt,submitted,context);
  const previous_placement_plan_id=receipt.plan_id;
  assert.deepEqual(target,{id:'parts.place_preview',args:{...project,creation_plan_id,
    previous_placement_plan_id,expected_revision:receipt.after_revision}});
  for(const change of [{state:'unknown',verified:false},{state:'rejected'},{verified:false},{post_library_sha256:null}])
    assert.equal(api.target({...receipt,...change},submitted,context),null);
  assert.equal(api.target(receipt,submitted,{...context,page_id:'other'}),null);
  const next={...target.args,x:450.5,y:20};
  const request={...next,rotation:0,mirror:false};
  const previous_receipt_sha256='6'.repeat(64);
  const proof={...device,previous_receipt_sha256,previous_post_library_sha256:receipt.post_library_sha256,
    previous_library_content_sha256:receipt.library_content_sha256};
  const plan={...preview,previous_placement_plan_id,device:proof,request,revision:receipt.after_revision,
    expires_unix:12347,plan_id:'12347-'+'7'.repeat(64),pins:[{number:'01',x:400.5,y:20},{number:'02',x:500.5,y:20}]};
  assert.match(JSON.stringify(api.preview(plan,next).facts),/前次放置计划/);
  assert.equal(api.preview({...plan,device},next),null);
  assert.equal(api.preview({...plan,previous_placement_plan_id:creation_plan_id},next),null);
  assert.equal(api.preview(plan,{...next,previous_placement_plan_id:undefined}),null);
  const placed={...receipt,plan_id:plan.plan_id,previous_placement_plan_id,previous_receipt_sha256,
    creation_readback_sha256:device.readback_sha256,before_revision:plan.revision,after_revision:'8'.repeat(64)};
  const write={request,plan_id:plan.plan_id};
  assert.equal(api.receipt(placed,write).tone,'good');
  for(const field of ['previous_placement_plan_id','previous_receipt_sha256','creation_readback_sha256'])
    assert.equal(api.receipt({...placed,[field]:undefined},write),null);
  const another=api.target(placed,write,context);
  assert.equal(another.args.creation_plan_id,creation_plan_id);
  assert.equal(another.args.previous_placement_plan_id,plan.plan_id);
});

test('a new primitive can be unannotated; unknown dispatch never implies success or absence',()=>{
  const result=api.receipt(receipt,submitted);
  assert.equal(result.tone,'good');
  assert.match(JSON.stringify(result.rows),/待编号/);
  assert.match(JSON.stringify(result.rows),/原文标识为空/);
  for(const change of [{phase:'place'},{uid_pending:false},{designator_pending:false},{unique_id:null},
      {creation_plan_id:plan_id},{after_revision:revision},{saved:true},{primitive_id:null}])
    assert.equal(api.receipt({...receipt,...change},submitted),null);
  const lost={...ids,plan_id,creation_plan_id,operation:'place_project_device',project_id:'p',window_id:project.window_id,
    page_id:'s',before_revision:revision,phase:'transport',state:'unknown',verified:false,saved:false,independent_persistence_verified:false};
  const warn=api.receipt(lost,submitted);
  assert.equal(warn.tone,'warn');
  assert.match(warn.note,/勿重试/);
  assert.equal(api.receipt({...lost,verified:true},submitted),null);
});
