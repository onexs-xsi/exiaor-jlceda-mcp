(() => {
  'use strict';
  const op='native_eco_import',previewId='board.import_preview',applyId='board.import_apply';
  const hash=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
  const text=s=>typeof s==='string'&&s.trim().length>0&&s.length<=512&&!/[\x00-\x1f\x7f]/.test(s);
  const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
  const second=n=>Number.isSafeInteger(n)&&n>0;
  const stamp=(s,prefix='')=>{
    if(typeof s!=='string'||!s.startsWith(prefix))return null;
    const m=/^([1-9]\d{0,14})-([a-f0-9]{64})$/.exec(s.slice(prefix.length));
    return m?Number(m[1]):null;
  };
  const keys=['project','project_id','board_id','pcb_id','capture_id','baseline_id','expected_snapshot','schematic_recheck_capture_id'];
  const request=a=>object(a)&&Object.keys(a).every(k=>keys.includes(k)||k==='window_id')&&
    keys.slice(0,4).every(k=>text(a[k]))&&hash(a.expected_snapshot)&&(a.window_id==null||hash(a.window_id))&&
    stamp(a.capture_id,'net-')&&stamp(a.baseline_id,'eco-')&&stamp(a.schematic_recheck_capture_id,'net-')>stamp(a.capture_id,'net-');
  const same=(a,b)=>request(a)&&request(b)&&keys.every(k=>a[k]===b[k])&&(a.window_id??null)===(b.window_id??null);
  function preview(v,a){
    const r=v?.request,e=v?.editor,s=v?.summary;
    if(v?.issue||v?.error||v?.code||v?.operation!==op||v.state!=='preview'||v.scope!=='native_whole_board'||
      !same(r,a)||e?.project!==r.project||e?.project_id!==r.project_id||!hash(e.window_id)||
      r.window_id!=null&&r.window_id!==e.window_id||v.pcb_id!==r.pcb_id||v.board_id!==r.board_id||
      ![v.tab_id,v.schematic_id,v.page_id].every(text)||v.snapshot_id!==r.expected_snapshot||
      ![v.pcb_revision,v.revision,v.schematic_revision].every(hash)||v.save_scope!=='none'||
      ['saved','force','dispatched','applied','schematic_live_verified','native_change_set_verified','simultaneous'].some(k=>v[k]!==false)||
      s?.parent_count!==1||s.schematic_live_verified!==false||s.native_change_set_verified!==false||
      !Array.isArray(s.gaps)||s.gaps.length||!Number.isSafeInteger(s.categories?.candidate)||s.categories.candidate<1||
      ![v.captured_at,v.baseline_at,v.schematic_rechecked_at,v.capture_expires_at,v.expires_unix].every(second)||
      v.captured_at!==stamp(r.capture_id,'net-')||v.capture_expires_at!==stamp(r.baseline_id,'eco-')||
      v.capture_expires_at!==v.captured_at+900||v.schematic_rechecked_at!==stamp(r.schematic_recheck_capture_id,'net-')||
      v.baseline_at<v.captured_at||v.schematic_rechecked_at<=v.baseline_at||v.expires_unix<=v.schematic_rechecked_at||
      v.expires_unix>v.capture_expires_at||stamp(v.plan_id)!==v.expires_unix)return null;
    return {title:'原生整板导入 · 待确认',subject:r.project,range:'当前 PCB · '+r.pcb_id,
      facts:[['参考候选',s.categories.candidate],['逻辑板',r.board_id],['编辑器保存','未请求']],
      headers:['来源原理图','目标板标签','本次计划'],rows:[[[v.schematic_id,v.page_id],[v.tab_id],[v.plan_id]]],
      targets:[],warnings:['原生导入范围是整板，可能改变器件、位号、网络及已有铜。清单无法预测原生窗口中的最终选项。'],
      notes:['原理图前后两次采集一致；当前活动 PCB 无法同步复核原理图。期间有更改请停止并重新采集。',
        '本次预览仅核对来源与板面。手动提交后，请在原生窗口检查范围，自行决定确认或取消。']};
  }
  function target(v,submitted,current,scope,now=Date.now()/1000){
    if(!preview(v,submitted)||!same(submitted,current)||!scope||scope.page_id||
      scope.project!==submitted.project||scope.project_id!==submitted.project_id||scope.pcb_id!==submitted.pcb_id||
      scope.window_id&&scope.window_id!==v.editor.window_id||!Number.isFinite(now)||now<v.schematic_rechecked_at||
      now>=v.expires_unix||v.expires_unix>Math.floor(now)+600)return null;
    return {id:applyId,args:{request:structuredClone(v.request),plan_id:v.plan_id}};
  }
  function receipt(v,a){
    const r=a?.request;
    if(!request(r)||!stamp(a.plan_id)||v?.plan_id!==a.plan_id||v.operation!==op||v.scope!=='native_whole_board'||
      v.issue||v.error||v.code||['pcb_id','board_id','project_id','capture_id','baseline_id','schematic_recheck_capture_id'].some(k=>v[k]!==r[k])||
      v.snapshot_id!==r.expected_snapshot||!hash(v.window_id)||r.window_id!=null&&v.window_id!==r.window_id||
      !text(v.native_parent_id)||!text(v.tab_id)||![v.before_revision,v.pcb_revision].every(hash)||
      ['force','saved','verified','native_change_set_verified','independent_persistence_verified','schematic_live_verified'].some(k=>v[k]!==false)||
      v.accepted!==null||v.after_revision!==null)return null;
    const after=v.observed_pcb_revision;
    if(after!==null&&!hash(after)||v.post_source_relation!==(after===null?'unavailable':after===v.pcb_revision?'unchanged':'changed'))return null;
    const empty=after===null&&v.native_returned===null,st=v.transport_stage;
    let title;
    if(v.state==='rejected'&&v.dispatched===false&&v.applied===false&&empty&&
      (v.phase==='precondition'&&st===null||v.phase==='transport'&&st==='not_attempted'))title='原生导入未派发';
    else if(v.state==='unknown'&&v.applied===null&&v.dispatched===true&&st===null&&
      (v.phase==='native_call'&&empty||v.phase==='readback'&&(v.native_returned===null||typeof v.native_returned==='boolean')))
      title='已调用原生导入 · 最终结果待核对';
    else if(v.state==='unknown'&&v.applied===null&&v.dispatched===null&&v.phase==='transport'&&empty&&
      ['no_confirmed_reply','reply_unbound'].includes(st))title='原生导入派发情况未知';
    else return null;
    return {title,tone:'warn',rows:[['PCB',r.pcb_id],['原理图',v.native_parent_id],['计划',v.plan_id],
      ['原生调用返回',v.native_returned===null?'未取得布尔答复':String(v.native_returned)],
      ['即时 PCB 源观察',{'changed':'有变化','unchanged':'与派发前一致','unavailable':'未核实'}[v.post_source_relation]],
      ['保存','工具未请求保存']],note:v.state==='rejected'?'核对工程、窗口、基线和时限后重新预览。':
        '请先检查原窗口及可能存在的原生对话框，按原 baseline_id 重新读取 board.eco_review。回包与板源变化均不能证明导入、取消或保存，请勿直接重试。'};
  }
  const result=(id,v,a)=>id===previewId?preview(v,a):id===applyId?receipt(v,a):null;
  const api={result,preview,receipt,target};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  if(typeof window!=='undefined')window.nativeEco=Object.freeze(api);
})();
