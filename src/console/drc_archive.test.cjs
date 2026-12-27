const {test}=require('node:test');
const assert=require('node:assert/strict');
const {receipt,compare,next}=require('./drc_archive.js');
const digest='d'.repeat(64), other='c'.repeat(64);
const editor={project:'示例',project_id:'p',window_id:digest,editor_version:'4.1.140',mode:'ONLINE'};
const archive={document:{kind:'pcb',pcb_id:'b'},project_id:'p',editor_version:editor.editor_version,mode:editor.mode,
  detail_count:1,comparison_complete:true,native_scope:'active_pcb',source_guard_scope:'active_pcb',
  native:{method:'pcb_fresh_detailed_readback',state:'failed'},captured_at:123,source_revision:other,result_digest:digest};
const a={current:{path:'/a.json',sha256:digest},previous:{path:'/b.json',sha256:other},rule:'gap'};
const v={current:archive,previous:archive,current_sha256:digest,previous_sha256:other,snapshot_id:digest,
  change_scope:{file_digest_verified:true,design_saved:false,design_modified:false,fix_verified:false,native_check_rerun:false},
  summary:{observed:0,appeared:1,persisted:0,disappeared:1,unknown:0},offset:0,total:2,next_offset:1,
  items:[{status:'disappeared',reason:'only_in_previous_observation',previous_count:1,current_count:0,
    previous:{rule:'gap',objects:[{id:'pad-01',verified:true,net:'GND'}]},current:null}]};
test('留档回执绑定文件和活动文档，写出成功与原生判定分开显示',()=>{
  const args={...editor,pcb_id:'b',output:a.current.path};
  const r={editor,archive,output:a.current.path,bytes:720,sha256:digest,file_verified:true,
    design_saved:false,design_modified:false,format:'jlceda_drc_observation_v1'};
  assert.equal(receipt(r,args).rows[1][1],'未通过');
  assert.equal(receipt(r,{...args,pcb_id:'other'}),null);
  assert.equal(receipt(r,{...args,page_id:'page'}),null);
});
test('消失不等于修复，限制响应字节时使用实际偏移量续页',()=>{
  const m=compare(v,a);
  assert.equal(m.rows[0][0][0],'本次未见');
  assert.equal(m.rows[0][2][0],'pad-01');
  assert.deepEqual(next(v,a),{...a,offset:1,expected_snapshot:digest});
  assert.equal(next(v,{...a,current:{...a.current,sha256:other}}),null);
  assert.equal(compare({...v,current:{...archive,comparison_complete:false}},a),null);
  assert.equal(compare({...v,previous:{...archive,mode:'OFFLINE'}},a),null);
});
