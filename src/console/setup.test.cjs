'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createDom,named,cls,findAll}=require('./test_dom.cjs');
const script=readFileSync(require.resolve('./setup.js'),'utf8');
const name='exiaor-jlceda-mcp', executable="D:"+ "\\示例 目录\\Lab's (1)\\MCP.exe";
const info={name,executable,cli_path:'private-cli',version:'private-version'};

function page(initial=info) {
  const {window,root}=createDom(script,'setup.js');
  const element=(tag,css,text)=>{
    const node=new root.constructor(tag);
    if (css) node.className=css;
    if (text!==undefined) node.textContent=text;
    return node;
  };
  const button=(caption,action,symbol,css)=>{
    const node=element('button',css,caption);
    node.addEventListener('click',action);
    return node;
  };
  const copies=[];
  const copyText=(value,source)=>{
    assert.ok(root.contains(source));
    assert.equal(source.textContent,value);
    copies.push(value);
  };
  function render(data) {
    root.replaceChildren();
    window.renderSetupClient(root,data,{element,button,copyText});
  }
  render(initial);
  return {root,copies,render,click:label=>named(root,label).fire()};
}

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
    assert.equal(prompt,cls(root,'setup-instructions').children[1].textContent);
    assert.deepEqual(prompt.match(/-Client \w+/g),['-Client '+mode]);
    for(const step of ['https://exiaor.onexs.xyz/ai-setup.md','https://github.com/onexs-xsi/exiaor-jlceda-mcp',
      'scripts/setup-mcp.ps1','-Sha256','-ExpectedConfig','-ExpectedPlan','-Restore','check','server.info','revision','alias_warning','-AllowAdditionalService']) {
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
