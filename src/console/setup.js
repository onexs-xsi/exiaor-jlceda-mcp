(() => {
  'use strict';
  const service='exiaor-jlceda-mcp';
  const clients={
    Json:{name:'通用 JSON',merge:'在支持 mcpServers 的客户端 JSON 配置中，只把本服务加入顶层 mcpServers 对象。'},
    Codex:{name:'Codex',merge:'在 Codex 的 config.toml 中，为这个服务添加一个独立的 mcp_servers 表。'},
    VSCode:{name:'VS Code',merge:'在 VS Code 的 mcp.json（如工作区 .vscode/mcp.json）中，把本服务加入顶层 servers 对象，保留 type 为 stdio。'}
  };
  // Keep the draft in this window only. The client key never identifies
  // the executable and is never supplied to the public instructions.
  let selected='Json', draft=service, showReview=false;
  const reserved=new Set(['constructor','prototype','toString','toLocaleString','valueOf',
    'hasOwnProperty','isPrototypeOf','propertyIsEnumerable'].map(word=>word.toLowerCase()));
  function keyError(key) {
    if (!/^[A-Za-z0-9]/.test(key) || key.length>32 || /[^A-Za-z0-9_-]/.test(key))
      return '请用 1 至 32 个 ASCII 字母、数字、下划线或连字符，首位须为字母或数字。';
    if (reserved.has(key.toLowerCase())) return '这是对象原型的保留字，请换一个配置键。';
    return '';
  }
  function programPath(info) {
    const path=info?.executable;
    if (info?.name!==service || typeof path!=='string' || !/^[a-z]:[\\/].+\.exe$/i.test(path) ||
        /[\x00-\x1f\x7f\ufffd"<>|?*]|[$]\{|%[^%\\/]+%/.test(path)) return null;
    return path;
  }
  function snippet(client,path,key) {
    // A quoted Windows path with escaped backslashes is also a TOML basic string.
    if(client==='Codex') return '[mcp_servers.'+key+']\ncommand = '+JSON.stringify(path)+'\nargs = ["serve"]';
    const entry={command:path,args:['serve']};
    return JSON.stringify(client==='VSCode'
      ? {servers:{[key]:{type:'stdio',...entry}}}
      : {mcpServers:{[key]:entry}},null,2);
  }
  // Deliberately use only fixed, public data here. Never append hello or the
  // generated configuration, which contains the user's program path.
  function instructions(client) {
    const {name,merge}=clients[client];
    return [
      '请协助我在 Windows 上为'+name+'接入 exiaor-jlceda-mcp（stdio）。'+merge,
      '先确认我授权的操作范围。联网、执行程序、构建和修改配置都需相应授权。不要在对话中展示本机路径、身份、配置内容、凭据或备份。',
      '获准联网后参考 https://exiaor.onexs.xyz/ai-setup.md 。在 https://github.com/onexs-xsi/exiaor-jlceda-mcp 核对可信的完整提交，审阅该提交的 docs/ai-setup.md 和 scripts/setup-mcp.ps1。用 PowerShell 7.2+ 运行本地脚本，禁止直接执行远程响应。',
      '请我指定固定位置的可信 exe 和目标配置文件。独立核实程序来源和 SHA-256，不能只凭程序自报或本机计算值认定可信。如需构建，另行获准后使用 -Build -SourceCommit 和 -BuildDir，锁定完整提交并选择新目录。默认包含终端与 MCP，需要中控台时加 -WithDesktop。不要擅自安装依赖或联网下载。',
      '若我另行要求检查离线升级，按 docs/offline-update.md 使用客户端当前可信程序的绝对路径核对。当前程序不支持 update status 时停止，不运行候选程序代查。暂存、切换与改配置需分别确认。',
      '默认沿用脚本中的服务配置键。只有我明确指定了其他键时，才用 -ServiceName 传入该键，保留大小写。这个键仅用于客户端配置，更换后须重新预览。不要在对话里展示自定义键。',
      '先只预览。向脚本传入 -Client '+client+'、-Executable、-Sha256 和 -ConfigPath，不加 -Apply。先核对 check 的真实 stdio 自检及 server.info，再核对目标、服务键、片段和前后摘要。'+
        (client==='Codex'?'新建 Codex 配置、空白文件或只有整行注释时无需 Python。同一服务键与程序路径下，配置仍是脚本生成的原文（可保留原有空白和整行注释前缀）时，也可直接识别为 unchanged。已有其他设置或片段改动过时，需用 -Python 指定可信的 Python 3.11+。没有解释器时仅生成片段供人工核对。':''),
      '保留其他配置。同名异配停止，unchanged 不写。如有 alias_warning，优先沿用原别名。仅在我明确要求保留两份时，带 -AllowAdditionalService 重新预览，并使用该次新计划。仅在我确认本次 create 或 merge 后，关闭会自动写回配置的客户端，用相同参数追加 -ExpectedConfig（本次 before_sha256）、-ExpectedPlan（本次 plan_id）和 -Apply。发生变化或失败时停止，勿自动重试。',
      '妥善保留本地回执与备份。需要回退时先用原 -ConfigPath 和 -Restore（回执中的 restore_token）预览，单独确认后才加 -Apply。',
      '接入后若连不上，先征得只读诊断授权。仅对我指定的配置和服务键运行 -CheckConfig，核对静态项。只反馈问题类型，不发送本机配置或路径。保留我设定的工具限制，运行和授权分别核对。',
      '由我确认客户端信任与权限。重新加载后先只调用 eda_read，参数 {"id":"server.info","args":{}}，对照 check 核实版本、revision 和 desktop。unknown 表示未声明，提交标记不能替代独立摘要。不要启用自动批准或操作 EDA 工程。'
    ].join('\n\n');
  }

  // Do not turn a self-reported executable path into PowerShell source.
  // The only variable literal besides a fixed client mode is the checked key.
  function reviewCommand(client,key) {
    const target={Json:'客户端 JSON 文件',VSCode:'客户端 mcp.json',Codex:'客户端 config.toml'}[client];
    const command=[
      '& {',
      "    $program = Read-Host '预期使用的可信 exe 绝对路径'",
      "    $file = Read-Host '"+target+" 的绝对路径'",
      "    $options = @('-Executable', $program, '-ConfigPath', $file)",
      "    $options += @('-ServiceName', '"+key+"')"
    ];
    if (client==='Codex') command.push(
      "    $python = Read-Host '可信 Python 3.11+ 的 python.exe 绝对路径（可选）'",
      "    if ($python) { $options += @('-Python', $python) }"
    );
    command.push("    pwsh -NoProfile -File '.\\scripts\\setup-mcp.ps1' -CheckConfig -Client "+client+" @options",'}');
    return command.join('\n');
  }

  window.renderSetupClient=(panel,info,{element,button,copyText})=>{
    // showDetails replaces the entire panel after a self-check. Restore
    // the caret only if this input owned focus and the new panel is active.
    const old=document.activeElement;
    const caret=old?.id==='setup-service-key' ? [old.selectionStart,old.selectionEnd,old.selectionDirection] : null;
    if (caret) draft=old.value;
    const chooser=element('div','setup-clients'), content=element('div'), path=programPath(info);
    chooser.setAttribute('role','group');
    chooser.setAttribute('aria-label','客户端配置格式');
    const choices=Object.entries(clients).map(([id,client])=>{
      const control=button(client.name,()=>{selected=id;draw();},null,'btn');
      chooser.append(control);
      return {id,control};
    });
    const row=element('div','setup-key'), label=element('label','label','服务配置键');
    const field=element('input','input mono setup-key-input'), note=element('p','setup-key-help');
    field.id='setup-service-key'; label.htmlFor=field.id;
    field.type='text'; field.value=draft; field.spellcheck=false;
    field.setAttribute('autocomplete','off');
    field.setAttribute('autocapitalize','off');
    field.setAttribute('autocorrect','off');
    note.id='setup-key-help'; note.setAttribute('aria-live','polite');
    field.setAttribute('aria-describedby',note.id);
    let update;
    const reset=button('恢复默认',()=>{field.value=service;update();field.focus();},null,'text-button');
    row.append(label,field,reset);
    panel.append(chooser,row,note,content);
    field.addEventListener('input',()=>{if (field.isConnected) update();});

    function draw() {
      for (const {id,control} of choices) control.setAttribute('aria-pressed',String(selected===id));
      const client=clients[selected];
      content.replaceChildren(element('p','setup-target',client.merge));
      const actions=element('div','setup-actions'), view=element('pre','setup-snippet');
      const status=element('div','status-line setup-copy-status');
      status.setAttribute('role','status');
      status.setAttribute('aria-live','polite');
      const review=element('details','setup-instructions setup-diagnostic');
      const command=element('pre','setup-diagnostic-command');
      const feedback=element('div','status-line setup-diagnostic-status');
      feedback.setAttribute('role','status');
      feedback.setAttribute('aria-live','polite');
      let attempt=0;
      function clearCopy(){
        status.replaceChildren();
        feedback.replaceChildren();
        return ++attempt;
      }
      function copy(node,label,output=status){
        const id=clearCopy();
        return copyText(node.textContent,node,label,()=>{
          if (output.isConnected && attempt===id)
            output.replaceChildren(element('span','mini-status ok',label+'已复制。'));
        });
      }
      const copyConfig=button('复制配置片段',()=>{
        if (!view.isConnected) return;
        // A pending paste or autofill must never copy the previous preview.
        if (field.value!==draft) {update();return;}
        if (!copyConfig.disabled) return copy(view,'配置片段');
      },'copy','btn primary');
      const inspect=button('复制只读诊断命令',()=>{
        if (!command.isConnected) return;
        if (field.value!==draft) {update();return;}
        if (!inspect.disabled) return copy(command,'诊断命令',feedback);
      },'copy','btn');
      update=()=>{
        clearCopy();
        draft=field.value;
        const issue=keyError(draft);
        field.setAttribute('aria-invalid',String(!!issue));
        note.textContent=issue || '仅用作客户端的配置键，保留大小写。本页不保存这个键。';
        note.className='setup-key-help'+(issue?' bad':'');
        reset.disabled=draft===service;
        const text=path && !issue ? snippet(selected,path,draft) : '';
        view.textContent=text;
        view.hidden=!text;
        copyConfig.disabled=!text;
        command.textContent=issue?'':reviewCommand(selected,draft);
        command.hidden=inspect.disabled=!!issue;
      };
      update();
      if (path) {
        content.append(view,element('p','tip','片段含本机完整路径，仅粘贴到可信客户端。请固定程序位置，保留其他设置，同名服务先核对。'));
        actions.append(copyConfig);
      } else {
        content.append(element('p','tip',info?'无法确认本机程序路径，请使用不含变量的本地绝对路径。':'正在等待本机程序信息，可先查看部署说明。'));
      }
      const preview=element('details','setup-instructions'), prompt=element('pre','setup-deployment-text',instructions(selected));
      preview.append(element('summary','','查看给 AI 的说明 · '+client.name+'，不含本机路径或身份'),prompt);
      actions.append(button('复制给 AI 的部署说明',()=>{
        if (prompt.isConnected) return copy(prompt,'部署说明');
      },'copy','btn'));
      content.append(actions,status,preview,element('p','tip','保存配置并重新加载服务后，在客户端调用 eda_read，输入 {"id":"server.info","args":{}} 核对版本、revision 和 desktop。本程序含中控台，desktop 应为 true。'));
      const target={
        Json:'选择含 mcpServers 的通用 JSON 配置。检查 enabled 和 disabled 时，还需确认客户端是否支持这两个开关。',
        VSCode:'选择正在使用的 mcp.json，核对工作区或用户范围、servers 和 stdio。客户端信任状态须在 VS Code 中确认。',
        Codex:'选择生效的 config.toml。含其他设置时需提供可信 Python 3.11+，仅含空白、整行注释或脚本生成的原样片段可留空。'
      }[selected];
      review.append(element('summary','','连不上服务？只读检查 '+client.name+' 配置'),
        element('p','tip',target),
        element('p','tip','先确认上方的服务配置键。复制后在可信仓库根目录用 PowerShell 7.2+ 运行，按提示输入预期 exe 和配置文件路径。此处只复制命令与服务键，当前程序路径请与可信来源独立核对。'),
        inspect,feedback,command,
        element('p','tip','退出码 0（match）表示静态项一致，仍要确认客户端加载范围、程序运行及工具权限。3（attention）请看 issues；1 请核对文件格式、路径和读取权限。'),
        element('p','tip','command_mismatch 请核对程序是否移动。args_mismatch 请确认只有 serve 参数。disabled_setting 请检查服务开关。'+
          (selected==='Codex'?'blocked_tools 列出受工具清单限制的入口，保留有意设置的限制。':'')));
      review.open=showReview;
      review.addEventListener('toggle',()=>{if (review.isConnected) showReview=review.open;});
      content.append(review);
    }
    draw();
    if (caret) Promise.resolve().then(()=>{
      const active=document.activeElement;
      if (!field.isConnected || (active && active!==document.body && active!==old && active!==field)) return;
      field.focus({preventScroll:true});
      field.setSelectionRange(...caret);
    });
  };
})();
