'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createDom,named,cls,findAll}=require('./test_dom.cjs');
const script=readFileSync(require.resolve('./setup.js'),'utf8');
const name='exiaor-jlceda-mcp', executable="D:"+ "\\示例 目录\\Lab's (1)\\MCP.exe";
const info={name,executable,cli_path:'private-cli',version:'private-version'};

function page(initial=info,complete=done=>done()) {
  const {window,root}=createDom(script+'\nwindow.testDocument=document;','setup.js');
  const doc=window.testDocument;
  const element=(tag,css,text)=>{
    const node=new root.constructor(tag);
    if (css) node.className=css;
    if (text!==undefined) node.textContent=text;
    if (tag==='input') {
      node.focus=()=>{doc.activeElement=node;};
      node.setSelectionRange=(start,end,direction)=>{
        node.selectionStart=start;node.selectionEnd=end;node.selectionDirection=direction;
      };
    }
    return node;
  };
  const button=(caption,action,symbol,css)=>{
    const node=element('button',css,caption);
    node.addEventListener('click',action);
    return node;
  };
  const copies=[];
  const copyText=(value,source,label,onCopied)=>{
    assert.ok(root.contains(source));
    assert.equal(source.textContent,value);
    copies.push(value);
    complete(onCopied);
  };
  function render(data) {
    root.replaceChildren();
    window.renderSetupClient(root,data,{element,button,copyText});
  }
  render(initial);
  const key=()=>cls(root,'setup-key-input');
  const edit=async value=>{key().value=value;await key().fire('input');};
  return {root,copies,render,key,edit,doc,click:label=>named(root,label).fire()};
}

test('copy success stays beside the controls and clears on edits or a client change',async()=>{
  const {root,click,edit}=page();
  const status=()=>cls(root,'setup-copy-status');
  assert.equal(status().attributes.get('aria-live'),'polite');
  await click('复制配置片段');
  assert.equal(status().textContent,'配置片段已复制。');
  await click('复制给 AI 的部署说明');
  assert.equal(status().textContent,'部署说明已复制。');
  assert.equal(status().children.length,1);
  await edit('eda-review');
  assert.equal(status().textContent,'');
  await click('复制配置片段');
  await click('恢复默认');
  assert.equal(status().textContent,'');
  await click('复制配置片段');
  await click('VS Code');
  assert.equal(status().textContent,'');
});

test('only the latest completed copy can confirm success for the active draft',async()=>{
  const pending=[];
  const {root,click,edit}=page(info,done=>pending.push(done));
  const message=()=>cls(root,'setup-copy-status').textContent;
  await click('复制给 AI 的部署说明');
  assert.equal(message(),'');
  await edit('eda-review');
  pending.shift()();
  assert.equal(message(),'');
  await click('复制配置片段');
  await click('复制给 AI 的部署说明');
  pending.pop()();
  pending.shift()();
  assert.equal(message(),'部署说明已复制。');
  await click('复制配置片段');
  assert.equal(message(),'');
  await click('Codex');
  pending.shift()();
  assert.equal(message(),'');
});

test('copy only the selected service configuration, with a literal command and one argument',async()=>{
  const {root,copies,click,render}=page();
  const entry={command:executable,args:['serve']};
  await click('复制配置片段');
  assert.deepEqual(JSON.parse(copies.pop()),{mcpServers:{[name]:entry}});
  const stale=named(root,'复制配置片段');
  await click('VS Code');
  assert.equal(stale.isConnected,false);
  render(info); // A self-check refresh must preserve the selected client.
  assert.equal(named(root,'VS Code').attributes.get('aria-pressed'),'true');
  assert.match(cls(root,'setup-target').textContent,/\.vscode\/mcp\.json/);
  await click('复制配置片段');
  assert.deepEqual(JSON.parse(copies.pop()),{servers:{[name]:{type:'stdio',...entry}}});
  await click('Codex');
  await click('复制配置片段');
  assert.equal(copies.pop(),"[mcp_servers.exiaor-jlceda-mcp]\ncommand = \"D:"+"\\\\示例 目录\\\\Lab's (1)\\\\MCP.exe\"\nargs = [\"serve\"]");
  assert.equal(copies.length,0);
});

test('deployment instructions contain the selected mode and no local data or executable links',async()=>{
  const {root,copies,click}=page();
  for(const [label,mode] of [['Codex','Codex'],['通用 JSON','Json'],['VS Code','VSCode']]) {
    await click(label);
    assert.equal(copies.length,0);
    await click('复制给 AI 的部署说明');
    const prompt=copies.pop();
    assert.equal(prompt,cls(root,'setup-deployment-text').textContent);
    assert.deepEqual(prompt.match(/-Client \w+/g),['-Client '+mode]);
    for(const step of ['https://exiaor.onexs.xyz/ai-setup.md','https://github.com/onexs-xsi/exiaor-jlceda-mcp',
      'scripts/setup-mcp.ps1','-Sha256','-ExpectedConfig','-ExpectedPlan','-Restore','check','server.info','revision','desktop','-WithDesktop','alias_warning','-AllowAdditionalService']) {
      assert.ok(prompt.includes(step),step);
    }
    assert.doesNotMatch(prompt,/示例|private-|D:|Lab's/);
    assert.equal(findAll(root,node=>node.localName==='a').length,0);
  }
});

test('missing or ambiguous executable paths never produce a copyable command',async()=>{
  const {root,copies,click,render}=page(null);
  for(const data of [null,{...info,executable:'relative.exe'},{...info,executable:'C:'+'\\%TEMP%\\test.exe'}]) {
    render(data);
    assert.equal(findAll(root,node=>node.textContent==='复制配置片段').length,0);
    await click('复制给 AI 的部署说明');
    assert.ok(copies.pop().includes('server.info'));
  }
});

test('one case-sensitive client key edits all three snippets and never changes the public prompt',async()=>{
  const {root,copies,click,edit,render}=page();
  const entry={command:executable,args:['serve']}, key='4-Private_Draft_7';
  const instructions=new Map();
  for(const label of ['通用 JSON','VS Code','Codex']) {
    await click(label);
    await click('复制给 AI 的部署说明');
    instructions.set(label,copies.pop());
  }
  await edit(key);
  for(const label of ['通用 JSON','VS Code','Codex']) {
    await click(label);
    assert.equal(cls(root,'setup-key-input').value,key);
    assert.equal(copies.length,0);
    await click('复制配置片段');
    const text=copies.pop();
    if (label==='Codex') {
      assert.equal(text,'[mcp_servers.'+key+']\ncommand = '+JSON.stringify(executable)+'\nargs = ["serve"]');
    } else {
      assert.deepEqual(JSON.parse(text),label==='VS Code'
        ? {servers:{[key]:{type:'stdio',...entry}}}
        : {mcpServers:{[key]:entry}});
    }
    await click('复制给 AI 的部署说明');
    const prompt=copies.pop();
    assert.equal(prompt,instructions.get(label));
    assert.match(prompt,/-ServiceName/);
    assert.doesNotMatch(prompt,/4-Private|PRIVATE|示例|D:|private-|Lab's/);
    assert.ok(!prompt.includes('-ServiceName '+key));
    if (label==='Codex') {
      assert.match(prompt,/原文.*unchanged/);
      assert.match(prompt,/仅有整行注释|只有整行注释/);
      assert.match(prompt,/无需 Python/);
      assert.match(prompt,/改动.*-Python.*3\.11/);
    } else {
      assert.ok(!prompt.includes('-Python'));
    }
  }
  render({...info,name:key}); // A client alias can never authenticate the executable.
  assert.equal(findAll(root,n=>n.textContent==='复制配置片段').length,0);
  await click('复制给 AI 的部署说明');
  assert.equal(copies.pop(),instructions.get('Codex'));
  const moved='E:'+'\\New\\MCP.exe';
  render({...info,executable:moved});
  assert.equal(cls(root,'setup-key-input').value,key);
  await click('复制配置片段');
  assert.equal(copies.pop(),'[mcp_servers.'+key+']\ncommand = '+JSON.stringify(moved)+'\nargs = ["serve"]');
  await click('恢复默认');
  assert.equal(cls(root,'setup-key-input').value,name);
  await click('复制配置片段');
  assert.ok(copies.pop().startsWith('[mcp_servers.'+name+']\n'));
  assert.equal(page().key().value,name);
});

test('invalid client keys clear the live command and block stale or injected copies',async()=>{
  const {root,copies,click,edit,render,key}=page();
  for(const value of ['', ' ', ' leading','trailing ', '-a','_a','a b','a.b','a/b','a\\b',
    'a'.repeat(33),'_','中文','９abc','a\n','a\t','a]#','a"+x','%USER%','__proto__',
    'constructor','PROTOTYPE','tOsTrInG','toLocaleString','valueOf','HasOwnProperty',
    'isPrototypeOf','PROPERTYISENUMERABLE']) {
    await edit(value);
    assert.equal(key().value,value);
    assert.equal(key().attributes.get('aria-invalid'),'true');
    assert.ok(cls(root,'setup-key-help').textContent);
    assert.equal(cls(root,'setup-snippet').textContent,'');
    assert.equal(named(root,'复制配置片段').disabled,true);
    assert.equal(copies.length,0);
  }
  await click('Codex');
  render(info);
  assert.equal(named(root,'复制配置片段').disabled,true);
  assert.equal(key().value,'PROPERTYISENUMERABLE');
  await click('复制给 AI 的部署说明');
  const publicText=copies.pop();
  assert.doesNotMatch(publicText,/PROPERTYISENUMERABLE|private-|示例/);
  for(const value of ['9','Z','a'.repeat(32),'Keep-This_1','prototype-extra']) {
    await edit(value);
    assert.equal(named(root,'复制配置片段').disabled,false);
    assert.equal(key().attributes.get('aria-invalid'),'false');
    await click('复制配置片段');
    assert.ok(copies.pop().startsWith('[mcp_servers.'+value+']\n'));
  }
  key().value='unannounced invalid';
  await click('复制配置片段');
  assert.equal(copies.length,0);
  assert.equal(named(root,'复制配置片段').disabled,true);
  await click('恢复默认');
  assert.equal(key().value,name);
  assert.equal(named(root,'复制配置片段').disabled,false);
});

test('a self-check preserves draft and selection without taking focus back from another control',async()=>{
  const {root,copies,render,edit,key,doc}=page(null);
  await edit('Review_03');
  const old=key();
  old.focus();
  old.setSelectionRange(1,6,'backward');
  render(info);
  await Promise.resolve();
  assert.notEqual(key(),old);
  assert.equal(doc.activeElement,key());
  assert.equal(key().value,'Review_03');
  assert.deepEqual([key().selectionStart,key().selectionEnd,key().selectionDirection],[1,6,'backward']);
  await edit('Review_04');
  assert.equal(doc.activeElement,key());
  render(info);
  const other=named(root,'Codex');
  doc.activeElement=other;
  await Promise.resolve();
  assert.equal(doc.activeElement,other);
  assert.equal(key().value,'Review_04');
  assert.equal(copies.length,0);
});

test('all three clients get only the selected read-only diagnostic with manual path prompts',async()=>{
  const {root,copies,edit,click,render}=page({...info,executable:executable.replace('(1)','$([math]::PI)')});
  const privateKey='X9-Local_Review';
  await edit(privateKey);
  for(const [name,mode] of [['通用 JSON','Json'],['Codex','Codex'],['VS Code','VSCode']]) {
    await click(name);
    const code=cls(root,'setup-diagnostic-command');
    assert.ok(cls(root,'setup-diagnostic').textContent.includes('只读检查 '+name));
    assert.equal(copies.length,0);
    await click('复制只读诊断命令');
    const cmd=copies.pop();
    assert.equal(cmd,code.textContent);
    assert.deepEqual(cmd.match(/-Client \w+/g),['-Client '+mode]);
    assert.ok(cmd.includes("pwsh -NoProfile -File '.\\scripts\\setup-mcp.ps1' -CheckConfig"));
    assert.ok(cmd.includes("'-ServiceName', '"+privateKey+"'"));
    assert.ok(cmd.includes("'-Executable', $program, '-ConfigPath', $file"));
    assert.equal(cmd.match(/Read-Host/g).length,mode==='Codex'?3:2);
    assert.equal(cmd.includes("'-Python'"),mode==='Codex');
    assert.equal(cmd.includes("config.toml"),mode==='Codex');
    assert.equal(cmd.includes("mcp.json"),mode==='VSCode');
    assert.equal(cls(root,'setup-diagnostic').textContent.includes('blocked_tools'),mode==='Codex');
    assert.doesNotMatch(cmd,/private-|[A-Za-z]:[\\/]|PI|Lab's|%USER|https?:|-Apply|-AllowAdditionalService|-ExpectedPlan|-Restore|-Build|-Sha256|Invoke-Expression/);
    assert.match(cls(root,'setup-diagnostic-status').textContent,/诊断命令已复制/);
    await click('复制给 AI 的部署说明');
    const publicText=copies.pop();
    assert.ok(publicText.includes('-CheckConfig'));
    assert.doesNotMatch(publicText,/X9-Local|Lab's|private-|PI|Read-Host/);
    assert.equal(cls(root,'setup-diagnostic-status').textContent,'');
  }
  render(null);
  await click('复制只读诊断命令');
  assert.ok(copies.pop().includes('Read-Host'));
});

test('diagnostic key follows edits and reset, refusing stale or unsafe text without leaking an old success',async()=>{
  const pending=[];
  const {root,edit,click,key,copies}=page(info,done=>pending.push(done));
  const code=()=>cls(root,'setup-diagnostic-command');
  const msg=()=>cls(root,'setup-diagnostic-status').textContent;
  const control=()=>named(root,'复制只读诊断命令');
  await edit('Original_17');
  await click('复制只读诊断命令');
  assert.match(copies.pop(),/'Original_17'/);
  await edit("x';Invoke-Expression $x;");
  pending.shift()();
  assert.equal(msg(),'');
  assert.equal(code().textContent,'');
  assert.ok(control().disabled);
  await click('恢复默认');
  assert.equal(code().textContent.includes("'"+name+"'"),true);
  key().value='Pasted';
  await click('复制只读诊断命令');
  assert.equal(copies.length,0);
  assert.match(code().textContent,/'Pasted'/);
  const old=control();
  await click('复制只读诊断命令');
  assert.match(copies.pop(),/'Pasted'/);
  await click('Codex');
  pending.shift()();
  assert.equal(old.isConnected,false);
  assert.equal(msg(),'');
  assert.equal(copies.length,0);
});

test('diagnostic preview remains open across self-check refresh and format switches',async()=>{
  const {root,render,click,edit}=page();
  const section=()=>cls(root,'setup-diagnostic');
  assert.equal(section().open,false);
  section().open=true;
  await section().fire('toggle');
  await edit('Route_7');
  await click('VS Code');
  assert.equal(section().open,true);
  render(info);
  assert.equal(section().open,true);
  assert.match(cls(root,'setup-diagnostic-command').textContent,/'Route_7'/);
});
