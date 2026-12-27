'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createDom,named,findAll}=require('./test_dom.cjs');
const api=require('./library_create.js');

const project={project:'示例',project_id:'p',window_id:'1'.repeat(64),page_id:'s'};
const base=api.template(project,'pair');
const plan_id='12345-'+'2'.repeat(64);
const read={editor:project,library_id:'project',page_id:'s',plan_id,expires_unix:12345,applied:false,
  revision:'3'.repeat(64),inventory_sha256:'4'.repeat(64),layout:api.geometry(base),
  request:base,symbol_unit:'10 mil',footprint_unit:'mil'};
const write={state:'verified',verified:true,operation:'create_project_device',plan_id,phase:'complete',
  project_id:'p',window_id:project.window_id,page_id:'s',library_id:'project',name:base.name,
  before_revision:read.revision,after_revision:read.revision,independent_persistence_verified:false,saved:false,
  symbol_id:'a',footprint_id:'b',device_id:'c',terminal_count:2,layout_sha256:'5'.repeat(64),
  device_evidence:'project_search',definition_sha256:'6'.repeat(64),readback_sha256:'7'.repeat(64)};
const args={request:base,plan_id};

test('presets retain the selected page only and check both diagram units',()=>{
  for(const [kind,count] of [['pair',2],['four',4],['eight',8]]){
    const r=api.template({...project,supplier_part:'C123'},kind);
    assert.equal(r.supplier_part,undefined);
    assert.equal(r.window_id,project.window_id);
    assert.equal(r.page_id,'s');
    const rows=api.geometry(r);
    assert.equal(rows.length,count);
    assert.deepEqual(rows.map(t=>t.pin_rotation),rows.map(t=>t.pin_x<0?180:0));
  }
  assert.throws(()=>api.template({...project,library_id:'other'},'pair'));
  const changed=structuredClone(base);
  changed.terminals[1].pad_x=0;
  assert.throws(()=>api.geometry(changed),/接触/);
});

test('a preview must match the selected project, terminals, orientation and units',()=>{
  assert.equal(api.preview(read,base).rows.length,2);
  for(const delta of [{window_id:'6'.repeat(64)},{page_id:'another'},{body_width:80}]){
    assert.equal(api.preview(read,{...base,...delta}),null);
  }
  const changed=structuredClone(read);
  changed.layout[0].pin_rotation=0;
  assert.equal(api.preview(changed,base),null);
  assert.equal(api.preview({...read,footprint_unit:'mm'},base),null);
  const submitted=api.template(project,'four');
  const normalised=structuredClone(submitted);
  delete submitted.terminals[1].direction;
  assert.ok(api.preview({...read,request:normalised,layout:api.geometry(normalised)},submitted));
});

test('readback distinguishes search evidence, incomplete stages and conflicting receipts',()=>{
  assert.equal(api.receipt(write,args).tone,'good');
  assert.match(JSON.stringify(api.receipt(write,args)),/未取得详情/);
  for(const delta of [{device_id:'a'},{terminal_count:3},{project_id:'elsewhere'},{saved:true},{verified:false}]){
    assert.equal(api.receipt({...write,...delta},args),null);
  }
  const unknown={...write,state:'unknown',verified:false,phase:'inspect_footprint',device_id:null};
  const card=api.receipt(unknown,args);
  assert.equal(card.tone,'warn');
  assert.match(card.note,/勿自动重试/);
  assert.match(JSON.stringify(card.rows),/核对新封装/);
  assert.equal(api.receipt({...unknown,phase:'invented'},args),null);
});

test('creation failures show only known explanations and preserve missing save acknowledgements',()=>{
  const interrupted={...write,state:'unknown',verified:false,phase:'verify_footprint',device_id:null};
  const steps=['preflight','inventory','continuation','create_response','blank_template','open_canvas',
    'canvas_template','write_response','canvas_source','save_response','saved_canvas_source','restore_page',
    'project_metadata','project_source','project_geometry','device_association','readback_digest','page_anchor'];
  const labels=steps.map(step=>api.failure(step).label);
  assert.equal(new Set(labels).size,steps.length);
  assert.ok(labels.every(s=>/[\u4e00-\u9fff]/.test(s)&&!s.includes('未识别')));
  assert.equal(api.failure(undefined),null);
  const card=api.receipt({...interrupted,failure_step:'save_response'},args);
  assert.equal(card.tone,'warn');
  assert.match(JSON.stringify(card.rows),/未取得.*保存成功/);
  assert.match(card.note,/可能已生效.*原计划号复查.*不要重放/);
  const denied=api.receipt({...interrupted,state:'rejected',phase:'prepare',symbol_id:null,
    footprint_id:null,failure_step:'preflight'},args);
  assert.match(JSON.stringify(denied.rows),/编辑器版本/);
  for(const value of ['__proto__','constructor','<unexpected>',{toString:'<unexpected>'},['save_response']]){
    const v=api.receipt({...interrupted,failure_step:value},args);
    assert.match(JSON.stringify(v.rows),/未识别的中断环节/);
    assert.doesNotMatch(JSON.stringify(v),/unexpected|__proto__|constructor|保存成功/);
  }
});

test('a continued preview identifies all reused objects and binds the prior plan in the receipt',()=>{
  const id='12340-'+'a'.repeat(64),r={...base,continue_plan_id:id};
  const v={...read,request:r,continuation_sha256:'e'.repeat(64),
    continuation:{phase:'inspect_symbol',created:{symbol_id:'first'},pending_source:'symbol'}};
  const card=api.preview(v,r);
  assert.match(card.title,/继续创建/);
  assert.match(JSON.stringify(card.facts),/first/);
  assert.equal(api.preview({...v,continuation_sha256:null},r),null);
  assert.equal(api.preview({...v,continuation:{...v.continuation,pending_source:'footprint'}},r),null);
  assert.equal(api.receipt(write,{plan_id,request:r}),null);
  assert.ok(api.receipt({...write,continue_plan_id:id,continued_from_phase:'inspect_symbol'},{plan_id,request:r}));
  assert.equal(api.template(r,'four').continue_plan_id,undefined);
});

function dom(){
  const path=require.resolve('./library_create.js');
  return createDom(readFileSync(path,'utf8'),path);
}

const paused={state:'unknown',verified:false,operation:'create_project_device',phase:'inspect_symbol',
  page_id:'s',window_id:project.window_id,project_id:'p',library_id:'project',plan_id,
  before_revision:read.revision,saved:false,independent_persistence_verified:false,symbol_id:'sym'};

test('resuming preserves the submitted text and terminals and only ever targets a new preview',()=>{
  const request=structuredClone({...base,name:'板载 · 01',supplier_part:'C0012'});
  request.terminals[0].number='01';
  request.terminals[0].name='数据 / 正';
  delete request.terminals[1].direction;
  const sent={request,plan_id};
  const expected={id:'parts.create_preview',args:{...request,continue_plan_id:plan_id}};
  const pairs={footprint_id:'fp'},all={...pairs,device_id:'device'};
  for(const [phase,ids] of [['inspect_symbol',{}],['verify_symbol',{}],['inspect_footprint',pairs],
      ['verify_symbol',pairs],['verify_footprint',pairs],['verify_symbol',all],['verify_footprint',all],['verify_device',all]]){
    const v={...paused,phase,...ids};
    const next=api.resume(v,sent,project);
    assert.deepEqual(next,expected);
    next.args.terminals[0].number='02';
    assert.equal(request.terminals[0].number,'01');
    assert.equal(Object.hasOwn(request,'continue_plan_id'),false);
    assert.equal(api.receipt(v,sent).tone,'warn');
  }
  const prior='12222-'+'a'.repeat(64),continued={...sent,request:{...request,continue_plan_id:prior}};
  const repeated={...paused,continue_plan_id:prior,continued_from_phase:'inspect_symbol'};
  assert.equal(api.resume(repeated,continued,project),null);
  assert.deepEqual(api.resume({...repeated,phase:'verify_symbol'},continued,project),expected);
});

test('a missing ID, uncertain dispatch or unrelated form cannot authorize a continuation shortcut',()=>{
  for(const delta of [{symbol_id:null},{symbol_id:''},{device_id:'gap'},{phase:'write_symbol'},
      {phase:'bind_device',footprint_id:'fp'},{phase:'inspect_footprint'},{phase:'verify_device'},
      {phase:'inspect_footprint',footprint_id:'sym'},{after_revision:read.revision},
      {plan_id:'22222-'+'b'.repeat(64)},{state:'verified'},{verified:true},{saved:true}])
    assert.equal(api.resume({...paused,...delta},args,project),null);
  for(const delta of [{project:'another'},{project_id:'else'},{window_id:''},{pcb_id:'pcb'},
      {document_id:'another'},{page_id:'another'}])
    assert.equal(api.resume(paused,args,{...project,...delta}),null);
  for(const delta of [{library_id:'system'},{save:true},{continue_plan_id:null},{terminals:[]},
      {terminals:[{...base.terminals[0],extra:true}]}])
    assert.equal(api.resume(paused,{...args,request:{...base,...delta}},project),null);
  assert.equal(api.resume(write,args,project),null);
});

test('a continuation button is single-use and rechecks edits, returned IDs and active tab',async()=>{
  for(const drift of ['none','form','receipt','tab']){
    const {root,window,clipboard}=dom(),v={...paused},opens=[],errors=[];
    const ctx={...project,tab_id:'t'},now={args:structuredClone(args),context:{...ctx}};
    window.libraryCreate.attachResume(root,v,args,ctx,()=>now,next=>opens.push(next),msg=>errors.push(msg));
    if(drift==='form')now.args.request.terminals[0].name='changed';
    if(drift==='receipt')v.symbol_id='changed';
    if(drift==='tab')now.context.tab_id='new';
    const b=named(root,'带原设计预览续建');
    assert.deepEqual(opens,[]);
    await b.fire();
    assert.ok(b.disabled);
    assert.deepEqual(clipboard,[]);
    assert.equal(opens.length,drift==='none'?1:0);
    assert.equal(errors.length,drift==='none'?0:1);
    if(!errors.length)assert.deepEqual(JSON.parse(JSON.stringify(opens[0])),api.resume(paused,args,ctx));
  }
});

test('pad fields preserve 0.001 mil values while symbol pin Y remains an integer',()=>{
  const {root,window}=dom();
  const data=structuredClone(base.terminals);
  delete data[0].direction;
  const row=window.libraryCreate.terminals(data);
  root.append(row.label);
  assert.deepEqual(JSON.parse(JSON.stringify(row.value())),data);
  const input=findAll(root,n=>n.localName==='input' && n.value==='-40')[0];
  for(const value of ['1.5','-19.685','-100000','100000','0.001']){
    input.value=value;
    assert.equal(row.value()[0].pad_x,Number(value));
  }
  for(const value of ['1.0001','9.99999999999999999','1e-4','Infinity','100000.001','-100000.001']){
    input.value=value;
    assert.throws(()=>row.value(),/mil/);
  }
  input.value='-40';
  const size=findAll(root,n=>n.localName==='input'&&n.inputMode==='decimal'&&n.value==='40')[0];
  size.value='39.975';
  assert.equal(row.value()[0].pad_width,39.975);
  size.value='0.999';
  assert.throws(()=>row.value(),/mil/);
  size.value='1';
  const pin=findAll(root,n=>n.localName==='input'&&n.inputMode!=='decimal'&&n.value==='0')[0];
  pin.value='0.5';
  assert.throws(()=>row.value(),/整数/);
  assert.throws(()=>window.libraryCreate.terminals([{other:1}]),/JSON/);
});

test('fractional pads preserve preview identity and continuation; off-grid values cannot be applied',()=>{
  const r=structuredClone(base);
  Object.assign(r.terminals[0],{pad_x:-99999.999,pad_y:0.001,pad_width:1.001,pad_height:9999.999});
  Object.assign(r.terminals[1],{pad_x:100000,pad_y:-100000,pad_width:10000,pad_height:1});
  const v={...read,request:r,layout:api.geometry(r)};
  assert.match(JSON.stringify(api.preview(v,r).rows),/-99999\.999/);
  const sent={request:r,plan_id};
  assert.deepEqual(api.resume(paused,sent,project).args.terminals,r.terminals);
  const changed=structuredClone(v);
  changed.layout[0].pad_width=1.002;
  assert.equal(api.preview(changed,r),null);
  for(const delta of [{pad_x:0.0001},{pad_y:1.00001},{pad_y:100000.001},{pad_x:NaN},
      {pad_width:1.0005},{pad_width:10000.001},{pad_height:Infinity},{pad_width:'1.001'},{pad_height:0.999},
      {pin_y:0.001}]){
    const bad=structuredClone(r);
    Object.assign(bad.terminals[0],delta);
    assert.throws(()=>api.geometry(bad));
    assert.equal(api.resume(paused,{request:bad,plan_id},project),null);
  }
});

test('scaled integers reject a touching pad at either axis and preserve a single grid gap',()=>{
  for(const axis of ['pad_x','pad_y']){
    const r=structuredClone(base);
    for(const t of r.terminals)Object.assign(t,{pad_width:1.002,pad_height:1.002,pad_x:0,pad_y:0});
    r.terminals[0][axis]=1.001;
    r.terminals[1][axis]=2.003;
    assert.throws(()=>api.geometry(r),/接触/);
    r.terminals[1][axis]=2.004;
    assert.equal(api.geometry(r).length,2);
    r.terminals[1][axis]=2.002;
    assert.throws(()=>api.geometry(r),/重叠/);
  }
});

function drawingDom(){
  const path=require.resolve('./library_create.js');
  return createDom('document.createElementNS=(_,tag)=>document.createElement(tag);\n'+readFileSync(path,'utf8'),path);
}
function assistant(data,confirm){
  const {root,window}=drawingDom();
  const commits=[];
  root.append(window.libraryCreate.designer({read:()=>data,active:()=>true,confirm,
    commit:next=>commits.push(JSON.parse(JSON.stringify(next)))}));
  const pitch=findAll(root,n=>n.attributes.get('aria-label')==='同列焊盘脚距')[0];
  return {root,pitch,commits,apply:named(root,'带入焊盘 Y')};
}
test('dual-column spacing quantizes each offset from the centre without accumulating pitch error',async()=>{
  for(const [pitch,top,near] of [['0.5',29.528,9.843],['0.65',38.386,12.795],['1.27',75,25]]){
    const input=api.template({...project,supplier_part:'C001'},'eight');
    input.terminals.forEach(t=>{t.pad_height=12.345;t.pad_width=31.111;});
    input.terminals.reverse();
    const original=structuredClone(input);
    const {root,commits,apply,pitch:control}=assistant(input,async()=>true);
    control.value=pitch;
    await control.fire('input');
    assert.equal(commits.length,0);
    await apply.fire();
    assert.equal(commits.length,1);
    const expected=[top,near,-near,-top,-top,-near,near,top];
    assert.deepEqual(commits[0],{...original,terminals:original.terminals.map(t=>({...t,pad_y:expected[Number(t.number)-1]}))});
    assert.deepEqual(input,original);
    assert.doesNotThrow(()=>api.geometry(commits[0]));
    assert.match(root.textContent,/标称脚距/);
    assert.equal(findAll(root,n=>n.localName==='svg').length,2);
  }
});
test('spacing is opt-in and preserves edited, resumed and incompatible layouts',async()=>{
  for(const scenario of ['cancel','drift','spacing','clash','uneven','resume','single']){
    const data=api.template(project,scenario==='single'?'pair':'four');
    if(scenario!=='clash')for(const t of data.terminals)t.pad_height=10;
    if(scenario==='uneven')data.terminals[0].pad_x+=0.001;
    if(scenario==='resume')data.continue_plan_id=plan_id;
    const original=structuredClone(data);
    let asked=0;
    const {root,commits,apply,pitch}=assistant(data,async()=>{
      asked++;
      if(scenario==='drift')data.terminals[0].name='修改';
      if(scenario==='spacing')pitch.value='1.27';
      return scenario!=='cancel';
    });
    pitch.value='0.5';
    await apply.fire();
    assert.equal(commits.length,0);
    assert.equal(asked,['cancel','drift','spacing'].includes(scenario)?1:0);
    if(scenario==='clash')assert.match(root.textContent,/接触或重叠/);
    if(scenario!=='drift')assert.deepEqual(data,original);
  }
});

test('a delayed template confirmation cannot overwrite newer edits',async()=>{
  const {root,window}=dom();
  let data=base,calls=0;
  const node=window.libraryCreate.designer({read:()=>data,active:()=>true,
    confirm:async()=>{data={...base,name:'改名'};return true;},commit:()=>calls++});
  root.append(node);
  await named(root,'带入模板').fire();
  assert.equal(calls,0);
  assert.match(root.textContent,/参数已改变/);
});

const dual={count:'4',gap:'5.4',pitch:'0.65',width:'1.6',height:'0.3',order:'wrap',ep:'none'};
test('dual rows number from upper left and quantize each absolute position independently',()=>{
  const r=api.dualRow(project,dual),pins=r.terminals;
  assert.equal(r.designator,'U?');
  assert.deepEqual(pins.map(t=>t.number),['1','2','3','4','5','6','7','8']);
  assert.deepEqual(pins.map(t=>t.pad_y),[38.386,12.795,-12.795,-38.386,-38.386,-12.795,12.795,38.386]);
  assert.deepEqual(pins.map(t=>t.pin_y),[30,10,-10,-30,-30,-10,10,30]);
  assert.deepEqual(pins.map(t=>t.pad_x),[-106.299,-106.299,-106.299,-106.299,106.299,106.299,106.299,106.299]);
  assert.ok(pins.every(t=>t.pad_width===62.992 && t.pad_height===11.811));
  const connector=api.dualRow(project,{...dual,count:'3',gap:'2.54',pitch:'1.27',order:'pairs'});
  assert.equal(connector.designator,'J?');
  assert.deepEqual(api.geometry(connector).map(t=>[t.number,t.pin_rotation,t.pad_x,t.pad_y]),[
    ['1',180,-50,50],['2',0,50,50],['3',180,-50,0],['4',0,50,0],['5',180,-50,-50],['6',0,50,-50]]);
  const large=api.dualRow(project,{...dual,count:'64',pitch:'.5'});
  assert.equal(large.terminals.length,128);
  assert.equal(large.terminals[0].pad_y,620.079);
  assert.equal(large.terminals[63].pad_y,-620.079);
  assert.equal(large.terminals[64].pad_y,-620.079);
  assert.equal(large.terminals[127].pad_y,620.079);
});

test('EP has a separate unassigned symbol terminal and the same exact top pad number through manual edits and preview',()=>{
  const spec={...dual,ep:'center',epWidth:'2.54',epHeight:'1.27'};
  const request=api.dualRow(project,spec);
  assert.deepEqual(request.terminals[8],{number:'EP',name:'EP',side:'right',direction:'undefined',
    pin_y:-50,pad_x:0,pad_y:0,pad_width:100,pad_height:50});
  const {root,window}=dom(),table=window.libraryCreate.terminals(request.terminals);
  root.append(table.label);
  const name=findAll(root,n=>n.localName==='input'&&n.value==='EP');
  assert.equal(name.length,2);
  name[1].value='裸露焊盘';
  const edited={...request,terminals:JSON.parse(JSON.stringify(table.value()))};
  const response={...read,request:edited,layout:api.geometry(edited)};
  const result=api.preview(response,edited);
  assert.equal(result.rows.length,9);
  assert.deepEqual(result.rows[8][0],['EP','裸露焊盘']);
  response.layout[8].pad_x=0.001;
  assert.equal(api.preview(response,edited),null);
  assert.equal(api.dualRow(project,{...spec,count:'63'}).terminals.length,127);
  assert.throws(()=>api.dualRow(project,{...spec,count:'64'}),/128/);
  assert.throws(()=>api.dualRow(project,{...spec,epWidth:'3.8'}),/接触或重叠/);
});

test('dual-row layout rejects contact on the saved grid and unsupported or unbounded input',()=>{
  for(const bad of [{count:'0'},{count:'2.5'},{count:'65'},{gap:'0'},{pitch:'-1'},{height:'.0001'},
    {width:'256'},{width:'1e0'},{width:'NaN'},{width:'1.1234567'},{pitch:'9999'},
    {order:'unknown'},{ep:'auto'},{ep:'center',epWidth:'0.5'},{ep:'center',epHeight:''}])
    assert.throws(()=>api.dualRow(project,{...dual,...bad}),undefined,JSON.stringify(bad));
  assert.throws(()=>api.dualRow(project,{...dual,height:'.65'}),/接触或重叠/);
  assert.throws(()=>api.dualRow(project,{...dual,gap:'1.6'}),/接触或重叠/);
  const exact=api.dualRow(project,{...dual,width:'0.0254',height:'0.025426'});
  assert.equal(exact.terminals[0].pad_width,1);
  assert.equal(exact.terminals[0].pad_height,1.001);
});

test('regeneration keeps the page, custom metadata, exact pin names and electrical types by number',()=>{
  const current={...project,name:'我的器件',designator:'IC?',supplier_part:'C234',body_width:100,body_height:170,pin_length:34,
    terminals:[{number:'5',direction:'power',name:'VDD'},{number:'1',direction:'input',name:'CLK'}]};
  const original=structuredClone(current);
  const next=api.dualRow(current,{...dual,order:'pairs'});
  assert.deepEqual(current,original);
  assert.deepEqual({...next,terminals:current.terminals},{...current,library_id:'project'});
  assert.equal(next.terminals[0].name,'CLK');
  assert.equal(next.terminals[4].name,'VDD');
  assert.equal(next.terminals[4].direction,'power');
  for(const patch of [{continue_plan_id:plan_id},{library_id:'other'},{body_height:60},
      {terminals:[{}]},{terminals:[{number:'01'}]},{terminals:[{number:'EP'}]},
      {terminals:[{number:'1'},{number:'1'}]},{terminals:[{number:'3',extra:true}]}])
    assert.throws(()=>api.dualRow({...current,...patch},dual));
});

test('dual-row controls require a visible explicit confirmation against unchanged wizard and form values',async()=>{
  for(const scenario of ['cancel','manual','pitch','resuming','clash','apply']){
    const data=scenario==='resuming'?{...project,continue_plan_id:plan_id}:{...project};
    let asked=0;
    const {root,commits}=assistant(data,async(title,description)=>{
      assert.match(title,/双排/);
      assert.match(description,/左奇右偶.*向下/);
      assert.match(description,/替换引脚位置/);
      asked++;
      if(scenario==='manual')data.name='临时修改';
      if(scenario==='pitch')pick('同列脚距 · mm').value='1.27';
      return scenario!=='cancel';
    });
    const pick=label=>findAll(root,n=>n.attributes.get('aria-label')===label)[0];
    const ep=pick('中心散热焊盘');
    assert.ok(pick('EP 宽 X · mm').disabled);
    ep.value='center';
    await ep.fire('change');
    assert.equal(pick('EP 宽 X · mm').disabled,false);
    pick('双排编号').value='pairs';
    pick('每侧脚数').value='3';
    pick('同列脚距 · mm').value='0.65';
    pick('焊盘高 Y · mm').value=scenario==='clash'?'0.65':'0.3';
    await pick('每侧脚数').fire('input');
    assert.equal(commits.length,0);
    await named(root,'生成双排参数').fire();
    assert.equal(asked,['clash','resuming'].includes(scenario)?0:1);
    assert.equal(commits.length,scenario==='apply'?1:0);
    if(scenario==='apply'){
      assert.equal(commits[0].terminals.length,7);
      assert.equal(commits[0].terminals[6].number,'EP');
      assert.equal(commits[0].terminals[1].side,'right');
      assert.equal(findAll(root,n=>n.localName==='svg').length,2);
      assert.match(root.textContent,/7 对端子/);
    }
    if(scenario==='manual')assert.equal(data.name,'临时修改');
  }
});

const quad={count:'4',gapX:'4',gapY:'4.5',pitch:'0.5',length:'0.8',width:'0.25',
  ep:'center',epWidth:'2.4',epHeight:'2.4'};

test('four-side top view starts upper left, winds counterclockwise and swaps X/Y extents on horizontal rows',()=>{
  const request=api.quadRow(project,quad),pins=request.terminals;
  assert.equal(pins.length,17);
  assert.equal(request.designator,'U?');
  const centres=[
    [-78.74,29.528],[-78.74,9.843],[-78.74,-9.843],[-78.74,-29.528],
    [-29.528,-88.583],[-9.843,-88.583],[9.843,-88.583],[29.528,-88.583],
    [78.74,-29.528],[78.74,-9.843],[78.74,9.843],[78.74,29.528],
    [29.528,88.583],[9.843,88.583],[-9.843,88.583],[-29.528,88.583],[0,0]];
  assert.deepEqual(pins.map(t=>[t.pad_x,t.pad_y]),centres);
  assert.deepEqual(pins.map(t=>t.number),Array.from({length:16},(_,i)=>String(i+1)).concat('EP'));
  assert.deepEqual(pins.map(t=>t.pin_y),[70,50,30,10,-10,-30,-50,-70,-70,-50,-30,-10,10,30,50,70,-90]);
  const layout=api.geometry(request);
  for(const [i,t] of layout.entries()){
    assert.equal(t.pin_rotation,i<8?180:0);
    assert.deepEqual([t.pad_width,t.pad_height],i===16?[94.488,94.488]:
      Math.floor(i/4)%2===0?[31.496,9.843]:[9.843,31.496]);
  }
  assert.equal(pins[16].direction,'undefined');
  assert.equal(pins[16].side,'right');
  const {root,window}=dom(),table=window.libraryCreate.terminals(pins);
  root.append(table.label);
  const chosen=findAll(root,n=>n.localName==='input'&&n.value==='P5');
  assert.equal(chosen.length,1);
  chosen[0].value='DATA';
  const args={...request,terminals:JSON.parse(JSON.stringify(table.value()))};
  const result={...read,request:args,layout:api.geometry(args)};
  assert.deepEqual(api.preview(result,args).rows[4][0],['5','DATA']);
  result.layout[4].pad_height=9.843;
  assert.equal(api.preview(result,args),null);
});

test('four sides keep central pads on the axes and enforce 128 terminals including independent EP',()=>{
  const plain={...quad,ep:'none'},wide={...plain,gapX:'20',gapY:'20'};
  const single=api.quadRow(project,{...plain,count:'1',gapX:'2.54',gapY:'5.08'});
  assert.deepEqual(single.terminals.map(t=>[t.pad_x,t.pad_y]),[[-50,0],[0,-100],[50,0],[0,100]]);
  assert.equal(api.quadRow(project,{...wide,count:'32'}).terminals.length,128);
  assert.equal(api.quadRow(project,{...wide,count:'31',ep:'center'}).terminals.length,125);
  for(const count of ['0','2.5','33','-4','04'])assert.throws(()=>api.quadRow(project,{...wide,count}));
  assert.throws(()=>api.quadRow(project,{...wide,count:'32',ep:'center'}),/128/);
  for(const patch of [{length:'0'},{length:'256'},{pitch:'0.000001'},{gapX:'0.9'},{gapY:'1.5'},
      {width:'0.5'},{epWidth:'3.2'},{epHeight:'3.701'},{ep:'other'},{gapX:'1e2'},{gapY:'1.2345678'}])
    assert.throws(()=>api.quadRow(project,{...quad,...patch}),undefined,JSON.stringify(patch));
});

test('local read-only view links exact pin IDs across both figures without context or writes',async()=>{
  assert.equal(typeof api.designView,'function');
  const {root,window}=drawingDom();
  const {body_width,body_height,pin_length,terminals}=api.quadRow({},quad);
  terminals[1].number='01';
  terminals[1].name='SDA <信号>';
  terminals.reverse();
  const design={body_width,body_height,pin_length,terminals},original=structuredClone(design);
  root.append(window.libraryCreate.designView(design));
  assert.equal(findAll(root,n=>n.localName==='button').length,0);
  const picker=findAll(root,n=>n.localName==='select')[0];
  const readout=findAll(root,n=>n.className==='lm-readout')[0];
  const active=()=>findAll(root,n=>n.attributes.get('data-active')==='true')
    .map(n=>n.attributes.get('data-terminal'));
  const glyphs=id=>findAll(root,n=>n.attributes.get('data-terminal')===id);
  assert.equal(readout.attributes.get('aria-live'),'polite');
  assert.equal(picker.value,'1');
  assert.deepEqual(active(),['1','1']);
  await glyphs('01')[0].fire();
  assert.equal(picker.value,'01');
  assert.deepEqual(active(),['01','01']);
  assert.match(readout.textContent,/01 · SDA <信号>/);
  assert.match(readout.textContent,/符号接点 \(-50, 50\).*10 mil/);
  assert.match(readout.textContent,/焊盘中心 \(-78.74, 9.843\) mil.*31.496 × 9.843 mil/);
  await glyphs('EP')[1].fire();
  assert.equal(picker.value,'EP');
  assert.deepEqual(active(),['EP','EP']);
  assert.match(readout.textContent,/焊盘中心 \(0, 0\) mil.*94.488 × 94.488 mil/);
  picker.value='1';
  await picker.fire('change');
  assert.deepEqual(active(),['1','1']);
  assert.deepEqual(design,original);
  assert.throws(()=>window.libraryCreate.designView({...design,terminals:[terminals[0],terminals[0]]}));
});

test('a dense designer can locate an unlabelled terminal and drops the old sketch on form edits',async()=>{
  const design=api.quadRow(project,{...quad,count:'32',gapX:'20',gapY:'20',ep:'none'});
  const {root,commits}=assistant(design,async()=>assert.fail('locating terminals cannot request changes'));
  await named(root,'查看几何').fire();
  const select=()=>findAll(root,n=>n.attributes.get('aria-label')==='按编号定位端子')[0];
  const picker=select();
  assert.equal(picker.children.length,128);
  assert.ok(findAll(root,n=>n.localName==='text').length<256);
  picker.value='128';
  await picker.fire('change');
  assert.equal(findAll(root,n=>n.attributes.get('data-active')==='true'&&n.attributes.get('data-terminal')==='128').length,2);
  // The fixture has no bubbling. Deliver the two events to the panel listener.
  for(const fn of root.listeners.get('input'))fn({target:picker});
  assert.equal(select(),picker);
  design.terminals[0].name='ENABLE';
  for(const fn of root.listeners.get('input'))fn({target:root});
  assert.equal(select(),undefined);
  assert.equal(findAll(root,n=>n.localName==='svg').length,0);
  await named(root,'查看几何').fire();
  assert.equal(select().value,'1');
  assert.deepEqual(commits,[]);
});

test('touching corners are rejected after quantization, a single 0.001 mil gap is distinct',()=>{
  // 20 mil pitch and 30 x 10 mil pads: pads 4 and 5 touch at (-35,-35).
  const exact={...quad,pitch:'0.508',gapX:'2.54',gapY:'2.54',length:'0.762',width:'0.254',ep:'none'};
  for(const gapX of ['2.54','2.53995','2.54002'])assert.throws(()=>api.quadRow(project,{...exact,gapX}),/接触或重叠/);
  const pins=api.quadRow(project,{...exact,gapX:'2.54005'}).terminals;
  assert.equal(pins[3].pad_x,-50.001);
  assert.equal(pins[4].pad_x,-30);
  assert.equal(pins[4].pad_height,30);
  assert.equal(pins[4].pad_width,10);
});

test('four-side replacement binds exact user numbering and refuses incomplete or resumed designs',()=>{
  const current={...project,designator:'IC?',name:'测试器件',supplier_part:'C456',body_height:200,
    terminals:[{number:'9',name:'CLK',direction:'input'},{number:'EP',name:'底板',direction:'passive'}]};
  const original=structuredClone(current);
  const next=api.quadRow(current,quad);
  assert.equal(next.terminals[8].name,'CLK');
  assert.equal(next.terminals[8].direction,'input');
  assert.equal(next.terminals[16].name,'底板');
  assert.equal(next.terminals[16].direction,'passive');
  assert.deepEqual([next.name,next.designator,next.supplier_part,next.body_height],[current.name,'IC?','C456',200]);
  for(const patch of [{body_height:180},{library_id:'foreign'},{continue_plan_id:plan_id},
      {terminals:[{}]},{terminals:[{number:'1'},{number:'1'}]},{terminals:[{number:'01'}]}])
    assert.throws(()=>api.quadRow({...current,...patch},quad));
  assert.throws(()=>api.quadRow(current,{...quad,ep:'none'}));
  assert.deepEqual(current,original);
});

test('four-side generation only fills the reviewed local form and keeps the dual-row defaults independent',async()=>{
  for(const scenario of ['cancel','form','distance','overlap','apply']){
    let count=0;
    const input={...project};
    const {root,commits}=assistant(input,async(title,detail)=>{
      count++;
      assert.match(title,/四边/);
      assert.match(detail,/1 脚.*逆时针/);
      assert.match(detail,/EP .*中心 \(0, 0\)/);
      if(scenario==='form')input.name='新输入';
      if(scenario==='distance')pick('上下中心距 Y · mm').value='6';
      return scenario!=='cancel';
    });
    const pick=label=>findAll(root,n=>n.attributes.get('aria-label')===label)[0];
    assert.equal(pick('双排编号').value,'wrap');
    assert.equal(pick('同列脚距 · mm').value,'1.27');
    const ep=pick('四边 · 中心散热焊盘');
    assert.ok(pick('四边 · EP 宽 X · mm').disabled);
    ep.value='center';await ep.fire('change');
    assert.equal(pick('四边 · EP 宽 X · mm').disabled,false);
    if(scenario==='overlap')pick('焊盘宽 · 沿边 mm').value='0.55';
    assert.equal(commits.length,0);
    await named(root,'生成四边参数').fire();
    assert.equal(count,scenario==='overlap'?0:1);
    assert.equal(commits.length,scenario==='apply'?1:0);
    if(scenario==='apply'){
      assert.deepEqual(commits[0],api.quadRow(project,quad));
      assert.equal(findAll(root,n=>n.localName==='svg').length,2);
      assert.match(root.textContent,/17 对端子/);
    }
    assert.equal(pick('中心散热焊盘').value,'none');
  }
});
