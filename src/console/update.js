(() => {
  'use strict';
  const issues={
    update_changed:'预览已失效，请重新核验本次升级。',
    output_exists:'目标目录已存在。请改用全新的目录，保留原目录。',
    invalid_output:'请填写本地盘上的新目录绝对路径，父目录需已存在。',
    invalid_update_file:'请核对清单和同目录的程序、许可与成分清单是否为本地普通文件。',
    invalid_update_manifest:'清单、程序归属或许可清单不匹配，请核实来源。',
    update_not_newer:'仅接受更高的正式版本，且程序内容须有变化。',
    incompatible_update:'需使用相同桌面功能的 Windows x64 MSVC 包。',
    update_digest_mismatch:'文件大小或摘要不符。请重新核对独立可信来源，勿运行候选程序。',
    update_incomplete:'未能核实新目录完整性。请保留现场，勿运行其中的程序。'
  };
  const digest=s=>typeof s==='string' && /^[a-f0-9]{64}$/.test(s);
  window.renderUpdate=(panel,currentInfo,{element,button,call,confirm,notify})=>{
    const status=element('p','tip'),details=element('details','setup-instructions');
    const summary=element('summary','','核对并暂存离线升级包');
    const feedback=element('p','tip'),review=element('pre','setup-deployment-text');
    feedback.setAttribute('role','status');
    const read=button('核对当前程序',async()=>{
      if (read.disabled) return;
      read.disabled=true;
      try {
        const data=await call('update_status');
        const info=currentInfo();
        if (!digest(data?.sha256) || data?.version!==info?.version || data.name!==info?.name)
          throw Error();
        status.textContent='本机 '+data.version+' · '+data.revision+' · '+(data.desktop?'含中控台':'仅终端')+'\nSHA-256 '+data.sha256;
      } catch {status.textContent='无法核实本机程序。请重新检查本机路径。';}
      finally {read.disabled=false;}
    },null,'btn');
    const initial=currentInfo();
    status.textContent=(initial?.version?'本机 '+initial.version+' · '+initial.revision+'。':'')+'仅检查本机文件，不联网查询版本。';
    status.setAttribute('class','tip update-identity');
    panel.append(status,read,details);
    details.append(summary,element('p','tip','先从独立可信渠道取得 update.json 的 SHA-256。核验后可将程序和许可文件放入新目录，保留当前运行版本。'));
    const inputs={};
    let plan=null,busy=false;
    for (const [key,caption] of [['manifest','本机 update.json 绝对路径'],['sha256','可信清单 SHA-256'],['dest','新目录绝对路径']]) {
      const field=element('input','input mono'),label=element('label','label',caption);
      field.id='update-'+key;label.htmlFor=field.id;
      field.setAttribute('autocomplete','off');field.spellcheck=false;
      field.addEventListener('input',()=>invalidate());
      inputs[key]=field;
      details.append(label,field);
    }
    const values=()=>({manifest:inputs.manifest.value,sha256:inputs.sha256.value.trim().toLowerCase(),dest:inputs.dest.value});
    function invalidate(){
      plan=null;feedback.textContent='';review.hidden=true;review.textContent='';
      stage.hidden=true;stage.disabled=true;
    }
    function lock(active){
      busy=active;inspect.disabled=active;
      for(const input of Object.values(inputs)) input.disabled=active;
      stage.disabled=active||!plan;
    }
    function problem(e,writing){
      invalidate();
      feedback.textContent=issues[e?.code]??(writing?'暂存结果待核实，请先检查目标目录。':'无法完成核对，请检查本机路径和可信摘要。');
    }
    const inspect=button('预览升级',async()=>{
      if(busy)return;
      invalidate();
      const args=values();
      if(!args.manifest || !args.dest || !digest(args.sha256)){
        feedback.textContent='请填写清单、新目录和 64 位十六进制清单摘要。';return;
      }
      lock(true);feedback.textContent='正在核对版本、程序和许可…';
      try{
        const r=await call('update_inspect',args);
        if(!panel.isConnected || JSON.stringify(args)!==JSON.stringify(values())){invalidate();return;}
        const info=currentInfo();
        if(r?.verified!==true || r.staged!==false || r.activated!==false || r.candidate_executed!==false ||
            r.manifest_sha256!==args.sha256 || r.manifest!==args.manifest || r.destination!==args.dest ||
            !digest(r.plan_id)|| !digest(r.current?.sha256) || !digest(r.candidate?.program?.sha256) ||
            r.current?.version!==info?.version || r.candidate.name!==info?.name || typeof r.candidate.version!=='string')throw Error();
        review.textContent=['当前运行版本 '+r.current.version+' → 候选清单声明版本 '+r.candidate.version,
          '未运行候选程序，尚未核实程序自报版本。',
          r.candidate.target+' · '+(r.candidate.desktop?'含中控台':'仅终端'),
          '提交 '+r.candidate.revision,'候选程序 SHA-256 '+r.candidate.program.sha256,
          '清单 SHA-256 '+args.sha256,'新目录 '+args.dest].join('\n');
        review.hidden=false;
        feedback.textContent='文件与所给清单一致。请核实摘要来源，确认后仅暂存。';
        plan={request:args,plan_id:r.plan_id};stage.hidden=false;
      }catch(e){problem(e,false);}finally{lock(false);}
    },null,'btn');
    const stage=button('暂存到新目录',async()=>{
      if(!plan || busy)return;
      const saved=plan;
      lock(true);
      try {
        if(!await confirm('确认离线暂存',review.textContent+'\n只新建目录并写入四个已核验文件。不会启动、切换程序或更改客户端。'))return;
        if(!panel.isConnected || plan!==saved || JSON.stringify(values())!==JSON.stringify(saved.request)){invalidate();return;}
        plan=null;feedback.textContent='正在复核并写入新目录…';
        const result=await call('update_stage',saved,true);
        if(result?.plan_id!==saved.plan_id || result.staged!==true || result.verified!==true ||
            result.activated!==false || result.client_changed!==false || result.candidate_executed!==false)throw Error();
        stage.hidden=true;
        feedback.textContent='已暂存并读回。当前程序和客户端配置保持原样。切换前请先核对来源、等待任务结束并备份配置。';
        if(!panel.isConnected)notify('升级包已暂存并读回，未切换版本。');
      }catch(e){
        problem(e,true);
        if(!panel.isConnected)notify('升级包暂存未确认，请核查目标目录，勿运行候选程序。','error');
      }finally{lock(false);}
    },null,'btn primary');
    invalidate();details.append(inspect,feedback,review,stage);
  };
})();
