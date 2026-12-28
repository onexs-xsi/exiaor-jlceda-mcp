// Local-only bridge. The user chooses one report at a time. No request on mount.
(() => {
  'use strict';
  const scenes={console:'中控台',terminal:'命令行',serve:'MCP 服务'};
  const modules={main:'主程序',terminal:'终端',mcp:'MCP',console:'中控台',catalog:'工具目录',
    editor:'桌面连接',schematic:'原理图',pcb:'PCB',project:'工程',parts:'器件库',
    file:'文件工程',state:'操作记录',diagnostics:'诊断',other:'其他'};
  const messages={
    invalid_diagnostic_request:'本机核对失败。请粘贴完整的重试信息，最多 512 字节。本次未发送报告。',
    diagnostic_changed:'记录或环境已变化，或记录已过期。本机核对未通过，本次未发送报告。请刷新并重新预览。',
    invalid_defect:'请核对必填项、字符、客户端版本和关联回执号。未发送报告。',
    defect_sensitive:'发现可能含有隐私的内容，请用占位符替代密钥、配对码或路径，再重新预览。',
    defect_too_large:'缺陷数据超过 1500 字节。中文通常每字 3 字节，请缩短描述，留出版本信息的空间。',
    receipt_unavailable:'未能生成报告编号。未发送任何内容。',
    receipt_conflict:'编号与接收端已有报告冲突，请重新预览。',
    report_rejected:'接收端拒绝了这份报告，请核对系统时间和程序版本。',
    report_unconfirmed:'未收到确认。接收端可能已收到报告，请保留编号。',
    report_throttled:'请求过于频繁，请稍后再决定是否重试。',
    receiver_unavailable:'接收端暂时无法保存报告，请保留编号。',
    report_unsupported:'当前系统不支持发送报告。'
  };
  const privacy='报告保留 90 天。接收端可见网络来源 IP。清空本机记录不会删除已发送的报告。';
  const el=(tag,cls,text)=>{
    const node=document.createElement(tag);
    if(cls) node.className=cls;
    if(text!==undefined) node.textContent=text;
    return node;
  };
  function button(label,act,cls='btn'){
    const b=el('button',cls,label);
    b.type='button';
    b.addEventListener('click',()=>b.isConnected && !b.disabled && act(b));
    return b;
  }
  const integer=v=>Number.isSafeInteger(v) && v>=0;
  const record=v=>v?.kind==='panic' && Object.hasOwn(scenes,v.scene) && Object.hasOwn(modules,v.module) &&
    integer(v.site) && v.site<=65535 && integer(v.hour_utc) && v.hour_utc<=70389527 && typeof v.version==='string' &&
    (v.revision==='unknown'||(typeof v.revision==='string' && /^[a-f0-9]{12}$/.test(v.revision)));
  const fileVersion=v=>{
    const value=v.cli_file_version;
    if(value===null)return true;
    if(v.os!=='windows'||v.cli!=='available'||typeof value!=='string'||value==='0.0.0')return false;
    const parts=value.split('.');
    return (parts.length===3||parts.length===4&&parts[3]!=='0')&&
      parts.every(part=>/^[0-9]{1,5}$/.test(part)&&Number(part)<=65535&&String(Number(part))===part);
  };
  const snapshot=v=>v?.schema===2 && fileVersion(v) && typeof v.version==='string' &&
    ['available','unavailable','inactive'].includes(v.cli) && ['available','absent','unavailable'].includes(v.storage) &&
    ['cli','file','local'].every(k=>integer(v.capabilities?.[k]?.read)&&integer(v.capabilities[k].write));

  const channels={general:'通用 / 不确定',cli:'桌面 CLI',plugin:'只读插件',file:'文件工程'};
  const limits={title:80,actual:480,steps:480,expected:240};
  const fields={title:'缺陷标题',actual:'实际现象',steps:'复现步骤',expected:'预期结果',
    channel:'使用渠道',module:'涉及模块',client_version:'EDA 版本',related:'关联回执号'};
  const chars=text=>[...text].length;
  const bytes=data=>{
    let size=0;
    for (const ch of JSON.stringify(data)) {
      const cp=ch.codePointAt(0);
      size+=cp<128?1:cp<2048?2:cp<65536?3:4;
    }
    return size;
  };
  const normalize=text=>text.replace(/\r\n/g,'\n').replace(/^\p{White_Space}+|\p{White_Space}+$/gu,'');
  function defectError(draft) {
    for(const key of Object.keys(fields)){
      const text=draft[key];
      if((key==='title'||key==='actual')&&!text) return [key,'请填写'+fields[key]+'。'];
      if(limits[key]&&chars(text)>limits[key])return [key,fields[key]+'最多 '+limits[key]+' 个字符。'];
      if(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/u.test(text))
        return [key,fields[key]+'包含不可见控制字符，请移除后再预览。'];
    }
    const version=draft.client_version;
    if(version && (!/^[0-9]+(?:\.[0-9]+){2,3}$/.test(version) ||
        version.split('.').some(v=>Number(v)>65535||String(Number(v))!==v)))
      return ['client_version','请填写三至四段数字版本（如 4.1.140）或留空。'];
    if(draft.related && !/^[0-9a-f]{32}$/.test(draft.related))
      return ['related','关联回执号应为 32 位小写十六进制字符或留空。'];
    if(bytes(draft)>1500) return [null,messages.defect_too_large];
    return null;
  }
  const sameDraft=(a,b)=>Object.keys(fields).every(k=>a[k]===b[k]);
  function validDefect(data,draft) {
    return !!data && !!draft && Object.keys(data).length===12 && sameDraft(data,draft) &&
      ['version','revision','os','arch'].every(k=>typeof data[k]==='string'&&data[k]) &&
      (data.revision==='unknown'||/^[0-9a-f]{12}$/.test(data.revision)) && bytes(data)<=1500;
  }
  // Recovery keys contain only the three ASCII strings from offerRecovery.
  // Round-trip the compact form to reject duplicate keys. The native verifier
  // receives the original text and independently checks it against local data.
  function retryInfo(raw){
    if(!raw || raw.length>512 || /[^\t\r\n\x20-\x7e]/.test(raw)) return null;
    try{
      const v=JSON.parse(raw);
      if(!v || typeof v.target!=='string' || !/^(probe|panic-[1-8])$/.test(v.target) ||
          typeof v.report_id!=='string' || !/^[a-f0-9]{32}$/.test(v.report_id) ||
          typeof v.sha256!=='string' || !/^[a-f0-9]{64}$/.test(v.sha256) ||
          Object.keys(v).length!==3 || JSON.stringify(v)!==raw.replace(/[ \r\n\t]/g,'')) return null;
      return v;
    }catch{return null;}
  }
  function validPreview(v,target,event,retry){
    const body=v?.payload,data=body?.data;
    if(v?.target!==target || typeof v.destination!=='string' || !/^https:\/\/[a-z0-9.-]+\/[a-zA-Z0-9_/-]+$/.test(v.destination) ||
      typeof v.report_id!=='string' || typeof v.sha256!=='string' ||
      v.retention_days!==90 || typeof v.send_supported!=='boolean' || !/^[a-f0-9]{32}$/.test(v.report_id) ||
      !/^[a-f0-9]{64}$/.test(v.sha256) || body?.schema!==1 || body.report_id!==v.report_id ||
      body.consent!=='once') return false;
    if(retry && (retry.report_id!==v.report_id || retry.sha256!==v.sha256)) return false;
    if(target==='probe') return body.kind==='probe' && snapshot(data);
    if(target==='defect')return !retry && body.kind==='defect' && validDefect(data,event);
    // A resumed index is historical. Never use the current row at that index.
    if(retry) return body.kind==='panic' && record(data);
    // panic-N indexes can shift when another process creates or expires an event.
    return body.kind==='panic' && record(data) && record(event) &&
      Object.keys(data).length===Object.keys(event).length &&
      Object.keys(event).every(k=>Object.hasOwn(data,k) && event[k]===data[k]);
  }

  window.renderSupport=(root,ui)=>{
    const heading=el('div','page-title'),title=el('div');
    title.append(el('h1','','诊断与反馈'),el('p','','检查和预览都在本机完成。只有确认发送这一份报告时才会联网。'));
    heading.append(title);
    const layout=el('div','support-layout'),left=el('div','support-left');
    const environment=el('section','panel'),history=el('section','panel'),detail=el('section','panel support-detail');
    const list=el('div','support-list'),notice=el('p','tip');
    notice.setAttribute('role','status');
    const refresh=button('查看记录',loadHistory);
    const clear=button('清空本机记录',clearHistory,'text-button support-remove');
    clear.disabled=true;
    const localActions=el('div','actions');
    localActions.append(button('查看本机环境',scan),button('预览环境报告',()=>preview('probe'),'btn primary'));
    environment.append(el('h2','','环境探针'),el('p','tip','查看程序版本、平台、功能数量、目录状态和本机 EDA 候选文件版本。不会启动 EDA 或读取工程。'),localActions);
    const historyActions=el('div','actions');
    historyActions.append(refresh,clear);
    history.append(el('h2','','本机异常记录'),el('p','tip',
      '仅记录本程序的 Rust panic，包括已捕获的异常。近 14 天最多 8 条。强制退出、原生故障和普通工具错误可能没有记录。'),
      historyActions,notice,list);
    const restore=el('details','panel support-resume'),summary=el('summary','label','恢复上次预览');
    const input=el('textarea','input mono support-retry-input'),controls=el('div','actions');
    input.rows=4;input.cols=40;input.spellcheck=false;
    input.placeholder='粘贴原预览的重试信息 JSON';
    input.setAttribute('aria-label','重试信息 JSON');
    input.setAttribute('autocomplete','off');
    const inputError=el('p','support-retry-error');
    inputError.id='support-retry-error';
    inputError.setAttribute('role','alert');
    input.setAttribute('aria-describedby',inputError.id);
    const verify=button('本机核对',resume,'btn primary');
    controls.append(verify,button('取消恢复',cancelResume));
    restore.append(summary,el('p','tip','只恢复环境或异常报告。粘贴原重试信息，最多 512 字节。发送前仍须阅读并确认。'),input,inputError,controls);
    const defect=el('section','panel support-defect');
    const more=el('details','support-more'), extra=el('div','support-inputs');
    const inputs={}, counters={};
    const feedback=el('p','support-field-error');
    feedback.id='defect-feedback';
    feedback.setAttribute('role','alert');
    const review=button('预览缺陷报告',reviewDefect,'btn primary');
    const reset=button('清空表单',resetDefect,'text-button');
    function control(key,options,placeholder,rows) {
      const label=el('label','support-field'), line=el('span');
      const node=el(options?'select':rows?'textarea':'input',options?'select':'input');
      inputs[key]=node;
      const required=key==='title'||key==='actual';
      line.append(el('span','',fields[key]+(required?' · 必填':'')));
      if(limits[key]){
        counters[key]=el('small','muted','0 / '+limits[key]);
        line.append(counters[key]);
      }
      if(options) {
        for(const [id,name] of Object.entries(options)){
          const option=el('option','',name);
          option.value=id;node.append(option);
        }
        node.value=key==='module'?'other':'general';
      } else {
        if (rows) node.rows=rows;
        node.placeholder=placeholder;
        node.spellcheck=false;
        node.setAttribute('autocomplete','off');
      }
      node.setAttribute('aria-label',fields[key]);
      node.setAttribute('aria-describedby',feedback.id);
      if(required)node.setAttribute('aria-required','true');
      node.addEventListener(options?'change':'input',editDefect);
      label.append(line,node);
      return label;
    }
    const picks=el('div','support-picks');
    picks.append(control('channel',channels),control('module',modules));
    extra.append(control('steps',null,'按顺序描述操作，使用占位符替代工程信息',2),
      control('expected',null,'你希望看到什么结果',2),
      control('client_version',null,'如 4.1.140，未知可留空'),
      control('related',null,'已收到的环境或异常报告编号'));
    more.append(el('summary','label','补充步骤、预期与关联回执'),extra);
    const draftButtons=el('div','actions');
    draftButtons.append(review,reset);
    defect.append(el('h2','','反馈程序缺陷'),
      el('p','tip','无需安装 Git 或 EDA。请勿填写密码、密钥、配对码、私有路径或工程数据。'),
      picks,control('title',null,'一句话说明问题'),control('actual',null,'描述看到的现象，避免粘贴原始日志',3),
      more,feedback,draftButtons,el('p','tip','草稿只保留在本页，离开即清除。完整数据含版本信息，最多 1500 字节。'));
    left.append(defect,environment,restore,history);
    layout.append(left,detail);
    root.append(heading,layout);
    let generation=0,locked=false,records=[],chosen=null,restoring=false;
    const current=n=>root.isConnected && n===generation;
    function lock(value){ locked=value;left.inert=value; }
    function show(title,description,focus=false){
      const h=el('h2','',title);
      h.tabIndex=-1;
      detail.replaceChildren(h);
      if(description) detail.append(el('p','tip',description));
      if(focus) h.focus();
    }
    let activeDefect=false;
    const readDraft=()=>Object.fromEntries(Object.entries(inputs).map(([key,node])=>[key,normalize(node.value)]));
    function discard(){
      if (!activeDefect) return;
      activeDefect=false;
      review.disabled=false;
      // No draft or receipt body is written to storage. If the worker has
      // already gone away, its per-window preview has also been released.
      ui.call('support_discard',{}).catch(()=>{});
    }
    function setFeedback(message='',key=null) {
      feedback.textContent=message;
      for(const [name,node] of Object.entries(inputs)){
        node.setAttribute('aria-invalid',String(name===key));
        if (limits[name]) counters[name].textContent=chars(normalize(node.value))+' / '+limits[name];
      }
      if(key){
        if(!['title','actual'].includes(key)) more.open=true;
        inputs[key].focus();
      }
    }
    function editDefect(){
      if(!root.isConnected)return;
      setFeedback();
      if(activeDefect) {
        start('内容已更改');
        detail.append(el('p','tip','原预览已失效。请重新预览这份缺陷报告，核对后再确认发送。'));
      }
    }
    function clearDraft(){
      for(const [name,node] of Object.entries(inputs))node.value=name==='channel'?'general':name==='module'?'other':'';
      more.open=false;
      setFeedback();
    }
    function resetDefect(){
      if(locked)return;
      if(activeDefect){start('已清空表单');intro();}
      clearDraft();
      inputs.title.focus();
    }
    function reviewDefect(){
      if(locked || activeDefect)return;
      const draft=readDraft(), problem=defectError(draft);
      if(problem){setFeedback(problem[1],problem[0]);return;}
      setFeedback();
      return preview('defect',draft);
    }
    function relate(id){
      if(locked)return;
      inputs.related.value=id;
      more.open=true;
      setFeedback();
      inputs.title.focus();
      defect.scrollIntoView({block:'nearest'});
    }
    function followUp(target,id){
      const box=el('div','support-followup');
      if(target!=='defect') {
        box.append(button('将回执号填入缺陷报告',()=>relate(id),'text-button'));
      }
      const url='https://exiaor.onexs.xyz/#defect', text=el('code','',url);
      box.append(el('p','tip','如需补充截图，请先遮挡隐私，再到官网「问题反馈」单独提交。将回执号放入正文，附件不超过 5 MB。'),
        text,button('复制反馈地址',()=>ui.copyText(url,text,'反馈地址'),'text-button'));
      return box;
    }
    function start(label,selected=null,restoreMode=false){
      discard();
      restoring=restoreMode;
      verify.disabled=false;
      inputError.textContent='';
      input.setAttribute('aria-invalid','false');
      if(!restoring){input.value='';restore.open=false;}
      chosen?.setAttribute('aria-pressed','false');
      chosen=selected;
      chosen?.setAttribute('aria-pressed','true');
      show(label);
      return ++generation;
    }
    function editReceipt(){
      if(locked || !root.isConnected || !restore.open) return;
      start('恢复上次预览',null,true);
      detail.append(el('p','tip','本机核对通过后才会显示原报告。不会读取剪贴板或自动重发。'));
    }
    function cancelResume(){
      if(locked || !root.isConnected) return;
      start('已取消恢复');
      detail.append(el('p','tip','已清空输入和预览。本次未发送报告。'));
      summary.focus();
    }
    restore.addEventListener('toggle',()=>{
      if(restore.open && !restoring) editReceipt();
      else if(!restore.open && restoring) cancelResume();
    });
    input.addEventListener('input',editReceipt);
    function resumeError(reason){
      if(!restore.open) return;
      start('无法恢复预览',null,true);
      input.setAttribute('aria-invalid','true');
      inputError.textContent=reason;
      input.focus({preventScroll:true});
      inputError.scrollIntoView({block:'center',inline:'nearest'});
    }
    function resume(){
      if(locked || !restore.open || verify.disabled) return;
      const raw=input.value,key=retryInfo(raw);
      input.value='';
      if(!key) return resumeError(messages.invalid_diagnostic_request);
      return preview(key.target,null,null,key,raw);
    }
    function intro(){
      show('报告预览','填写缺陷标题和实际现象后即可预览。环境探针和异常记录分别发送，已有回执可填入缺陷表单。');
      const steps=el('ol','support-steps');
      for(const text of ['先阅读完整 JSON 和接收地址。','每次发送单独确认，取消后不会发送。','收到确认后复制回执号，便于后续沟通。']){
        steps.append(el('li','',text));
      }
      detail.append(steps,el('p','support-note',
        '缺陷报告包含你填写的文字和程序版本、提交标识、系统及架构。请检查内容并移除隐私。'+privacy));
    }
    function pair(label,value,mono=false){
      const row=el('div','info-line');
      row.append(el('span','',label),el('b',mono?'mono':'',value));detail.append(row);
    }
    async function scan(){
      if(locked) return;
      const n=start('正在检查本机环境…');
      try{
        const v=await ui.call('support_probe');
        if(!current(n)) return;
        if(!snapshot(v)) throw Error();
        show('本机环境','这次查看没有生成报告。预览环境报告时会重新读取。',true);
        pair('程序版本','v'+v.version+' · '+(v.revision==='unknown'?'提交未知':v.revision),true);
        pair('平台',[v.os,v.arch,v.target_env,v.pointer_bits+' 位'].join(' · '));
        pair('桌面 CLI 程序',v.cli==='inactive'?'已停用，未探测':v.cli==='available'?'发现候选文件':'未确认可用文件');
        if(v.cli==='available')pair('候选文件版本',v.cli_file_version??'未读到数字版本');
        pair('异常记录目录',{available:'可访问',absent:'尚未创建',unavailable:'无法访问'}[v.storage]);
        for(const [k,name] of [['local','本机工具'],['cli','桌面工具'],['file','文件工具']]){
          const item=v.capabilities[k]; pair(name,'读取 '+item.read+' · 写入 '+item.write);
        }
        const plugin=v.capabilities.plugin;
        if(integer(plugin?.read)&&integer(plugin?.write))pair('只读插件工具','读取 '+plugin.read+' · 写入 '+plugin.write);
        detail.append(el('p','tip','工具数量表示程序内置能力，当前可用范围取决于桌面模式和授权。'));
        if(v.cli!=='inactive')detail.append(el('p','tip','候选文件的版本可能与已打开的 EDA 窗口不同。用 editor.info 核对目标窗口的实际版本。'));
      }catch{if(current(n)) show('无法检查环境','本次未发送报告。',true);}
    }
    async function loadHistory(){
      if(locked) return;
      const n=start('正在读取本机记录…');
      records=[]; clear.disabled=true; list.replaceChildren();notice.textContent='';refresh.textContent='刷新记录';
      try{
        const v=await ui.call('support_history');
        if(!current(n)) return;
        if(v?.schema!==1 || v.limit!==8 || v.retention_days!==14 || !Array.isArray(v.events) ||
            v.events.length>8 || !v.events.every(record) || !['partial','ok'].includes(v.status)) throw Error();
        records=v.events;
        clear.disabled=!records.length && v.status!=='partial';
        notice.textContent=(v.status==='partial'?'部分记录无法读取或清理。时间晚于当前小时的记录会暂时隐藏，请核对系统时钟。':'')+
          (records.length?'已读到 '+records.length+' 条，时间按 UTC 小时记录。':'当前没有可读记录。');
        records.forEach((event,i)=>{
          const row=button('',b=>preview('panic-'+(i+1),event,b),'support-event');
          row.setAttribute('aria-pressed','false');
          const text=el('div');
          const time=new Date(event.hour_utc*3600000).toISOString().slice(0,13).replace('T',' ')+':00';
          const revision=event.revision==='unknown'?'提交未声明':'提交 '+event.revision;
          text.append(el('b','',scenes[event.scene]+' · '+modules[event.module]+' · v'+event.version),
            el('small','muted',revision+' · 区段 '+(event.site||'未知')),el('small','muted',time+' UTC'));
          row.append(text,el('span','','预览第 '+(i+1)+' 条'));list.append(row);
        });
        intro();
      }catch{
        if(current(n)){ notice.textContent='无法读取本机异常记录，请检查诊断目录访问权限。';intro(); }
      }
    }
    async function clearHistory(){
      if(locked || clear.disabled) return;
      lock(true);
      try{
        if(!await ui.confirm('清空本机异常记录？',
            '将删除执行时本机全部可识别的 Rust panic 记录，包括刚产生和因时钟异常暂时隐藏的记录。此操作不可撤销。\n不会清除工程、操作备份或已发送的报告。') || !root.isConnected) return;
        start('正在清空本机记录…');
        clear.disabled=true;records=[];list.replaceChildren();notice.textContent='';
        const v=await ui.call('support_clear',{},true);
        if(!root.isConnected) return;
        if(v?.schema!==1 || !integer(v.removed) || !['partial','ok'].includes(v.status)) throw Error();
        notice.textContent='已清除 '+v.removed+' 条本机记录。'+(v.status==='partial'?'部分记录无法处理，请刷新查看。':'');
        intro();
      }catch{
        if(root.isConnected){notice.textContent='无法确认清理结果，请刷新记录后核对。';intro();}
      }finally{lock(false);}
    }
    async function preview(target,event,row,retry,raw){
      if(locked) return;
      const n=start(retry?'正在本机核对原报告…':'正在生成本机预览…',row,!!retry);
      if(retry) verify.disabled=true;
      const manual=target==='defect';
      if(manual){activeDefect=true;review.disabled=true;}
      try{
        const v=manual?await ui.call('support_defect',event):
          retry?await ui.call('support_resume',{receipt:raw}):await ui.call('support_preview',{target});
        if(!current(n) || (retry && !restore.open)) return;
        if(!validPreview(v,target,event,retry) || (manual && !sameDraft(readDraft(),event))){
          if(manual) discard();
          const reason=manual?'请核对输入并重新生成缺陷预览。未发送报告。':'本机核对未通过，请重新查看环境或刷新本机异常记录。未发送报告。';
          return retry?resumeError(reason):show('预览无法核对',reason,true);
        }
        if(retry){restoring=false;restore.open=false;}
        const label=manual?'缺陷报告':target==='probe'?'环境报告':retry?'异常报告（已按编号与摘要核对）':'第 '+target.slice(6)+' 条异常报告';
        const scope=manual?'本次仅提交下方文字和构建信息。请确认已去除隐私，关联回执不会附带原报告。':
          target!=='probe'?'序号以预览时为准。即使列表顺序变化，也只发送本机仍保留、未过期且内容与本次预览完全一致的记录。':
          '发送前重新检查本机环境，若报告内容变化，须重新预览。';
        show(label+'预览','下方为完整报告内容。SHA-256 对应发送时的紧凑 JSON。',true);
        pair('接收地址',v.destination,true);
        pair('SHA-256',v.sha256,true);
        if(manual)pair('缺陷数据',bytes(v.payload.data)+' / 1500 字节');
        const body=JSON.stringify(v.payload,null,2),code=el('pre','support-json',body);
        code.tabIndex=0;code.setAttribute('aria-label','完整报告 JSON');
        const state=el('p','support-state',retry?'已在本机核对原预览，本次未重发。上次报告可能已经送达。':'仅本机预览，尚未发送。');
        state.setAttribute('role','status');
        const send=button(retry?'重新确认并发送':'发送这份报告',submit,'btn primary'),actions=el('div','actions');
        const id=el('code','',v.report_id);
        const receipt=el('div','support-receipt'),caption=el('span','muted','报告编号');
        const copy=button('复制编号',()=>ui.copyText(v.report_id,id,caption.textContent),'text-button');
        receipt.append(caption,id,copy);
        if(v.send_supported) actions.append(send);
        else state.textContent='当前系统仅支持本机预览。';
        const recovery=el('div','support-recovery');
        detail.append(code,el('p','support-note',scope+privacy),receipt,state,actions,recovery);
        function offerRecovery(){
          const key=JSON.stringify({target,report_id:v.report_id,sha256:v.sha256});
          const text=el('pre','',key);
          const copyKey=button('复制重试信息',()=>{
            if(current(n)&&!locked) return ui.copyText(key,text,'重试信息');
          },'text-button');
          recovery.replaceChildren(el('p','tip',
            '离开前可复制重试信息。返回后展开「恢复上次预览」粘贴并在本机核对，或在终端手动重试。不要分享或与其他报告混用。'),text,copyKey);
        }
        async function submit(){
          if(locked || !current(n) || send.disabled || send.hidden || restore.open) return;
          if(manual && !sameDraft(readDraft(),event))return editDefect();
          lock(true);
          try{
            const approved=await ui.confirm('确认发送这份报告？',
              label+'\n'+v.destination+'\n'+scope+'\n'+privacy+'\n只授权本次发送，不自动重试。\n\n'+body);
            if(!current(n)) return;
            if(manual && !sameDraft(readDraft(),event))return editDefect();
            if(!approved){
              if(retry){
                start('已取消重发');
                detail.append(el('p','tip','原预览已清空。本次未发送报告。'));
              }
              return;
            }
            send.disabled=true;state.textContent='正在等待接收端确认…';
            const ack=await ui.call('support_send',{report_id:v.report_id,sha256:v.sha256},true);
            if(!current(n)) return;
            if(ack?.status!=='accepted' || ack.report_id!==v.report_id || ack.destination!==v.destination) throw Error();
            recovery.replaceChildren();
            caption.textContent='回执号';
            copy.textContent='复制回执号';
            send.hidden=true;state.className='support-state accepted';state.textContent='接收端已确认收到。请保留回执号。';
            detail.append(followUp(target,v.report_id));
          }catch(e){
            if(!current(n)) return;
            state.className='support-state failed';
            state.textContent=(Object.hasOwn(messages,e.code)?messages[e.code]:
              e.notSent?'本次未发出。':'无法确认接收结果，请保留编号。')+' 不会自动重试。';
            const temporary=['report_unconfirmed','report_throttled','receiver_unavailable'].includes(e.code);
            const canRetry=e.notSent || temporary;
            send.hidden=!canRetry;
            if(canRetry){
              state.textContent+=' 如需重试，请在此重新确认。沿用同一编号和内容，接收端可避免重复入库。';
              send.disabled=false;send.textContent='重新确认并发送';
              if(manual) state.textContent+=' 请留在此页，编辑内容或切换报告将使本次重试失效。';
              else if(temporary) offerRecovery();
            }else {
              if(manual)discard();
              recovery.replaceChildren();
            }
          }finally{lock(false);}
        }
      }catch(e){
        if(current(n)){
          const reason=Object.hasOwn(messages,e?.code)?messages[e.code]:'本机核对未通过，本次未发送报告。';
          if(manual){discard();setFeedback(reason);}
          if(retry) resumeError(reason);
          else show('未能生成预览',reason,true);
        }
      }finally{if(retry&&current(n)) verify.disabled=false;}
    }
    intro();
    return ()=>{++generation;discard();clearDraft();input.value='';detail.replaceChildren();};
  };
})();
