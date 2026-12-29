// The native window only loads this bundled document. No HTTP listener,
// environment credentials, browser storage or desktop discovery on startup.
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const paths = {
    home:'M3 4h7v7H3zM14 4h7v4h-7zM3 15h7v5H3zM14 12h7v8h-7z',
    menu:'M4 5h16v14H4zM10 5v14',
    tools:'M4 6h4m4 0h8M4 12h10m4 0h2M4 18h2m4 0h10M8 4v4h4V4zM14 10v4h4v-4zM6 16v4h4v-4z',
    search:'M20 20l-5-5M17 10A7 7 0 1 1 3 10a7 7 0 1 1 14 0',
    clock:'M12 6v6l3.5 2M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
    mode:'M4 7h16l-4-4m4 14H4l4 4',
    file:'M6 3h8l5 5v13H5V3zM14 3v6h5M8 13h8M8 17h5',
    folder:'M2 6a2 2 0 0 1 2-2h6l2 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2zM2 10h20',
    computer:'M3 4h18v13H3zM12 17v3M8 20h8',
    chip:'M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
    board:'M3 3h18v18H3zM7 7v3l3 3h4l3-3V7M7 17h3l2-2v-2M16 17h1',
    layers:'M2 8l10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5',
    diagram:'M3 5h7v6H3zM14 14h7v6h-7zM6 11v6h8M10 8h8v6',
    plug:'M8 3v5m8-5v5M5 8h14M6 8v4a6 6 0 0 0 12 0V8M12 18v4',
    copy:'M9 9h12v12H9zM5 15H3V3h12v2',
    check:'M4 12l5 5L20 6', play:'M6 4l14 8-14 8z', close:'M6 6l12 12M18 6L6 18',
    arrow:'M4 12h16m-7-7 7 7-7 7', back:'M20 12H4m7-7-7 7 7 7',
    chevron:'M9 5l7 7-7 7',
    refresh:'M20 5v5h-5M4 19v-5h5M4 10a8 8 0 0 1 15-2l1 2M4 14l1 2a8 8 0 0 0 15-2',
    help:'M12 18v-1M9 9a3 3 0 1 1 5 2.3c-1.5 1.2-2 1.4-2 2.7M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0',
    activity:'M2 12h5l3-8 4 16 3-8h5',
    lock:'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 14v3',
    list:'M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1'
  };
  const icon = name => '<svg viewBox="0 0 24 24" class="glyph" aria-hidden="true"><path d="' +
    (Object.hasOwn(paths,name) ? paths[name] : paths.arrow) + '"/></svg>';
  const glyph = name => new DOMParser().parseFromString(icon(name),'text/html').querySelector('svg');
  const element = (tag, css, text) => {
    const el=document.createElement(tag);
    if (css) el.className=css;
    if (text!==undefined) el.textContent=text;
    return el;
  };
  const button = (caption, action, symbol, css='btn') => {
    const el=element('button',css);
    el.type='button';
    if (symbol) el.append(glyph(symbol));
    if (caption) el.append(element('span','',caption));
    el.addEventListener('click',action);
    return el;
  };
  function notify(message, kind='info') {
    const el=element('div','toast '+(kind==='error'?'error':''),message);
    const holder=$('.toasts');
    if (holder.children.length>2) holder.firstChild.remove();
    holder.append(el);
    setTimeout(()=>el.remove(),4500);
  }
  const dialog=$('#question');
  function confirm(title, message) {
    if (dialog.open) return Promise.resolve(false);
    $('#question-title').textContent=title;
    $('#details').textContent=message;
    dialog.returnValue='';
    dialog.showModal();
    $('#details').scrollTop=0;
    return new Promise(resolve=>dialog.addEventListener('close',()=>{
      $('#details').textContent='';
      resolve(dialog.returnValue==='yes');
    },{once:true}));
  }
  $('#no').onclick=()=>dialog.close('no');
  $('#yes').onclick=()=>dialog.close('yes');
  const pending=new Map();
  const tasks=window.createConsoleTasks({go,copyText,glyph,title:window.toolTitle});
  window.receiveTask=({seq,state})=>{if(pending.get(seq)?.task)tasks.progress(seq,state);};
  let seq=0, fileAnswer=null;
  const error=(code,message)=>Object.assign(new Error(message),{code});
  const unsent=(code,message)=>Object.assign(error(code,message),{notSent:true});
  function sizeError(op,request) {
    // A preview returns normalized defaults and a plan ID in addition to user data.
    const limit=op==='write'?2048:1024;
    return new TextEncoder().encode(request).length>limit*1024 ?
      '请求超过 '+(op==='write'?'2':'1')+' MiB，请缩小范围。':'';
  }
  function preflight(op,args) {
    return sizeError(op,JSON.stringify({seq:seq+1,op,args,confirmed:op==='write'}));
  }
  function call(op,args={},confirmed=false,withRaw=false) {
    return new Promise((resolve,reject)=>{
      if (!window.ipc) return reject(unsent('no_host','请从本机应用启动中控台。'));
      const id=++seq, request=JSON.stringify({seq:id,op,args,confirmed});
      const problem=sizeError(op,request);
      if (problem) return reject(unsent('message_too_large',problem));
      // Console-only reports and their payloads never enter the task ledger.
      const task=op==='read' || op==='write';
      pending.set(id,{resolve,reject,op,withRaw,task});
      if(task) tasks.start(id,op,args);
      try { window.ipc.postMessage(request); }
      catch {
        pending.delete(id);
        if(task) tasks.finish({seq:id,ok:false,error:{not_sent:true,code:'bridge_unavailable'}});
        reject(unsent('bridge_unavailable','本机请求发送失败。'));
      }
    });
  }
  window.receiveMcp=msg=>{
    const cb=pending.get(msg.seq);
    if (!cb) return;
    pending.delete(msg.seq);
    if(cb.task) tasks.finish(msg);
    if (!msg.ok) {
      const {code,message}=msg.error;
      if (msg.error.not_sent===true) {
        const reason=code==='invalid_json'?'请核对 JSON 中的重复字段、字符编码和嵌套深度。':
          code==='busy'?'本机队列已满或暂不可用。':message;
        cb.reject(unsent(code,reason));
      } else cb.reject(error(code,message));
    } else if (cb.withRaw) cb.resolve({value:msg.data,exact:msg.exact_json});
    else if (msg.exact_json!==undefined) {
      cb.reject(error('exact_result','结果含有超出界面精确表示范围的整数，请在工具目录查看完整结果。'));
    } else cb.resolve(msg.data);
  };
  window.consoleBusy=()=>notify('本机仍有操作在执行，请等结果返回后再关闭。');
  window.consoleClosing=()=>{ $('#shell').inert=true; notify('正在等待本机读取结束，随后自动关闭。'); };
  const pickPath=message=>new Promise((resolve,reject)=>{
    if (fileAnswer || !window.ipc) return resolve('');
    fileAnswer={resolve,reject};
    try { window.ipc.postMessage(message); } catch(e) {fileAnswer=null;reject(e);}
  });
  const pickFile=()=>pickPath('pick-file');
  const pickInput=ext=>['csv','xlsx'].includes(ext)
    ? pickPath('pick-input:'+ext)
    : Promise.reject(error('invalid_extension','请选择 CSV 或 XLSX 原生清单。'));
  const pickOutput=ext=>['csv','xlsx','png','svg','pdf','json','html','zip','asc','step'].includes(ext)
    ? pickPath('pick-output:'+ext)
    : Promise.reject(error('invalid_extension','请选择支持的输出文件格式。'));
  window.receiveFile=result=>{
    const answer=fileAnswer; fileAnswer=null;
    if (answer) {
      if (result===null) answer.reject(error('dialog_failed','无法显示文件选择窗口，请手动输入路径。'));
      else answer.resolve(result);
    }
  };
  let documents=null, requestId=0, selectedPath='', selectedFile=null;
  let info=null, probe=null, probing=false, failure='', stamp='';
  const context=()=>({
    project:documents?.editor.project||'', project_id:documents?.editor.project_id||'',
    window_id:documents?.editor.window_id||'', document_id:documents?.active?.id||'',
    tab_id:documents?.active_tab_id||'',
    page_id:documents?.active?.kind==='page'?documents.active.id:'',
    board_id:documents?.active_board_id||(documents?.active?.kind==='pcb'?documents.active.parent_id:
      documents?.items?.find(x=>x?.kind==='schematic' && x.id===documents.active?.parent_id)?.parent_id||''),
    schematic_id:documents?.active?.kind==='page'?documents.active.parent_id:'',
    pcb_id:documents?.active?.kind==='pcb'?documents.active.id:'', path:selectedPath,
    snapshot_id:desktop.state().phase==='ready'?desktop.state().snapshot_id:''
  });
  function disconnect(){ ++requestId; documents=null;window.ecoWorkflow?.reset(); }
  async function connect(project,projectId,windowId) {
    const ticket=++requestId;
    const selection={project,limit:100};
    if (projectId) selection.project_id=projectId;
    if (windowId) selection.window_id=windowId;
    documents=null;
    try {
      const data=await call('read',{id:'project.documents',args:selection});
      if (ticket!==requestId || data.editor?.project!==project || !data.editor.project_id ||
          (windowId && data.editor.window_id!==windowId) || (projectId && data.editor.project_id!==projectId)) throw error('target_changed','工程选择已变化，请重新连接。');
      documents=data;
      return documents;
    } catch(e) {
      const detail={
        no_matching_window:'没有找到同名的可见窗口。请检查桌面 EDA 中的完整工程名。',
        ambiguous_window:'多个窗口使用相同工程名，请在桌面工程页选择窗口。',
        cli_failed:'桌面 EDA 没有完成查询，请检查工程窗口。',
        cli_timeout:'等待桌面 EDA 响应超时，请检查工程窗口。',
        target_mismatch:'工程 ID 和当前窗口不一致，请核对目标。',
        cli_unavailable:'未找到桌面 EDA 客户端，请检查接入页中的 CLI 路径。'
      }[e.code];
      if (detail) throw error(e.code,detail);
      throw e;
    }
  }
  function syncDirectory(data,fullFirstPage) {
    if (!documents || documents.editor.project_id!==data.editor.project_id ||
        documents.editor.window_id!==data.editor.window_id || documents.editor.project!==data.editor.project) {
      throw error('target_changed','工程选择已变化，请重新连接。');
    }
    // Counts and active always describe the project. A filtered slice must
    // never be shown as the complete first page when the user comes back.
    const {editor,counts,active,active_board_id,active_tab_id}=data;
    documents=fullFirstPage ? data : {editor,counts,active,active_board_id,active_tab_id};
  }
  function invalidateDirectory(args){
    if (documents && documents.editor.project_id===args.project_id &&
        (!args.window_id || args.window_id===documents.editor.window_id)) {
      ++requestId;
      documents={editor:documents.editor,active:null,counts:documents.counts};
    }
  }
  function setFile(path,result){ selectedPath=path; selectedFile=result; }
  let screen='home', disposeSupport;
  const nav=[
    ['home','工作概览','home','工作区'],['project','桌面工程','computer'],['map','图面查看','diagram'],['files','文件工程','folder'],
    ['tools','工具目录','tools','工具与记录'],['records','操作记录','clock'],
    ['desktop','桌面连接','mode','设置'],['setup','客户端接入','plug'],
    ['support','诊断与反馈','activity']
  ];
  const workspace=$('#content');
  const cli=()=>desktop.state().mode==='cli';
  const desktop=window.createDesktopMode({call,confirm,notify,go,copyText,element,button,glyph,line,titlebar,panel,
    changed(previous,next) {
      // A different console can switch modes or release its snapshot. Never
      // reuse a document selection, edit preview or snapshot result across it.
      if (next.mode==='cli' && previous.mode==='cli' && previous.generation===next.generation && screen!=='desktop') return;
      if (previous.generation!==next.generation || previous.mode!==next.mode) {
        disconnect();
        tasks.invalidateDesktop();
        if(info) {
          info={...info,cli_path:null,cli_available:false};
          call('hello').then(data=>{info=data;status();if(screen==='setup')showDetails();}).catch(()=>{});
        }
      }
      $('nav [data-view="map"]').hidden=!cli();
      if (!workspace.firstElementChild) return;
      status();
      if (screen==='setup') showDetails();
      if (['files','setup','support'].includes(screen) ||
          (screen==='tools' && $('.toolspace[data-channel="file"]'))) return;
      if (dialog.open) dialog.close('no');
      go(screen);
    }
  });
  function go(id,initial={}) {
    if (id==='map' && !cli()) id='project';
    const entry=nav.find(x=>x[0]===id);
    if (!entry||dialog.open) return;
    if ([...pending.values()].some(p=>['write','support_clear','support_send','update_stage','update_download',
        'desktop_switch','plugin_pair','plugin_allow','plugin_cancel','plugin_disconnect'].includes(p.op))) {window.consoleBusy();return;}
    if(screen==='support' && id==='support') return;
    disposeSupport?.();
    disposeSupport=undefined;
    ++requestId;
    screen=id;
    $('nav [aria-current]')?.removeAttribute('aria-current');
    $('nav [data-view="'+id+'"]').setAttribute('aria-current','page');
    $('#place').textContent=entry[1];
    const page=element('div','page-'+id);
    workspace.replaceChildren(page);
    $('#surface').scrollTop=0;
    workspace.focus({preventScroll:true});
    const render={home,setup,desktop:desktop.renderSettings,project:cli()?window.renderProject:desktop.renderReview,
                  map:window.renderMap,files:window.renderFiles,
                  tools:window.renderTools,records:window.renderRecords,support:window.renderSupport}[id];
    const dispose=render(page,ui,initial);
    if(id==='support')disposeSupport=dispose;
  }
  const ui={call,preflight,icon,notify,confirm,go,pickFile,pickInput,pickOutput,copyText,context,connect,disconnect,
    syncDirectory,invalidateDirectory,setFile,desktop:desktop.state,documents:()=>Array.isArray(documents?.items)?documents:null};
  function mount() {
    for (const [id,title,name,group] of nav) {
      if (group) $('nav').append(element('div','nav-group',group));
      const item=button(title,()=>go(id),name,'nav-item');
      item.dataset.view=id; item.title=title; item.setAttribute('aria-label',title);
      $('nav').append(item);
    }
    const narrow=matchMedia('(max-width:1060px)');
    const compact=flag=>{
      $('#shell').classList.toggle('compact',flag);
      const label=flag?'展开导航':'折叠导航';
      $('#collapse').title=label;
      $('#collapse').setAttribute('aria-label',label);
    };
    compact(narrow.matches);
    narrow.addEventListener('change',()=>compact(narrow.matches));
    $('#collapse').append(glyph('menu'));
    $('#collapse').onclick=()=>compact(!$('#shell').classList.contains('compact'));
    $('.local-mark').append(glyph('computer'));
    $('#search').prepend(glyph('search'));
    $('#search').onclick=()=>{
      go('tools');
      $('.page-tools input[type=search],.page-tools input[placeholder]')?.focus();
    };
    $('#link-state').onclick=()=>go('setup');
    $('#about').append(glyph('help'));
    $('#about').onclick=()=>go('setup');
    document.addEventListener('keydown',evt=>{
      if (dialog.open || $('#task-window').open || !evt.ctrlKey || evt.shiftKey || evt.altKey) return;
      if (evt.key.toLowerCase()==='k') {evt.preventDefault();$('#search').click();}
      else if (evt.key.toLowerCase()==='b') {evt.preventDefault();$('#collapse').click();}
    });
  }
  function panel(caption,action) {
    const section=element('section','panel home-block');
    const bar=element('div','block-heading');
    const heading=element('h2');
    heading.append(caption);bar.append(heading);
    if (action) bar.append(action);
    section.append(bar);
    return section;
  }
  function line(label,value,style='') {
    const el=element('div','info-line');
    el.append(element('span','',label),element('b',style,value));
    return el;
  }
  function titlebar(caption,text,control) {
    const header=element('div','page-title'),copy=element('div');
    copy.append(element('h1','',caption));
    if (text) copy.append(element('p','',text));
    header.append(copy); if(control) header.append(control);
    return header;
  }
  function status() {
    const state=probing?'wait':failure?'bad':probe?'ok':'';
    const label=probing?'自检中':failure?'自检未通过':probe?'自检通过':'未检查';
    const chip=element('span','mini-status '+state);
    chip.append(element('i','signal '+state),document.createTextNode(label));
    $('#link-state').replaceChildren(element('i','signal '+state),document.createTextNode('MCP '+label));
    const box=$('[data-health]');
    if (!box) return;
    const p=panel('运行状态',chip);
    p.append(line('本机程序',info?'v'+info.version:'正在读取'),
        line('构建提交',info?.revision==='unknown'?'未声明':info?.revision||'—','mono'),
        line('传输方式',info?.transport||'—','mono'),
        line('MCP 协议',probe?.protocol||'—','mono'),
        cli()?line('桌面 CLI',documents?'V'+documents.editor.editor_version:!info?'—':info.cli_available?'已找到程序':'未找到程序',info?.cli_available?'good':''):
          line('桌面连接',(desktop.state().mode?'只读插件 · ':'')+desktop.label()),
        line('文件渠道','独立可用','good'));
    if (failure) p.append(element('p','tip',failure));
    const action=button(probing?'正在检查连接':'重新自检',check,'refresh','btn wide');
    action.disabled=probing;
    if (stamp) action.title='最近检查 '+stamp;
    p.append(action);
    box.replaceChildren(p);
  }
  async function check() {
    if (probing) return;
    probing=true; failure=''; probe=null; status();
    try {
      info=await call('hello');
      $('#build').textContent='v'+info.version+' · Windows';
      probe=await call('connection');
    } catch(e) { failure=e.message; }
    finally {
      probing=false;
      stamp=new Date().toLocaleTimeString('zh-CN',{hour12:false});
      status();
      if (screen==='setup') showDetails();
    }
  }
  // Decorative circuit motif. This never represents the user's drawing.
  function boardArt() {
    const ns='http://www.w3.org/2000/svg';
    function add(parent,tag,attrs) {
      const shape=document.createElementNS(ns,tag);
      for(const [key,value] of Object.entries(attrs)) shape.setAttribute(key,value);
      parent?.append(shape);
      return shape;
    }
    const svg=add(null,'svg',{class:'board-art',viewBox:'0 0 340 288','aria-hidden':'true'});
    const board=add(svg,'g',{transform:'matrix(.95 -.48 .91 .54 198 142)'});
    const path=(p,d,stroke,width,fill='none')=>add(p,'path',{d,stroke,'stroke-width':width,fill,'stroke-linejoin':'round'});
    const outline='M -102 -105 H 102 L 114 -93 V 90 L 99 105 H -97 L -114 88 V -93 Z';
    for (let i=8;i>=0;i-=4) {
      const layer=add(board,'g',{transform:'translate('+(-i)+' '+i+')'});
      path(layer,outline,i?'#308575':'#4daa95',1.2,i?'#103f3c':'#125046');
    }
    for(let side=0;side<4;side++) {
      const g=add(board,'g',{transform:'rotate('+(90*side)+')'});
      const hole=(x,y,r)=>add(g,'circle',{cx:x,cy:y,r,fill:'#12403b',stroke:'#71bca4','stroke-width':1.35});
      hole(-91,-88,5); hole(-91,-88,8);
      for (let n=0;n<9;n++) {
        const y=-32+n*8, end=y+(n-4)*9, step=60+((side+n)%3)*5;
        path(g,'M40 '+y+'H'+(step-5)+'L'+(step-5+Math.abs(y-end)*.62)+' '+end+' H97',
             n%3===2?'#8ad8b0':'#3f907e',n%3===2?1.7:1.1);
        hole(97,end,2.25);
        add(g,'rect',{x:39,y:y-2,width:12,height:4,rx:1,fill:'#adceb9'});
      }
      path(g,'M-50 -20H-60L-72 -32V-47L-82 -57V-78','#aeddb1',1.3);
      for(let k=0;k<3;k++) {
        const x=54+10*k;
        add(g,'rect',{x,y:-80,width:5,height:11,rx:1.25,fill:'#b5d1b6'});
        add(g,'rect',{x:x-.5,y:-77,width:6,height:5,rx:.8,fill:'#183f3a'});
      }
    }
    for(let z=0;z<7;z++) add(board,'rect',{x:-42+z,y:-42-z,width:84,height:84,rx:6,stroke:z===6?'#9dd3bc':'#092a2b','stroke-width':1,fill:z===6?'#193838':'#092b2d'});
    const die=add(board,'g',{transform:'translate(6 -6)'});
    add(die,'rect',{x:-32,y:-32,width:64,height:64,rx:3,stroke:'#47746a',fill:'none'});
    add(die,'circle',{cx:-25,cy:-25,r:2.4,fill:'#a2d6bd'});
    for(const x of [-15,0,15]) {
      path(die,'M'+x+' -13 V12','#91efc8',3);
      add(die,'circle',{cx:x,cy:-13,r:3.3,fill:'#a4f8ce'});
    }
    path(die,'M-15 12H15','#91efc8',3);
    return svg;
  }
  function hero(parent) {
    const el=element('section','hero');
    el.append(boardArt());
    const badge=element('div','status-line');
    if (!cli()) { desktop.hero(el,badge);parent.append(el);return; }
    badge.append(glyph('chip'),document.createTextNode(documents?
      ('桌面 EDA · '+(documents.editor.mode==='ONLINE'?'在线工程':documents.editor.mode==='OFFLINE'?'离线工程':documents.editor.mode)):'桌面 EDA'));
    el.append(badge);
    if (documents) {
      const {editor,active,counts}=documents;
      el.append(element('h2','',editor.project),
        element('p','',counts.boards+' 块逻辑板  ·  '+counts.pages+' 个图页  ·  '+counts.pcbs+' 个 PCB'));
      const actions=element('div','actions');
      actions.append(button('查看工程',()=>go('project'),'layers','btn primary'),
        button('切换目标',()=>{disconnect();go('project');},'refresh','btn ghost'));
      el.append(actions,element('span','hint',active?'读取时的活动文档 · '+active.name:'未识别到活动图页或 PCB'));
    } else {
      el.append(element('h2','','连接已打开的工程'),element('p','','输入完整工程名，读取当前图页与 PCB 信息。'));
      const form=element('form'),field=element('input','input');
      field.placeholder='桌面 EDA 工程名称';
      field.autocomplete='off'; field.spellcheck=false;
      field.setAttribute('aria-label','桌面 EDA 工程名称');
      field.required=true;
      const submit=button('连接工程',()=>{},'arrow','btn primary');
      submit.type='submit';
      const detail=element('div','failure');
      detail.setAttribute('role','alert');
      detail.hidden=true;
      form.append(field,submit);
      form.onsubmit=async event=>{
        event.preventDefault();
        if (submit.disabled || !field.value.trim()) return;
        submit.disabled=true;field.disabled=true;detail.hidden=true;
        submit.querySelector('span').textContent='连接中';
        try {
          await connect(field.value);
          if (el.isConnected) {go('home');notify('已核对工程身份和目录。');}
        } catch(e){
          if (e.code==="ambiguous_window" && el.isConnected) {go("project",{project:field.value,choose:true});return;}
          detail.textContent=e.message;
          detail.hidden=false;
        } finally {
          submit.disabled=false;field.disabled=false;
          submit.querySelector('span').textContent='连接工程';
        }
      };
      el.append(form,detail);
    }
    parent.append(el);
  }
  function recent(parent) {
    const section=panel('最近使用',button('操作记录',()=>go('records'),'clock','text-button'));
    parent.append(section);
    const holder=element('div');
    section.append(holder);
    call('find',{recent:true,limit:4}).then(({items})=>{
      if (!holder.isConnected) return;
      if (!items.length) {
        const empty=element('div','empty-note'),stamp=element('div','symbol');
        stamp.append(glyph('clock'));
        const copy=element('div');
        copy.append(element('b','','本次会话还没有调用工具'),element('p','','调用成功后，可以在这里重新打开工具。'));
        empty.append(stamp,copy);holder.append(empty);
      }
      if(items.length) holder.append(element('p','tip','保留工具和上次成功的操作类型。重新打开时只取当前选择，请重新核对参数。'));
      for(const item of items){
        const row=button('',()=>go('tools',{id:item.id,kind:item.kind}),null,'recent-tool');
        const label=element('span','recent-name');
        label.append(element('span','mono',item.id));
        if(item.kind) label.append(element('small','muted',window.operationLabel(item.kind)));
        row.append(glyph(item.channel==='file'?'file':item.channel==='cli'?'chip':'activity'),
          label,element('small','muted',item.tool==='eda_read'?'读取':'写入'),glyph('chevron'));
        holder.append(row);
      }
    }).catch(e=>holder.append(element('p','tip',e.message)));
  }
  function home(root) {
    const client=button('客户端接入',()=>go('setup'),'plug');
    root.append(titlebar('工作概览','',client));
    const grid=element('div','home-grid'),main=element('div','home-column'),side=element('div','home-column');
    grid.append(main,side);root.append(grid);
    hero(main);
    const quick=panel('常用操作',button('工具目录',()=>go('tools'),'tools','text-button'));
    const entries=element('div','quick-grid');
    const ready=desktop.state().phase==='ready';
    const shortcuts=!cli()?[
      ['plug','桌面连接','配对与读取授权','',()=>go('desktop')],
      ...(ready?[
        ['search','快照检索','器件、图元与网络','blue',()=>go('project',{tab:'search'})],
        ['activity','完整性评估','位号、封装和数据覆盖','purple',()=>go('project',{tab:'assess'})]
      ]:[]),
      ['folder','文件工程','独立处理 .eprj3','amber',()=>go('files')]
    ]:[
      ['chip','器件搜索','按料号与规格查找','',()=>go('tools',{id:'parts.search'})],
      ['diagram','原理图','元件、引脚和网络','blue',()=>go('tools',{id:'schematic.page'})],
      ['board','PCB 检查','板层、走线与间距','purple',()=>go('tools',{id:'pcb.audit'})],
      ['folder','文件工程','独立处理 .eprj3','amber',()=>go('files')]
    ];
    for (const [name,title,description,tone,action] of shortcuts) {
      const row=button('',action,null,'quick'),symbol=element('span','symbol '+tone);
      symbol.append(glyph(name));
      const text=element('div');
      text.append(element('b','',title),element('small','',description));
      row.append(symbol,text,glyph('chevron')); entries.append(row);
    }
    quick.append(entries);main.append(quick);
    const health=element('div');
    health.dataset.health='';
    side.append(health);
    const files=panel('文件渠道',button('打开',()=>go('files'),'folder','text-button'));
    files.append(element('p','tip',selectedFile?selectedPath:'选择已有的 .eprj3 目录工程，或从空白原理图开始。无需安装桌面 EDA。'));
    side.append(files);
    recent(main);
    status();
  }
  async function copyText(value,source,label='完整配置',onCopied) {
    const current=()=>source.isConnected && source.textContent===value;
    try {
      await navigator.clipboard.writeText(value);
    }
    catch {
      if (!current()) return;
      try {
        const preview=source.closest('details.setup-instructions');
        if (preview) preview.open=true;
        const selection=window.getSelection();
        const range=document.createRange();
        range.selectNodeContents(source);
        selection.removeAllRanges();selection.addRange(range);
        if (selection.toString()===value) {
          // A WebView without navigator.clipboard can still copy a selection
          // during the user's button click. Preserve it for manual copy on failure.
          if (typeof document.execCommand === 'function' && document.execCommand('copy')) {
            selection.removeAllRanges();
            if (onCopied) onCopied();
            else notify(label+'已复制。');
            return;
          }
          notify('剪贴板不可用，已选中'+label+'，请按 Ctrl+C 复制。');
          return;
        }
      } catch { /* 当前宿主可能同时禁用系统剪贴板和页面选区。 */ }
      notify('剪贴板不可用，请手动选中'+label+'后复制。');
      return;
    }
    if (current()) {
      if (onCopied) onCopied();
      else notify(label+'已复制。');
    }
  }
  function showDetails(){
    const box=$('[data-setup]');
    if (!box) return;
    const items=panel('接入本机客户端');
    window.renderSetupClient(items,info,{element,button,copyText});
    const block=panel('本机自检');
    block.dataset.selfCheck='';
    if (probe) {
      block.append(element('p','tip','已核对 MCP 握手、四个入口、版本和提交标记。测试进程已正常退出。'));
      for (const id of probe.entries) block.append(element('span','tag',id));
    }
    block.append(element('p','tip','自检确认本机程序可以启动，不表示其他客户端已接入。'));
    if (!cli()) block.append(element('p','tip','桌面连接 · '+desktop.label()+'。当前不检查 CLI。'));
    else if (info?.cli_path) block.append(element('p','tip','桌面 CLI · '+info.cli_path));
    else block.append(element('p','tip','非默认安装目录可设置进程环境变量 EXIAOR_JLCEDA_CLI，指向可信的客户端可执行文件。'));
    if (stamp) block.append(element('p','tip','最近自检 · '+stamp));
    const previous=box.querySelector('[data-self-check]');
    if (previous) {
      // Keep the update form and any pending staging receipt mounted.
      box.firstElementChild.replaceWith(items);
      previous.replaceWith(block);
    } else {
      const aside=element('div','home-column'),health=element('div');
      health.dataset.health='';aside.append(health,block);
      if (window.renderUpdate) {
        const updates=panel('版本与升级');
        window.renderUpdate(updates,()=>info,{element,button,call,confirm,notify});
        aside.append(updates);
      }
      box.append(items,aside);
    }
    status();
  }
  function setup(root) {
    root.append(titlebar('客户端接入','选择客户端后复制配置或部署说明。此页不联网，也不读写客户端配置。',
      button('诊断与反馈',()=>go('support'),'activity')));
    const box=element('div','setup');box.dataset.setup='';
    root.append(box);showDetails();
  }
  // Poll only local state, never the editor. Avoid joining the worker queue
  // while it is busy with a tool, a confirmation, or shutdown.
  async function syncMode(){
    if (!document.hidden && !pending.size && !dialog.open && !$('#shell').inert) await desktop.refresh();
  }
  mount();
  $('nav [data-view="map"]').hidden=true;
  desktop.refresh().then(()=>{
    if (!workspace.firstElementChild) go('home');
    check();
    window.addEventListener('focus',syncMode);
    const watch=async()=>{
      await syncMode();
      setTimeout(watch,desktop.state().phase==='pairing'?1200:4500);
    };
    setTimeout(watch,1200);
  });
})();
