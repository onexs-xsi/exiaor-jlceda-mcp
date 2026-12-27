const {test}=require('node:test');
const assert=require('node:assert/strict');
const {assetResult}=require('./asset_results.js');

const target={project:'示例',project_id:'p',window_id:'1'.repeat(64)};
const base={editor:{...target,mode:'ONLINE'},observed_at:'2026-12-26T00:00:00Z'};
const scoped={library_id:'project',asset_type:'device'};
const page={offset:0,total:1,next_offset:null};
const asset={id:'d',name:'示例芯片'};
const args={...target,...scoped,id:asset.id};
const detail={...base,...scoped,...page,role:'project',asset,view:'summary',units:null};
const units={symbol_pins:'10 mil',pins:'10 mil',pads:'mil',rotation:'deg'};

test('选型对照提交条件，缺失身份或规格时不得展示为符合',()=>{
  const c={device_id:'a',expected_part:'C1'},requirements=[{field:'spec',key:'Voltage',op:'gte',value:'5V'}];
  const a={...target,candidates:[c],requirements};
  const r={...c,candidate_index:0,identity_verified:true,status:'unknown',preference_matches:0,
    declarations:{manufacturer:'制造商',package:'0603',datasheet:{status:'not_reported',content_read:false},
      stock_verified:false,price_verified:false},
    requirements:[{observed:null,status:'unknown'}],preferences:[]};
  const v={...base,source:'system',library_id:'lib',requirements,preferences:[],items:[r],summary:{matched:0,conflict:0,unknown:1}};
  assert.equal(assetResult('parts.select',v,a).rows[0][3][0],'证据不足');
  assert.ok(assetResult('parts.select',v,a).rows[0][0].includes('封装 0603'));
  assert.equal(assetResult('parts.select',v,{...a,requirements:[{...requirements[0],value:'2V'}]}),null);
  assert.equal(assetResult('parts.select',{...v,items:[{...r,status:'matched'}],summary:{matched:1,conflict:0,unknown:0}},a),null);
});

test('工程库核对按整个单元集合匹配，独立指出疑似机械孔',()=>{
  const a={...target,library_id:'lib',symbol_id:'s',footprint_id:'f',sub_parts:['B','A']};
  const r={number:null,status:'mechanical_candidate',pins:[],pads:[{unit:null,id:'hole'}],pin_count:0,pad_count:1,omitted_pads:0,omitted_pins:0};
  const v={...base,...page,...a,source:'project',scope:'project_assets',association_verified:false,observation_count:1,
    metadata:{symbol_library_match:true,footprint_library_match:true},sub_parts:['A','B'],status:'unknown',mapping_sha256:'f'.repeat(64),items:[r],
    summary:{pins:0,pads:1,matched:0,unknown:1,conflicts:0,empty_units:2,missing_or_repeated_ids:0}};
  assert.equal(assetResult('parts.binding',v,a).rows[0][3][0],'疑似机械孔');
  const req={...a,library_id:'project',scope:'project_geometry'};
  const alt={...v,library_id:'project',scope:req.scope,observation_count:2,metadata:{symbol_library_match:true,footprint_library_match:false}};
  assert.match(assetResult('parts.binding',alt,req).warnings.join(' '),/封装的元数据报告其它库/);
  assert.equal(assetResult('parts.binding',{...alt,observation_count:1},req),null);
  assert.equal(assetResult('parts.binding',{...alt,association_verified:true},req),null);
  assert.equal(assetResult('parts.binding',alt,a),null);
  assert.equal(assetResult('parts.binding',v,{...a,sub_parts:['B']}),null);
  assert.equal(assetResult('parts.binding',v,{...a,expected_mapping_sha256:'1'.repeat(64)}),null);
});
const local={...target,page_id:'sheet',id:'part'};
const ref=(id,status='present')=>({
  lookup_id:id,status,reported_library:'project',reported:{id,library_id:'project'},
  id_agreement:true,page_attribute:{id,status:'present'}
});
function instance(){
  const summary={pins:{total:1},symbol_pins:{total:1},pads:{total:1},numbers:1,
    different_positions:0,positions_unknown:0};
  return {...base,...page,units,page:{id:'sheet',name:'图页'},instance:{id:'part',designator:'U1',unit:'A'},
    references:{device:ref('d'),footprint:ref('fp'),symbol:ref('s')},summary,project_library_id:'project',
    project_device:{id:'d'},view:'summary',available:true,items:[summary]};
}

test('library identifiers and unavailable roles are visible without asserting access',()=>{
  const v={...base,items:[
    {role:'project',status:'available',library_id:'project'},
    {role:'system',status:'unavailable',library_id:null}
  ]};
  const m=assetResult('parts.libraries',v,target);
  assert.match(m.notes.join(''),/有权访问/);
  assert.match(m.rows[1][1][0],/未取得/);
  assert.ok(m.warnings.length);
  v.items[1]={role:'system',status:'available',library_id:'project'};
  assert.equal(assetResult('parts.libraries',v,target),null);
});

test('native page and context are checked independently of object details',()=>{
  const v={...base,...scoped,role:'project',page:3,page_size:1,may_have_more:true,
    items:[{...asset,part:'C12',manufacturer:'厂商',model:'M1',otherProperty:{ignored:'hidden'}}]};
  const a={...target,...scoped,query:'芯片',page:3,page_size:1};
  const read=(data,query)=>assetResult('parts.assets',data,query);
  const model=read(v,a);
  assert.match(model.range,/第 3 页/);
  assert.match(JSON.stringify(model.rows),/C12/);
  assert.doesNotMatch(JSON.stringify(model),/hidden/);
  for(const diff of [{page:2},{page_size:10},{library_id:'other'},{asset_type:'model'},{query:''},
    {project_id:'other'},{window_id:'2'.repeat(64)}]) assert.equal(read(v,{...a,...diff}),null);
  for(const diff of [{may_have_more:false},{ok:false},{issue:'invalid'},{role:'personal'}])
    assert.equal(read({...v,...diff},a),null);
  assert.equal(read({...v,items:[],may_have_more:false},a).rows.length,0);
});

test('same-library declarations are separated from other libraries and model file data',()=>{
  const row={...asset,symbol:{status:'declared',id:'sym'},footprint:{status:'outside_scope'}};
  const m=assetResult('parts.asset',{...detail,items:[row]},args);
  assert.equal(m.rows.length,2);
  assert.match(m.rows[1][1][0],/库外/);
  assert.match(m.notes.join(''),/尚未核实/);
  assert.equal(assetResult('parts.asset',{...detail,items:[{...row,id:'other'}]},args),null);
  assert.equal(assetResult('parts.asset',{...detail,items:[{...row,footprint:{status:'outside_scope',id:'other'}}]},args),null);
  const item={id:'d',name:null};
  const model=assetResult('parts.asset',{...detail,asset_type:'model',asset:item,
    items:[{...item,content:'hidden',path:'hidden'}]},{...args,asset_type:'model'});
  assert.match(model.notes.join(''),/未加载/);
  assert.doesNotMatch(JSON.stringify(model),/hidden/);
});

test('工程库清单与独立详情区分显示，编号核对不验证实际绑定',()=>{
  const row={...asset,symbol:{status:'declared',id:'s'},footprint:{status:'declared',id:'f'}};
  const v={...detail,items:[row],identity_evidence:'project_search'};
  const m=assetResult('parts.asset',v,args);
  assert.match(m.warnings.join(''),/未取得独立器件详情/);
  assert.match(m.notes.join(''),/两次工程几何读取/);
  assert.match(assetResult('parts.asset',{...v,identity_evidence:'project_search_and_get'},args).notes.join(''),/名称、标识和归属/);
  for(const change of [{role:'system'},{identity_evidence:'unknown'}])
    assert.equal(assetResult('parts.asset',{...v,...change},args),null);
});

test('symbol geometry must match the selected unit, native coordinates and exact pagination',()=>{
  const v={...detail,asset_type:'symbol',view:'pins',units:{symbol:'10 mil',rotation:'deg'},
    asset:{...asset,selected_sub_part:'B'},total:3,offset:1,next_offset:2,
    items:[{id:'p1',number:'01',name:'OUT',number_status:'present',length:2,x:0,y:-1,rotation:90}]};
  const a={...args,asset_type:'symbol',sub_part:'B',view:'pins',offset:1,limit:1};
  const m=assetResult('parts.asset',v,a);
  assert.match(m.notes.join(''),/10 mil/);
  assert.equal(m.rows[0][0][0],'01');
  assert.deepEqual(m.rows[0][1],['(0, -1)','90°']);
  assert.equal(assetResult('parts.asset',v,{...a,sub_part:'A'}),null);
  for(const diff of [{units:{symbol:'mil',rotation:'deg'}},{next_offset:null},{offset:0},{items:[]}]){
    assert.equal(assetResult('parts.asset',{...v,...diff},a),null);
  }
});

test('footprint units, invalid numbers and explicit blanks remain distinct',()=>{
  const v={...detail,asset_type:'footprint',view:'pads',units:{footprint:'mil',rotation:'deg'},total:2,
    items:[{id:'p',number_status:'unnumbered',number:null,plated:false,width:5,height:5},
      {id:'q',number_status:'invalid',number:null,plated:null}]};
  const m=assetResult('parts.asset',v,{...args,asset_type:'footprint',view:'pads'});
  assert.match(m.notes.join(''),/单位为 mil/);
  assert.equal(m.rows[0][0][0],'未编号');
  assert.equal(m.rows[0][2][1],'否');
  assert.equal(m.rows[1][0][0],'编号无效');
  assert.ok(m.warnings.length);
});

test('instance views distinguish unknown evidence from zero, and number agreement from connectivity',()=>{
  const v=instance();
  const view=(view,items,extra={})=>assetResult('parts.instance',
    {...v,view,items,total:items.length,...extra},{...local,view});
  const m=assetResult('parts.instance',v,local);
  assert.equal(m.rows.length,3);
  assert.match(m.notes.join(''),/原始来源/);
  assert.equal(view('pins',[],{units:{...units,pins:'mil'}}),null);
  const unknown=view('pads',[],{available:false,summary:{...v.summary,pads:null}});
  assert.match(unknown.warnings.join(''),/不能.*零/);
  assert.equal(unknown.facts[2][1],'—');
  const numbers=view('numbers',[{number:'1',pins:1,symbol_pins:null,pads:2,position_agrees:null,status:'unavailable'}]);
  assert.equal(numbers.rows[0][1][0],'1 / — / 2');
  assert.equal(numbers.rows[0][2][0],'未核实');
  const attributes=view('attributes',[{id:'x',key:'3D Model',value:'hidden',status:'value_omitted'},
    {id:'y',key:'Value',value:0,status:'present'}]);
  assert.doesNotMatch(JSON.stringify(attributes),/hidden/);
  assert.equal(attributes.rows[1][1][0],'0');
  assert.equal(assetResult('parts.instance',v,{...local,page_id:'other'}),null);
});

test('system properties are a separate native device search mode',()=>{
  const q={...target,asset_type:'device',library_id:'system',properties:{part_number:'ABC'}};
  const v={...base,asset_type:'device',library_id:'system',role:'system',search_mode:'properties',
    page:1,page_size:10,may_have_more:false,items:[asset]};
  assert.match(assetResult('parts.assets',v,q).notes.join(''),/属性检索/);
  assert.equal(assetResult('parts.assets',v,{...q,query:'ABC'}),null);
  assert.equal(assetResult('parts.assets',{...v,role:'project'},q),null);
  assert.equal(assetResult('parts.assets',{...v,search_mode:'keyword'},q),null);
});

test('system comparison binds both candidates and keeps missing fields distinct from changed geometry',()=>{
  const side=(device_id,part)=>({device_id,part,selected_sub_part:null,sub_parts:[],sub_part_count:0,
    symbol:{status:'not_reported'},footprint:{id:'fp',status:'present'},
    datasheet:{status:'omitted',content_read:false,url:null}});
  const a={...target,left:{device_id:'a',expected_part:'C1'},right:{device_id:'b',expected_part:'c2'},
    attributes:['Value'],view:'terminals'};
  const pair={status:'unavailable',left_count:null,right_count:null,different_fields:[],unavailable_fields:[]};
  const v={...base,...page,source:'system',library_id:'system',left:side('a','C1'),right:side('b','C2'),
    attributes:['Value'],summary:{numbers:1,pins:{left:null,right:null},pads:{left:{total:1},right:{total:1}}},
    units:{pins:'10 mil',pads:'mil',rotation:'deg'},view:'terminals',
    items:[{number:'01',pins:pair,pads:{...pair,status:'different',left_count:1,right_count:1,
      different_fields:['x'],unavailable_fields:['plated']}}]};
  const result=assetResult('parts.compare',v,a);
  assert.match(result.notes.join(''),/未获取正文/);
  assert.match(result.rows[0][2].join(''),/横坐标/);
  assert.match(result.rows[0][2].join(''),/孔金属化/);
  assert.ok(result.warnings.length);
  const spec=assetResult('parts.compare',{...v,view:'specs',
    items:[{status:'same_quantity',key:'Value',left:'100nF',right:'0.1uF'}]},{...a,view:'specs'});
  assert.equal(spec.rows[0][3][0],'换算后相同');
  for(const changes of [{left:a.right},{right:{...a.right,expected_part:'C3'}},{attributes:['other']}]){
    assert.equal(assetResult('parts.compare',v,{...a,...changes}),null);
  }
});
