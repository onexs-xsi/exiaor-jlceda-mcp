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
    const summary=element('summary','','离线升级包 · 预览、暂存与复核');
    const feedback=element('p','tip'),review=element('pre','setup-deployment-text');
    feedback.setAttribute('role','status');
    const read=button('核对当前程序',async()=>{
      if (read.disabled) return;
      read.disabled=true;
      try {
        const data=await call('update_status');
        const server=await call('read',{id:'server.info',args:{}});
        const info=currentInfo();
        if (!digest(data?.sha256) || !info?.name || data.desktop!==true || server?.desktop!==true ||
            !['name','version','revision'].every(k=>data[k]===info[k] && server[k]===info[k]))throw Error();
        status.textContent='当前中控台 server.info · '+server.version+' · '+server.revision+' · 含中控台\nSHA-256 '+data.sha256;
      } catch {status.textContent='无法核实中控台进程，请重新检查本机程序和 server.info。';}
      finally {read.disabled=false;}
    },null,'btn');
    const initial=currentInfo();
    status.textContent=(initial?.version?'本机 '+initial.version+' · '+initial.revision+'。':'')+'仅检查本机文件，不联网查询版本。';
    status.setAttribute('class','tip update-identity');
    panel.append(status,read,details);
    details.append(summary,
      element('p','tip','使用当前可信旧程序核验更高版本，先从独立可信渠道取得 update.json 的 SHA-256。'),
      element('p','tip','暂存后或回执丢失时，填入暂存目录的 update.json 和原可信摘要，点“只读复核整包”。目录只应含程序、清单、许可和成分清单四个文件。'));
    const inputs={};
    let plan=null,busy=false,stagedManifest='';
    for (const [key,caption] of [['manifest','本机 update.json 绝对路径'],['sha256','可信清单 SHA-256'],['dest','新目录绝对路径（仅暂存时填写）']]) {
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
      stagedManifest='';fill.hidden=true;
    }
    function lock(active){
      busy=active;inspect.disabled=active;verify.disabled=active;fill.disabled=active;
      for(const input of Object.values(inputs)) input.disabled=active;
      stage.disabled=active||!plan;
    }
    function problem(e,writing){
      invalidate();
      feedback.textContent=issues[e?.code]??(writing?'暂存结果待核实，请先检查目标目录。':'无法完成核对，请检查本机路径和可信摘要。');
    }
    function checkPackage(r,args){
      const info=currentInfo(), candidate=r?.candidate;
      if(r?.verified!==true || r.activated!==false || r.client_changed!==false ||
          r.candidate_executed!==false || r.network_used!==false ||
          r.manifest_sha256!==args.sha256 || r.manifest!==args.manifest ||
          !digest(r.current?.sha256) || !digest(candidate?.program?.sha256) ||
          r.current.sha256===candidate.program.sha256 || !info?.name || r.current.name!==info.name ||
          r.current.desktop!==true || r.current.version!==info.version || r.current.revision!==info.revision || candidate.name!==info.name ||
          typeof candidate.desktop!=='boolean' || candidate.desktop!==r.current.desktop ||
          typeof candidate.version!=='string' || typeof candidate.revision!=='string' ||
          typeof candidate.target!=='string')throw Error();
      return ['当前运行版本 '+r.current.version+' → 候选清单声明版本 '+candidate.version,
        '未运行候选程序，尚未核实程序自报版本。',
        candidate.target+' · '+(candidate.desktop?'含中控台':'仅终端'),
        '提交 '+candidate.revision,'候选程序 SHA-256 '+candidate.program.sha256,
        '清单 SHA-256 '+args.sha256,'清单位置 '+args.manifest].join('\n');
    }
    async function check(onlyRead){
      if(busy)return;
      invalidate();
      const form=values(), {manifest,sha256}=form;
      if(!manifest || !digest(sha256) || (!onlyRead && !form.dest)){
        feedback.textContent='请填写清单和 64 位十六进制清单摘要。预览暂存还需填写新目录。';return;
      }
      lock(true);feedback.textContent=onlyRead?'正在只读复核目录中的四个文件…':'正在核对版本、程序和许可…';
      try{
        const r=onlyRead ? await call('update_verify',{manifest,sha256}) : await call('update_inspect',form);
        if(!panel.isConnected || JSON.stringify(form)!==JSON.stringify(values())){invalidate();return;}
        const text=checkPackage(r,form);
        if(onlyRead){
          if(r.operation!=='verify_update' || r.read_only!==true || r.verified_files!==4 ||
              'plan_id' in r || 'staged' in r || 'destination' in r)throw Error();
          review.textContent=text;
          feedback.textContent='只读复核通过。目录仅含四个约定文件，摘要一致。未执行候选程序，未切换版本或更改客户端。';
        }else{
          if(r.operation!=='stage_update' || r.staged!==false || r.destination!==form.dest || !digest(r.plan_id))throw Error();
          review.textContent=text+'\n新目录 '+form.dest;
          feedback.textContent='文件与所给清单一致。请核实摘要来源，确认后仅暂存。';
          plan={request:form,plan_id:r.plan_id};stage.hidden=false;
        }
        review.hidden=false;
      }catch(e){
        problem(e,false);
        if(onlyRead)feedback.textContent+=' 复核未通过，请保留现场，核对目录是否仅有这四个文件，勿运行候选程序。';
      }finally{lock(false);}
    }
    const verify=button('只读复核整包',()=>check(true),null,'btn');
    const inspect=button('预览升级',()=>check(false),null,'btn');
    const fill=button('填入暂存清单',()=>{
      if(busy || !stagedManifest)return;
      inputs.manifest.value=stagedManifest.path;
      inputs.sha256.value=stagedManifest.digest;
      inputs.dest.value='';
      invalidate();
      feedback.textContent='已带入暂存目录的清单和原摘要。请核对后点“只读复核整包”。';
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
        const expected=saved.request.dest.replace(/[\\/]+$/,'')+'\\update.json';
        if(result?.operation!=='stage_update' || result.plan_id!==saved.plan_id || result.staged!==true ||
            result.verified_files!==4 || result.destination!==saved.request.dest ||
            typeof result.staged_manifest!=='string' || result.staged_manifest.replaceAll('/','\\')!==expected.replaceAll('/','\\') ||
            checkPackage(result,saved.request)+'\n新目录 '+saved.request.dest!==review.textContent)throw Error();
        stage.hidden=true;
        stagedManifest={path:result.staged_manifest,digest:saved.request.sha256};
        fill.hidden=false;
        feedback.textContent='已暂存并读回四个文件。可填入暂存清单再次只读复核。切换前请等待任务结束并备份配置。';
        if(!panel.isConnected)notify('升级包已暂存并读回，未切换版本。');
      }catch(e){
        problem(e,true);
        if(!panel.isConnected)notify('升级包暂存未确认，请核查目标目录，勿运行候选程序。','error');
      }finally{lock(false);}
    },null,'btn primary');
    invalidate();
    const checks=element('div','setup-actions');
    checks.append(verify,inspect);
    details.append(checks,feedback,review,stage,fill,
      element('p','tip','切换后重开中控台，点“核对当前程序”查看本进程的 server.info。每个外部客户端重载后，在该客户端分别读取 server.info，逐一比对版本、提交和桌面功能。'));
  };
})();
