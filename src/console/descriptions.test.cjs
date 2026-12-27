'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { describeTool } = require('./descriptions.js');

// 直接读取注册表里的工具标识、渠道和原说明，不通过界面标题反推工具范围。
const registry = readFileSync(join(__dirname, '..', 'catalog.rs'), 'utf8');
const entries = Array.from(registry.matchAll(/entry::<[^>]+>\(\s*"([^"]+)",\s*Channel::(\w+),\s*"([^"]+)"/g),
  ([, id, channel, summary]) => ({ id, channel, summary }));

test('每个已注册动作都有独立中文简述', () => {
  for (const id of ['server.info','project.documents','project.structure_preview','project.structure_apply'])
    assert.ok(entries.some(e=>e.id===id),id);
  assert.equal(entries.length, (registry.match(/entry::</g) || []).length);
  assert.equal(new Set(entries.map(e => e.id)).size, entries.length);
  for (const { id, summary } of entries) {
    const text = describeTool(id);
    assert.match(text, /\p{Script=Han}/u, id);
    assert.notEqual(text, summary, id);
    assert.doesNotMatch(text, /[\r\n<>]/, id);
  }
});

test('只匹配实际标识，不把未知对象、原型属性或相近字串当作工具', () => {
  for (const id of ['file.unknown', 'file.review ', 'PCB.drc', 'toString', '__proto__', 'constructor',
    null, undefined, ['file.review'], { toString() { throw new Error(); } }]) {
    assert.equal(describeTool(id), null);
  }
});

test('各项预览说明计划和副作用，文件执行另写新目录', () => {
  const plans = entries.filter(e => e.id.endsWith('preview'));
  assert.ok(plans.some(e=>e.id==='project.structure_preview'));
  assert.match(describeTool('project.structure_apply'),/备份活动图纸.*默认文档.*切换标签.*不主动保存/);
  for (const { id, channel, summary } of plans) {
    assert.match(summary, /^Preview /, id);
    const text = describeTool(id);
    assert.match(text, /仅预览.*十分钟计划/, id);
    assert.match(text, channel === 'File' ? /不写文件/ : /不修改|不保存/, id);
  }
  for (const id of ['file.apply', 'file.create', 'file.design', 'file.wiring', 'file.board_apply','file.batch_apply','file.board_batch_apply']) {
    assert.match(describeTool(id), /预览计划.*新目录.*写入.*回读/, id);
  }
  for (const id of ['file.apply', 'file.wiring', 'file.board_apply','file.batch_apply','file.board_batch_apply']) {
    assert.match(describeTool(id), /源工程不变.*不完整/, id);
  }
});

test('中英文执行摘要都指出空网络变更和工程目录残留', () => {
  const summary = id => entries.find(entry => entry.id === id).summary;
  assert.match(summary('pcb.apply'), /initialize.*remove.*empty net.*rule selector/);
  assert.match(describeTool('pcb.apply'), /初始化空网络.*默认规则选择器.*移除/);
  assert.match(summary('file.design'), /interrupted.*incomplete directory/);
  assert.match(describeTool('file.design'), /中断.*新目录.*不完整/);
});

test('桌面保存、本机取消和直接导出的影响范围不同', () => {
  for (const id of ['schematic.apply', 'pcb.apply']) {
    assert.match(describeTool(id), /备份.*全部待保存修改.*回执/);
  }
  assert.match(describeTool('project.page_apply'), /留下新页.*不会保存原图页/);
  assert.match(describeTool('operation.cancel'), /本机取消回执.*不能中止.*撤销.*文件操作/);
  assert.match(describeTool('pcb.export'),/PCB 物料表.*测试点清单.*CSV 或 XLSX.*10 MiB.*5 MiB.*无损压缩/);
  for (const id of ['schematic.export', 'pcb.export', 'file.export']) {
    assert.match(describeTool(id), /写入.*新文件.*回读/, id);
    assert.doesNotMatch(describeTool(id), /计划/, id);
  }
});

test('区分检测、几何证据和编辑器结果，不承诺连接、制造或装配通过', () => {
  assert.match(describeTool('schematic.drc'), /原生.*顶层分组/);
  assert.match(describeTool('pcb.drc'), /刷新.*上次结果.*不能判定通过/);
  assert.match(describeTool('pcb.audit'), /不含.*不能替代 DRC/);
  assert.match(describeTool('file.connections'), /同页.*10 mil.*不验证电气/);
  assert.match(describeTool('file.compare_library'), /不加载模型或检查装配/);
  assert.match(describeTool('parts.search'), /可能联网.*不读取个人库/);
});
