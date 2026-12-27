(() => {
  'use strict';
  const service='exiaor-jlceda-mcp';
  const clients={
    Json:{name:'通用 JSON',merge:'在支持 mcpServers 的客户端 JSON 配置中，只把本服务加入顶层 mcpServers 对象。'},
    Codex:{name:'Codex',merge:'在 Codex 的 config.toml 中添加独立的 TOML 表 [mcp_servers.exiaor-jlceda-mcp]。'},
    VSCode:{name:'VS Code',merge:'在 VS Code 的 mcp.json（如工作区 .vscode/mcp.json）中，把本服务加入顶层 servers 对象，保留 type 为 stdio。'}
  };
  // Keep the selection across self-checks without saving configuration.
  let selected='Json';
  function snippet(client,info) {
    const path=info?.executable;
    if (info?.name!==service || typeof path!=='string' || !/^[a-z]:[\\/].+\.exe$/i.test(path) ||
        /[\x00-\x1f\x7f\ufffd"<>|?*]|[$]\{|%[^%\\/]+%/.test(path)) return null;
    // A quoted Windows path with escaped backslashes is also a TOML basic string.
    if(client==='Codex') return '[mcp_servers.'+service+']\ncommand = '+JSON.stringify(path)+'\nargs = ["serve"]';
    const entry={command:path,args:['serve']};
    return JSON.stringify(client==='VSCode'
      ? {servers:{[service]:{type:'stdio',...entry}}}
      : {mcpServers:{[service]:entry}},null,2);
  }
  // Deliberately use only fixed, public data here. Never append hello or the
  // generated configuration, which contains the user's program path.
  function instructions(client) {
    const {name,merge}=clients[client];
    return [
      '请协助我在 Windows 上为'+name+'接入 exiaor-jlceda-mcp（stdio）。'+merge,
      '先确认我授权的操作范围。联网、执行程序、构建和修改配置都需相应授权。不要在对话中展示本机路径、身份、配置内容、凭据或备份。',
      '获准联网后参考 https://exiaor.onexs.xyz/ai-setup.md 。在 https://github.com/onexs-xsi/exiaor-jlceda-mcp 核对可信的完整提交，审阅该提交的 docs/ai-setup.md 和 scripts/setup-mcp.ps1。用 PowerShell 7.2+ 运行本地脚本，禁止直接执行远程响应。',
      '请我指定固定位置的可信 exe 和目标配置文件。独立核实程序来源和 SHA-256，不能只凭程序自报或本机计算值认定可信。如需构建，另行获准后使用 -Build -SourceCommit 和 -BuildDir，锁定完整提交并选择新目录。不要擅自安装依赖或联网下载。',
      '先只预览。向脚本传入 -Client '+client+'、-Executable、-Sha256 和 -ConfigPath，不加 -Apply。先核对 check 的真实 stdio 自检及 server.info，再核对目标、片段和前后摘要。'+
        (client==='Codex'?'已有设置的 TOML 需通过 -Python 指定可信的 Python 3.11+，否则仅生成片段供人工核对。':''),
      '保留其他配置。同名异配停止，unchanged 不写。如有 alias_warning，优先沿用原别名。仅在我明确要求保留两份时，带 -AllowAdditionalService 重新预览，并使用该次新计划。仅在我确认本次 create 或 merge 后，关闭会自动写回配置的客户端，用相同参数追加 -ExpectedConfig（本次 before_sha256）、-ExpectedPlan（本次 plan_id）和 -Apply。发生变化或失败时停止，勿自动重试。',
      '妥善保留本地回执与备份。需要回退时先用原 -ConfigPath 和 -Restore（回执中的 restore_token）预览，单独确认后才加 -Apply。',
      '由我确认客户端信任与权限。重新加载后先只调用 eda_read，参数 {"id":"server.info","args":{}}，对照 check 核实版本与 revision。unknown 表示未声明，提交标记不能替代独立摘要。不要启用自动批准或操作 EDA 工程。'
    ].join('\n\n');
  }

  window.renderSetupClient=(panel,info,{element,button,copyText})=>{
    const chooser=element('div','setup-clients'), content=element('div');
    chooser.setAttribute('role','group');
    chooser.setAttribute('aria-label','客户端配置格式');
    const choices=Object.entries(clients).map(([id,client])=>{
      const control=button(client.name,()=>{selected=id;draw();},null,'btn');
      chooser.append(control);
      return {id,control};
    });
    panel.append(chooser,content);
    function draw() {
      for(const {id,control} of choices) control.setAttribute('aria-pressed',String(selected===id));
      const client=clients[selected], config=snippet(selected,info);
      content.replaceChildren(element('p','setup-target',client.merge));
      const actions=element('div','setup-actions');
      function copy(caption,node,label,style) {
        actions.append(button(caption,()=>{
          if (node.isConnected) return copyText(node.textContent,node,label);
        },'copy',style));
      }
      if (config) {
        const view=element('pre','setup-snippet',config);
        content.append(view,element('p','tip','片段含本机完整路径，仅粘贴到可信客户端。请固定程序位置，保留其他设置，同名服务请先核对。'));
        copy('复制配置片段',view,'配置片段','btn primary');
      } else {
        content.append(element('p','tip',info?'无法确认本机程序路径，请使用不含变量的本地绝对路径。':'正在等待本机程序信息，可先查看部署说明。'));
      }
      const preview=element('details','setup-instructions'), prompt=element('pre','',instructions(selected));
      preview.append(element('summary','','查看给 AI 的说明 · '+client.name+'，不含本机路径或身份'),prompt);
      copy('复制给 AI 的部署说明',prompt,'部署说明','btn');
      content.append(actions,preview,element('p','tip','保存配置并重新加载服务后，在客户端调用 eda_read，输入 {"id":"server.info","args":{}} 核对版本与 revision。同版本也可能来自不同提交。'));
    }
    draw();
  };
})();
