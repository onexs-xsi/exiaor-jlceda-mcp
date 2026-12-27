'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createDom,named,findAll}=require('./test_dom.cjs');
const lib=require('./library_create.js');
const api=require('./library_pattern.js');
const context={project:'Demo',project_id:'p',page_id:'s',window_id:'f'.repeat(64)};
const units={input:'mm',symbol:'10 mil',footprint:'mil',pad_grid_mil:0.001};
function example(pattern='quad'){
  const quad=pattern==='quad';
  const a={pattern,pins_per_side:4,pitch_mm:'0.5',gap_x_mm:'4',pad_length_mm:'0.8',pad_width_mm:'0.25',
    ...(quad?{gap_y_mm:'4.5',ep_width_mm:'2.4',ep_height_mm:'2.4'}:{})};
  const {name,...design}=quad?lib.quadRow({},{count:'4',pitch:'0.5',gapX:'4',gapY:'4.5',
    length:'0.8',width:'0.25',ep:'center',epWidth:'2.4',epHeight:'2.4'}):lib.dualRow({},
    {count:'4',pitch:'0.5',gap:'4',width:'0.8',height:'0.25',ep:'none',order:pattern==='dual_wrap'?'wrap':'pairs'});
  const v={scope:'local_geometry_only',applied:false,saved:false,pattern,terminal_count:quad?17:8,units,design};
  return structuredClone({v,a});
}
test('独立布局须与毫米输入逐端子一致，目标表单只接收设计与当前图页',()=>{
  for(const pattern of ['quad','dual_wrap','dual_pairs']){
    const {v,a}=example(pattern);
    assert.equal(api.model(v,a).rows.length,v.terminal_count);
    assert.deepEqual(api.target(v,a,context),{id:'parts.create_preview',args:{...v.design,...context}});
    for(const change of [{page_id:''},{pcb_id:'PCB'},{project_id:null},{window_id:''}])
      assert.equal(api.target(v,a,{...context,...change}),null);
  }
  for(const mutate of [(v,a)=>a.pitch_mm='0.4',(v,a)=>a.ep_width_mm=2.4,(v,a)=>a.gap_y_mm=undefined,
    (v,a)=>a.project='hidden',v=>v.units.pad_grid_mil=0.01,v=>v.applied=true,v=>v.plan_id='plan',
    v=>v.design.continue_plan_id='plan',v=>v.design.name='preset',v=>v.design.terminals[0].number='01',
    v=>v.design.terminals[2].pad_x+=0.001,v=>v.design.terminals[5].direction='power']){
    const {v,a}=example();mutate(v,a);
    assert.equal(api.model(v,a),null,String(mutate));
    assert.equal(api.target(v,a,context),null,String(mutate));
  }
});
test('无宿主也能显示双图，带入前重新核对图页、输入和结果',async()=>{
  const source=['library_create','library_pattern'].map(s=>readFileSync(require.resolve('./'+s+'.js'),'utf8')).join('\n');
  for(const scenario of ['offline','open','changed','input','result']){
    const {root,window}=createDom('document.createElementNS=(_,tag)=>document.createElement(tag);\n'+source,'layout-test.js');
    const {v,a}=example(),open=[],ctx=scenario==='offline'?{}:{...context};
    const choices={context:ctx,args:a,current:()=>scenario==='changed'?{...ctx,page_id:'changed'}:ctx,
      open:n=>open.push(JSON.parse(JSON.stringify(n)))};
    assert.ok(window.libraryPattern.attach(root,v,a,choices));
    assert.equal(findAll(root,n=>n.localName==='svg').length,2);
    assert.equal(open.length,0);
    if(scenario==='offline'){
      assert.equal(findAll(root,n=>n.localName==='button').length,0);
      continue;
    }
    if(scenario==='input')a.gap_y_mm='4.50001';
    if(scenario==='result')v.design.terminals[0].name='changed';
    await named(root,'带入自建器件预览表单').fire();
    assert.deepEqual(open,scenario==='open'?[api.target(v,a,context)]:[]);
  }
});
