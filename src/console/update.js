(() => {
  'use strict';
  const issues={
    update_busy:'中控台还有任务，请等任务结束后重试。',
    update_blocked:'仍有进程占用程序。请等待任务结束或暂停客户端自动重连，再刷新占用。',
    update_process_error:'无法检查当前程序的占用情况，请刷新重试。',
    update_changed:'预览已失效，请重新核验本次升级。',
    update_network:'无法从 GitHub 获取完整数据，请检查网络后手动重试。',
    update_remote_invalid:'GitHub 发布信息与升级清单不符，无法确认软件包。',
    update_rate_limited:'GitHub 请求已达限额，请稍后手动检查。',
    update_unpublished:'GitHub 暂无可用的正式发布包。',
    update_release_changed:'正式发布包或清单已变化，请重新检查 GitHub 更新。',
    current_program_unavailable:'无法核实当前程序，请检查本机程序位置。',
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
  const repository='https://github.com/onexs-xsi/exiaor-jlceda-mcp';
  const states={
    newer:'有更高版本可下载',
    same_build:'版本与程序摘要均相同，无需下载',
    same_version:'版本相同，程序摘要不同，不替换当前构建',
    local_newer:'本机版本较高，不提供降级'
  };
  function versionParts(s){
    if(typeof s!=='string' || !/^(0|[1-9]\d{0,9})(\.(0|[1-9]\d{0,9})){2}$/.test(s))throw Error();
    const numbers=s.split('.').map(Number);
    if(numbers.some(n=>n>4294967295))throw Error();
    return numbers;
  }
  function releaseEvidence(r,info,operation,staged=false){
    const local=r?.current, pkg=r?.candidate;
    if(!info || local?.desktop!==true || local.staging_supported!==true ||
        !['name','version','revision'].every(k=>local[k]===info[k]) ||
        local.name!=='exiaor-jlceda-mcp' || local.target!=='x86_64-pc-windows-msvc' ||
        !digest(local.sha256) || !Number.isSafeInteger(local.bytes) || local.bytes<1 ||
        typeof local.revision!=='string' || !/^(unknown|[a-f0-9]{12})$/.test(local.revision) ||
        pkg?.schema!==1 || pkg.repository!==repository || pkg.name!==local.name ||
        pkg.desktop!==true || pkg.target!==local.target ||
        typeof pkg.revision!=='string' || !/^[a-f0-9]{40}$/.test(pkg.revision) || /^0+$/.test(pkg.revision) ||
        r.operation!==operation || r.network_used!==true || r.staged!==staged ||
        r.activated!==false || r.candidate_executed!==false || r.client_changed!==false ||
        !digest(r.manifest_sha256) || r.tag!=='v'+pkg.version ||
        r.release_url!==repository+'/releases/tag/'+r.tag)throw Error();
    const files=[pkg.program,pkg.inventory,pkg.notices];
    if(files.some(f=>!digest(f?.sha256) || !Number.isSafeInteger(f.bytes) || f.bytes<1))throw Error();
    const previous=versionParts(local.version);
    const order=versionParts(pkg.version).map((v,i)=>v-previous[i]).find(n=>n!==0)??0;
    const same=local.sha256===pkg.program.sha256;
    const state=order>0?'newer':order<0?'local_newer':same?'same_build':'same_version';
    if(r.state!==state || (state==='newer' && same))throw Error();
    // Match the checked release, not just its version or the visible short commit.
    const key=JSON.stringify([local.version,local.revision,local.sha256,local.bytes,
      r.manifest_sha256,pkg.version,pkg.revision,...files.map(f=>[f.sha256,f.bytes])]);
    const title=states[state]+'\n本机 '+local.version+' · '+local.revision+
      '\n正式版 '+r.tag+' · '+pkg.revision.slice(0,12)+' · 程序 '+pkg.program.bytes.toLocaleString('zh-CN')+' 字节';
    const source=[r.release_url,pkg.target+' · 含中控台','清单声明提交 '+pkg.revision,
      '清单 SHA-256 '+r.manifest_sha256,'候选程序 SHA-256 '+pkg.program.sha256,
      '本机程序 SHA-256 '+local.sha256].join('\n');
    return {state,key,title,source,sha256:r.manifest_sha256};
  }
  const stagedPath=(r,dest)=>typeof r.staged_manifest==='string' &&
    r.staged_manifest.replaceAll('/','\\')===dest.replaceAll('/','\\').replace(/\\+$/,'')+'\\update.json';
  function installed(root,grid,currentInfo,{element,button,panel,call,copyText,confirm}){
    const status=element('p','tip update-identity');
    status.setAttribute('role','status');
    const read=button('核对当前程序',async()=>{
      if (read.disabled) return;
      read.disabled=true;
      sync();
      try {
        const data=await call('update_status');
        const server=await call('read',{id:'server.info',args:{}});
        const info=currentInfo();
        if (!digest(data?.sha256) || !info?.name || data.desktop!==true || server?.desktop!==true ||
            !['name','version','revision'].every(k=>data[k]===info[k] && server[k]===info[k]))throw Error();
        status.textContent='当前中控台 server.info · '+server.version+' · 核对一致\nSHA-256 '+data.sha256;
      } catch {status.textContent='无法核实中控台进程，请重新检查本机程序和 server.info。';}
      finally {read.disabled=false;sync();}
    },'check','text-button');
    const local=panel('当前版本',read),identity=element('div','version-build');
    const path=element('code'),location=element('div','version-path');
    const copy=button('复制路径',()=>copyText(path.textContent,path,'程序路径'),'copy','text-button');
    location.append(path,copy);
    local.append(identity,location,status);
    function display(program){
      const info=currentInfo();
      identity.replaceChildren(element('strong','',info?.version?'v'+info.version:'—'),
        element('span','muted mono',info?.revision && info.revision!=='unknown'?'Windows · '+info.revision:'Windows'));
      const file=program||info?.executable;
      path.textContent=file||'未获取程序路径';
      copy.disabled=!file;
    }
    display();

    const usage=element('p','version-usage'),notice=element('p','version-notice');
    usage.setAttribute('role','status');
    notice.setAttribute('role','alert');
    const refresh=button('刷新占用',()=>check(),'refresh','text-button');
    const manual=panel('手动更新',refresh);
    const exit=button('退出并释放文件',async()=>{
      if(exit.disabled || !root.isConnected)return;
      const ok=await confirm('退出并释放文件？',[
        '将关闭此中控台，并请求使用同一程序的空闲 MCP 服务退出。相关 MCP 连接和本窗口的插件配对会断开。',
        path.textContent,
        '不会关闭 EDA 或客户端。若客户端自动重连，请先停用对应服务再替换文件。'
      ].join('\n\n'));
      if(!ok || exit.disabled || !root.isConnected)return;
      root.inert=true;
      exit.disabled=refresh.disabled=true;
      usage.textContent='正在等待后台服务退出…';
      notice.textContent='';
      try {
        await call('update_exit',{},true);
      } catch(e) {
        root.inert=false;
        refresh.disabled=false;
        await check(issues[e?.code]||'无法退出，请检查占用情况后重试。');
      }
    },'power','btn primary');
    manual.append(usage,element('p','tip','下方按钮会一并退出中控台和空闲的 MCP 服务。直接关窗会保留后台服务。'),notice,exit);
    grid.append(local,manual);
    let busy=false,blocked=true;
    function sync(){exit.disabled=busy||blocked||read.disabled;}
    async function check(reason=''){
      if(refresh.disabled)return;
      refresh.disabled=blocked=true;
      sync();
      usage.textContent='正在检查文件占用…';
      notice.textContent=reason;
      try {
        const data=await call('update_processes');
        if(!root.isConnected)return;
        const {path:program,servers,blockers}=data;
        if(typeof program!=='string'||!program||!Number.isSafeInteger(servers)||servers<0||
            !Array.isArray(blockers)||!blockers.every(pid=>Number.isSafeInteger(pid)&&pid>0))throw Error();
        display(program);
        usage.textContent='当前中控台 · '+servers+' 个后台 MCP 服务';
        blocked=blockers.length>0;
        if(blocked)notice.textContent='另有进程占用程序（PID '+blockers.join('、')+'）。请先关闭对应窗口或等待命令结束，再刷新占用。';
      } catch {
        usage.textContent='';
        notice.textContent=issues.update_process_error;
      } finally {
        refresh.disabled=false;
        sync();
      }
    }
    check();
    return active=>{busy=active;sync();};
  }
  window.renderUpdate=(root,currentInfo,ui)=>{
    const {element,button,call,confirm,notify}=ui;
    const grid=element('div','setup version-grid'),panel=ui.panel('获取更新');
    root.append(grid);
    const lockExit=installed(root,grid,currentInfo,ui);
    grid.append(panel);
    const details=element('details','setup-instructions');
    const summary=element('summary','','离线升级包 · 预览、暂存与复核');
    const feedback=element('p','tip'),review=element('pre','setup-deployment-text');
    feedback.setAttribute('role','status');
    const actions=element('div','setup-actions'),online=element('div');
    panel.append(actions,online,details);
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
      lockExit(active);
      busy=active;inspect.disabled=active;verify.disabled=active;fill.disabled=active;
      for(const input of Object.values(inputs)) input.disabled=active;
      stage.disabled=active||!plan;
      find.disabled=active;dest.disabled=active;prepare.disabled=active;
      download.disabled=active||!approval;handoff.disabled=active;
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
      if(approval)revoke('已改为离线核对。在线下载需重新预览。');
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
    function fillManifest(receipt){
      if(busy || !receipt)return;
      inputs.manifest.value=receipt.path;
      inputs.sha256.value=receipt.digest;
      inputs.dest.value='';
      invalidate();
      details.open=true;
      feedback.textContent='已带入暂存目录的清单和原摘要。请核对后点“只读复核整包”。';
      verify.focus();
    }
    const fill=button('填入暂存清单',()=>fillManifest(stagedManifest),null,'btn');
    const stage=button('暂存到新目录',async()=>{
      if(!plan || busy)return;
      const saved=plan;
      lock(true);
      try {
        if(!await confirm('确认离线暂存',review.textContent+'\n只新建目录并写入四个已核验文件。不会启动、切换程序或更改客户端。'))return;
        if(!panel.isConnected || plan!==saved || JSON.stringify(values())!==JSON.stringify(saved.request)){invalidate();return;}
        plan=null;feedback.textContent='正在复核并写入新目录…';
        const result=await call('update_stage',saved,true);
        if(result?.operation!=='stage_update' || result.plan_id!==saved.plan_id || result.staged!==true ||
            result.verified_files!==4 || result.destination!==saved.request.dest ||
            !stagedPath(result,saved.request.dest) ||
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

    // The bridge keeps one approval for both local and online packages.
    let release=null,approval=null,downloaded=null;
    const headline=element('p','tip update-identity'),proof=element('details','setup-instructions');
    const source=element('pre','setup-deployment-text'),form=element('div','setup-instructions');
    const dest=element('input','input mono'),label=element('label','label','下载到新目录 · 本机绝对路径');
    const message=element('p','tip update-identity'),next=element('div');
    headline.setAttribute('role','status');message.setAttribute('role','status');
    dest.id='update-download-dest';label.htmlFor=dest.id;
    dest.setAttribute('autocomplete','off');dest.spellcheck=false;
    dest.addEventListener('input',()=>revoke());
    function revoke(text=''){
      approval=null;download.hidden=true;download.disabled=true;
      message.textContent=text;
    }
    function reset(){
      revoke();release=null;downloaded=null;
      headline.textContent='';proof.hidden=true;proof.open=false;source.textContent='';
      form.hidden=true;next.hidden=true;dest.value='';
    }
    function cancelLocalPlan(){
      if(!plan)return;
      invalidate();
      feedback.textContent='已改为在线检查。离线暂存需重新预览。';
    }
    const find=button('检查 GitHub 更新',async()=>{
      if(busy || !panel.isConnected)return;
      cancelLocalPlan();reset();lock(true);
      headline.textContent='正在读取 GitHub 正式发布信息与清单…';
      try{
        const result=await call('update_check',{});
        if(!panel.isConnected)return;
        release=releaseEvidence(result,currentInfo(),'check_release');
        headline.textContent=release.title;
        source.textContent=release.source;
        proof.hidden=false;
        form.hidden=release.state!=='newer';
      }catch(e){
        headline.textContent=issues[e?.code]??'无法核对当前程序与正式发布信息，请重新检查。';
      }finally{lock(false);}
    },'refresh','btn');
    function matchRelease(r,request,staged){
      const evidence=releaseEvidence(r,currentInfo(),'download_update',staged);
      if(evidence.state!=='newer' || evidence.key!==release?.key ||
          request.sha256!==evidence.sha256 || r.destination!==request.dest || !digest(r.plan_id)){
        throw {code:'update_release_changed'};
      }
    }
    const prepare=button('预览下载',async()=>{
      if(busy || !panel.isConnected || form.hidden || release?.state!=='newer' || downloaded)return;
      revoke();
      if(!/^[a-z]:[\\/]/i.test(dest.value) || dest.value!==dest.value.trim()){
        message.textContent=issues.invalid_output;dest.focus();return;
      }
      const request={dest:dest.value,sha256:release.sha256};
      cancelLocalPlan();lock(true);
      message.textContent='正在核对发布清单与目录…';
      try{
        const r=await call('update_prepare',request);
        if(!panel.isConnected || dest.value!==request.dest){revoke();return;}
        matchRelease(r,request,false);
        approval={request,plan_id:r.plan_id};
        message.textContent='已预览，尚未下载程序。请展开上方来源与摘要，核对新目录。\n'+request.dest;
        download.hidden=false;
      }catch(e){
        if(e?.code==='update_release_changed' || e?.code==='update_not_newer')reset();
        revoke(issues[e?.code]??'下载预览未通过，请重新检查发布信息与目标目录。');
      }finally{lock(false);}
    },null,'btn');
    const download=button('下载到新目录',async()=>{
      if(busy || !approval || !panel.isConnected)return;
      const saved=approval,{request}=saved;
      const current=()=>panel.isConnected && approval===saved && dest.value===request.dest &&
        headline.textContent===release.title && source.textContent===release.source;
      if(!current()){revoke(issues.update_changed);return;}
      lock(true);
      try{
        const ok=await confirm('确认从 GitHub 下载',[
          release.title,'新目录 '+request.dest,release.source,
          '重新核对清单，只在新目录暂存程序、清单、第三方许可和成分清单共四个文件。',
          '不覆盖旧版、不启动程序、不更改客户端。'
        ].join('\n'));
        if(!current()){revoke(issues.update_changed);return;}
        if(!ok)return;
        revoke('正在重新核对清单、下载并读回新目录…');
        const r=await call('update_download',saved,true);
        matchRelease(r,request,true);
        if(r.plan_id!==saved.plan_id || r.verified!==true || r.verified_files!==4 ||
            !stagedPath(r,request.dest))throw Error();
        downloaded={path:r.staged_manifest,digest:request.sha256};
        form.hidden=true;next.hidden=false;
        message.textContent='已下载并读回四个文件。尚未运行或切换版本。\n'+downloaded.path;
        if(!panel.isConnected)notify('升级包已下载并读回，未切换版本。');
      }catch(e){
        const reason=issues[e?.code]??'下载结果尚未核实。';
        revoke();form.hidden=true;
        message.textContent=reason+' 请保留现场，勿运行未核实的程序。若目录已生成，可用上方清单摘要离线复核。\n目标目录 '+request.dest;
        if(!panel.isConnected)notify('升级包下载未确认，请核查目标目录，勿运行候选程序。','error');
      }finally{lock(false);}
    },null,'btn primary');
    const handoff=button('带入离线复核',()=>fillManifest(downloaded),null,'btn');
    proof.append(element('summary','','发布来源与 SHA-256'),source,
      element('p','tip','版本与提交来自发布清单，尚未运行候选程序。清单和摘要同源，建议再从独立可信渠道核对摘要。'));
    const downloadActions=element('div','setup-actions');
    downloadActions.append(prepare,download);
    form.append(label,dest,element('p','tip','父目录须已存在。预览会联网复核，确认后只暂存四个文件，不覆盖旧版。'),downloadActions);
    next.append(handoff,
      element('p','tip','先用当前程序复核整包。确认来源后，等待任务结束，备份客户端配置，保留旧程序。'),
      element('p','tip','用新目录的 exiaor-jlceda-mcp.exe 执行 check。通过后再将客户端 command 改为新程序绝对路径，保留 serve 参数，重载后核对 server.info。'),
      element('p','tip','需回退时，关闭新进程，恢复配置备份或旧程序路径，再重启客户端。'));
    reset();
    actions.append(find,element('span','tip','检查更新会访问 GitHub 发布信息和清单，下载需另行确认。'));
    online.append(headline,proof,form,message,next);
  };
})();
