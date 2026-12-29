'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { boundReadPage } = require('./read_page.js');

const editor = { project:'Demo', project_id:'pr' };
const page = { id:'a', schematic_id:'sch' }, pcb = { id:'board' };
const project = { entry:'sample.eprj3', sha256:'a'.repeat(64) };

test('插件续页沿用当前连接、图纸范围、检索条件和查询摘要',()=>{
  const request={document_id:'D',field:'net',query:'GND',limit:1};
  const value={project:{id:'P'},documents:[{id:'D',kind:'schematic'}],scope:'document',
    session_id:'s',revision:'c'.repeat(64),offset:0,next_offset:1,total:2,items:[{document_id:'D'}]};
  const next=(changes={})=>boundReadPage('plugin.search',{...request,...changes},value);
  assert.deepEqual(next(),{...request,session_id:'s',revision:value.revision,offset:1});
  for (const changes of [{document_id:'B'},{scope:'project'},{session_id:'other'},{revision:'d'.repeat(64)},{window_id:'W'}])
    assert.equal(next(changes),null);
  value.items[0].document_id='B';
  assert.equal(next(),null);
});

test('清单与要求续页保留条件，绑定上次读取的目标摘要',()=>{
  const a={path:'/input',manifest_path:'/receipt.json',manifest_sha256:'b'.repeat(64),limit:1};
  const v={actual_sha256:project.sha256,manifest_sha256:a.manifest_sha256,view:'differences',
    items:[{file:'one'}],total:2,next_offset:1,offset:0};
  assert.deepEqual(boundReadPage('file.verify',a,v),{...a,offset:1,expected_source_sha256:project.sha256});
  assert.equal(boundReadPage('file.verify',{...a,expected_source_sha256:'c'.repeat(64)},v),null);
  const check={kind:'pin',document_id:'p',pin_number:'01',net:'GND',designator:'R1'};
  const b={path:'/input',limit:1,checks:[check,{...check,designator:'R2'}]};
  const w={project,items:[{check:{...check,unconnected:false},index:0}],total:2,next_offset:1,offset:0};
  assert.deepEqual(boundReadPage('file.requirements',b,w),{...b,offset:1,expected_source_sha256:project.sha256});
  w.items[0].check.designator='R3';
  assert.equal(boundReadPage('file.requirements',b,w),null);
});

test('装配对账保留指定文件，只在原板相同来源和摘要上续查',()=>{
  const a={...editor,pcb_id:'board',status:'missing',bom_csv:'/chosen/materials.csv',limit:1};
  const snapshot_id='a'.repeat(64),window_id='b'.repeat(64);
  const v=rows({status:'missing'},{view:'items',pcb,editor:{...editor,window_id},snapshot_id,
    source:{bom:{origin:'user_selected_csv',sha256:window_id},placement:{origin:'native_active_pcb',sha256:window_id}},
    summary:{manufacturing_verified:false}});
  check('pcb.assembly_compare',a,v,{window_id,expected_snapshot:snapshot_id});
  for(const patch of [{bom_csv:null},{pcb_id:'other'},{expected_snapshot:window_id}])
    assert.equal(boundReadPage('pcb.assembly_compare',{...a,...patch},v),null);
});

test('跨页索引续查固定父图、窗口、页标识和查询摘要',()=>{
  const args={...editor,page_id:'a',schematic_id:'sch',target_page_id:'b',view:'pins',pin_number:'01',limit:1};
  const window_id='d'.repeat(64),snapshot_id='c'.repeat(64);
  const v=rows({page_id:'b',pin_number:'01'},{editor:{...editor,window_id},page,schematic:{id:'sch'},
    view:'pins',snapshot_id,scope:{electrical_connectivity_verified:false}});
  check('schematic.index',args,v,{window_id,expected_snapshot:snapshot_id});
  for(const patch of [{schematic_id:'other'},{target_page_id:'a'},{pin_number:'1'},{expected_snapshot:'a'.repeat(64)}])
    assert.equal(boundReadPage('schematic.index',{...args,...patch},v),null);
});
test('两侧可独立读取当前板、CSV 或 XLSX；续页只带回原选择和同一快照',()=>{
  const id='pcb.assembly_compare',window_id='b'.repeat(64),snapshot_id='c'.repeat(64);
  const csv={origin:'user_selected_csv',format:'csv',active_board_capture:false,sha256:'a'.repeat(64)};
  const book={origin:'user_selected_xlsx',format:'xlsx',encoding:null,delimiter:null,active_board_capture:false,sha256:'d'.repeat(64)};
  const local={...csv,origin:'native_active_pcb',active_board_capture:true};
  for(const bom of [book,csv,local])for(const placement of [book,csv,local]){
    const a={...editor,pcb_id:pcb.id,limit:1,designator:'R1'};
    if(bom!==local)a['bom_'+bom.format]='/测量/示例.'+bom.format.toUpperCase();
    if(placement!==local)a['placement_'+placement.format]='/chosen/placement.'+placement.format;
    const v=rows({designator:'R1'},{view:'items',pcb,editor:{...editor,window_id},snapshot_id,
      source:{bom,placement},summary:{manufacturing_verified:false}});
    check(id,a,v,{window_id,expected_snapshot:snapshot_id});
    for(const patch of [{bom_csv:'/b.csv',bom_xlsx:'/b.xlsx'},{placement_csv:'/p.csv',placement_xlsx:'/p.xlsx'},
        {placement_xlsx:' '},{bom_xlsx:'relative.xlsx'},{bom_xlsx:'/tmp/wrong.csv'},{window_id:snapshot_id}])
      assert.equal(boundReadPage(id,{...a,...patch},v),null);
    for(const patch of [{format:'png'},{sha256:'bad'},{active_board_capture:bom!==local},
        {origin:bom===book?'user_selected_csv':'user_selected_xlsx'},...(bom===book?[{encoding:'utf-8'},{delimiter:'tab'},{format:undefined}]:[])]){
      const altered={...v,source:{bom:{...bom,...patch},placement}};
      assert.equal(boundReadPage(id,a,altered),null);
    }
  }
});

const rows = (row, extra={}) => ({ items:[row], total:3, offset:0, next_offset:1, ...extra });
function check(id, args, result, extra={}) {
  const snapshot = structuredClone(args);
  assert.deepEqual(boundReadPage(id, args, result), { ...args, ...extra, offset:result.next_offset }, id);
  assert.deepEqual(args, snapshot);
}

test('keep the explicit revision request across ordinary desktop pages without treating a snapshot as a revision',()=>{
  for(const [id,doc,view] of [['schematic.page',{page},'components'],['pcb.inspect',{pcb},'tracks']]){
    const a={project:'Demo',view,limit:1,include_revision:true};
    const v=rows({id:'p'},{editor,...doc,view,revision:'f'.repeat(64)});
    const r=boundReadPage(id,a,v);
    assert.equal(r.include_revision,true);
    assert.equal(r.offset,1);
    assert.ok(!Object.hasOwn(r,'expected_revision'));
    assert.equal(boundReadPage(id,a,{...v,revision:undefined,snapshot_id:v.revision}),null);
    assert.equal(boundReadPage(id,{...a,include_revision:'yes'},v),null);
  }
});

test('ordinary desktop continuation binds the observed project and document, including an initially unbound read', () => {
  const base = { project:'Demo', limit:1 };
  const directory = rows({kind:'page',name:'Amp 1',id:'a'}, {editor,snapshot_id:'a'.repeat(64)});
  const request = {...base,kind:'page',name:'AMP'};
  check('project.documents', request, directory, {project_id:'pr',expected_snapshot:directory.snapshot_id});
  check('project.documents', {...request,expected_snapshot:directory.snapshot_id}, directory, {project_id:'pr'});
  assert.equal(boundReadPage('project.documents',request,{...directory,snapshot_id:null}),null);
  assert.equal(boundReadPage('project.documents',{...request,expected_snapshot:'b'.repeat(64)},directory),null);
  check('schematic.page', {...base,view:'wires',net:'N'}, rows({id:'w',net:'N'}, {editor,page,view:'wires'}), {project_id:'pr',page_id:'a'});
  check('schematic.netlist', {...base,view:'pins',net:''}, rows({pin:{net:''}}, {editor,page,view:'pins'}), {project_id:'pr',page_id:'a'});
  check('schematic.audit', {...base,issue:'pin_contact',id:'u',grid:2}, rows({issue:'pin_contact',first:{kind:'pin',id:'p',component_id:'u'}},
    {editor,page,units:{xy:'10 mil',grid:2},summary:{observations:100}}), {project_id:'pr',page_id:'a'});
  check('pcb.inspect', {...base,view:'pads',component_id:'u'}, rows({id:'pad'}, {editor,pcb,view:'pads',component_id:'u',scope:'component_pads'}),
    {project_id:'pr',pcb_id:'board'});
  check('pcb.audit', {...base,view:'contacts',id:'v',net:'',relation:'unnamed'}, rows({first:'t',second:'v',first_net:'A',second_net:'',relation:'unnamed'},
    {editor,pcb,view:'contacts'}), {project_id:'pr',pcb_id:'board'});
  const v = rows({id:'w'}, {editor,page,view:'wires'});
  for (const patch of [{project:'Other'},{project_id:'wrong'},{page_id:'b'},{view:'components'},{id:'other'},{pcb_id:'board'}])
    assert.equal(boundReadPage('schematic.page',{...base,view:'wires',...patch},v),null);
  assert.equal(boundReadPage('schematic.page',{...base,view:'wires'},{...v,page:undefined}),null);
  assert.equal(boundReadPage('pcb.inspect',{...base,view:'pads',component_id:'u'},
    rows({id:'pad'}, {editor,pcb,view:'pads',scope:'native_all_pads'})),null);
});

test('catalog devices and cross-page/source reports stay in their actual selection scope', () => {
  const base = {project:'Demo',limit:1};
  const props = { ...base,device_id:'d',expected_part:'c12',sub_part:'A',view:'attributes' };
  const device = {id:'d',part:'C12',source:'system',selected_sub_part:'A'};
  const catalog = rows({key:'Value',value:'1'}, {editor,device,view:'attributes'});
  check('parts.inspect',props,catalog,{project_id:'pr'});
  assert.equal(boundReadPage('parts.inspect',{...props,device_id:'other'},catalog),null);
  assert.equal(boundReadPage('parts.inspect',{...props,sub_part:'B'},catalog),null);
  const exact = {...base,page_id:'a',project_id:'pr'};
  const candidate = {id:'d',part:'C12',unit:'A'};
  const change = {...exact,id:'u',device_id:'d',expected_part:'c12',sub_part:'A',view:'units'};
  const compared = rows('A',{editor,page,placed:{id:'u'},candidate,view:'units'});
  check('schematic.substitution',change,compared);
  assert.equal(boundReadPage('schematic.substitution',{...change,id:'v'},compared),null);
  const scope = {...exact,target_page:'Sibling',view:'source',designator:'R1'};
  const source = rows({status:'no_source_match'}, {editor,page,schematic:{id:'sch'},view:'source'});
  check('schematic.interfaces',scope,source);
  assert.equal(boundReadPage('schematic.interfaces',scope,{...source,schematic:{id:'other'}}),null);
  assert.equal(boundReadPage('schematic.interfaces',{...scope,project_id:null},source),null);
});

test('all paginated file tools preserve submitted paths, views and filters without adding a desktop or snapshot parameter', () => {
  const base = {path:'/samples/before',limit:1};
  for (const [id, view, filters] of [
    ['file.inspect','documents',{doc_type:'PCB'}],['file.review','components',{designator:'R1'}],
    ['file.connections','pins',{document_id:'p'}],['file.board','tracks',{layer_id:1,net:''}],
    ['file.library','pads',{document_id:'f',number:'01'}]
  ]) check(id,{...base,view,...filters},rows({id:'r'},{project,view}));
  check('file.inspect',base,rows({id:'r'},{project,view:'documents'}));
  check('file.records',{...base,history:true,record_id:10},rows({data:{}},{project,history:true}));
  assert.equal(boundReadPage('file.records',{...base,history:true},rows({data:{}},{project,history:false})),null);
  const diff={...base,other_path:'/samples/after',record_type:'META'};
  const other={...project,sha256:'f'.repeat(64)};
  for(const view of ['records','revisions']){
    const res=rows({record_id:10,record_type:'META'},{before:project,after:other,view});
    const request={...diff,view};
    const expected={...request,offset:1,expected_source_sha256:project.sha256,expected_other_sha256:other.sha256};
    assert.deepEqual(boundReadPage('file.diff',request,res),expected);
    assert.equal(boundReadPage('file.diff',{...request,expected_other_sha256:project.sha256},res),null);
    assert.equal(boundReadPage('file.diff',{...request,expected_source_sha256:other.sha256},res),null);
  }
  assert.equal(boundReadPage('file.diff',diff,rows({},{before:project,after:{},view:'records'})),null);
  const libs={...base,other_path:base.path,device_id:'d1',other_device_id:'d2',number:'01'};
  const comparison=rows({number:'01'},{view:'numbers',before:{sha256:project.sha256,device_id:'d1'},after:{sha256:project.sha256,device_id:'d2'}});
  check('file.compare_library',libs,comparison);
  assert.equal(boundReadPage('file.compare_library',{...libs,other_device_id:'d1'},comparison),null);
});

test('receipt history stays local; native DRC, page-number searches, writes and unknown IDs have no generic continuation', () => {
  const a={project_id:'pr',offset:2,limit:1};
  const r=rows({state:'pending_or_unknown'},{offset:2,next_offset:3,total:4,project_id:'pr',incomplete:true});
  check('operation.history',a,r);
  assert.equal(boundReadPage('operation.history',{...a,project_id:'other'},r),null);
  for (const id of ['pcb.drc','schematic.drc','parts.search','file.export','new.read','toString'])
    assert.equal(boundReadPage(id,a,r),null);
});

test('uses the filtered total and only offers a complete non-final slice with an exact next offset', () => {
  const a={project:'Demo',view:'texts',offset:2,limit:1};
  const r=rows({id:'t'},{editor,page,view:'texts',offset:2,total:4,next_offset:3});
  for (const bad of [{items:[]},{items:[null]},{items:[{},{}]},{offset:0},{next_offset:4},{next_offset:null},
    {total:3},{total:4.5},{ok:false},{code:'failed'},{view:'summary'},{editor:{project:'Demo'}}])
    assert.equal(boundReadPage('schematic.page',a,{...r,...bad}),null);
  for (const patch of [{limit:0},{limit:null},{limit:101},{offset:'2'},{offset:0x100000000}])
    assert.equal(boundReadPage('schematic.page',{...a,...patch},r),null);
  const implicit = {project:'Demo', view:'texts'};
  check('schematic.page', implicit, {editor,page,view:'texts',items:Array.from({length:20},(_,id)=>({id:String(id)})),offset:0,total:21,next_offset:20},
    {project_id:'pr',page_id:'a'});
});
