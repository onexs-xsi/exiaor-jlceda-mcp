'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { describeField } = require('./fields.js');
const tip = (id, path, kind, info = {}) => describeField(id, path.split('.'), info, kind);

test('unknown tools, unrecognized paths and unrelated actions use the original schema', () => {
  for (const [tool, path, kind] of [
    ['file.future', 'path'], ['server.info', 'project'], ['constructor', 'id'],
    ['file.design_preview', 'project'], ['file.design_preview', 'project.project'],
    ['file.review', 'change.at.x'], ['pcb.preview', 'change.layer', 'add_via'],
    ['pcb.preview', 'change.at.x', 'future_operation'], ['file.apply', 'path'],
    ['schematic.preview', 'change.properties.x', 'update_part']
  ]) assert.equal(tip(tool, path, kind), null);
  assert.equal(describeField('schematic.preview', ['change.x'], {}, 'add_part'), null);
  assert.equal(describeField('pcb.inspect', [], {}), null);
});

test('current desktop, local history and folder targets are distinguished', () => {
  assert.match(tip('editor.info', 'project').hint, /可见窗口/);
  assert.match(tip('project.page_apply', 'request.page_id').hint, /操作前/);
  assert.match(tip('operation.history', 'project_id').hint, /不访问编辑器/);
  assert.match(tip('file.records', 'path').hint, /\.eprj3.*绝对路径/);
  assert.match(tip('file.board', 'document_id').hint, /PCB 文档/);
  assert.match(tip('file.review', 'document_id').hint, /SCH_PAGE/);
  assert.match(tip('file.library', 'document_id').hint, /符号标识.*封装标识/);
});

test('service pagination ranges use schema limits without restating defaults', () => {
  const schema = Object.freeze({ minimum: 1, maximum: 37, default: 9 });
  const limit = tip('file.review', 'limit', '', schema);
  assert.match(limit.hint, /1 到 37/);
  assert.doesNotMatch(limit.hint, /9|默认/);
  assert.match(tip('parts.search', 'page').hint, /第 1 页/);
  assert.equal(tip('parts.search', 'offset'), null);
  assert.match(tip('parts.search', 'codes').hint, /省略关键词和分页/);
  assert.match(tip('parts.inspect', 'offset').hint, /next_offset/);
});

test('schematic and PCB coordinates use their own units and paths', () => {
  assert.match(tip('schematic.preview', 'change.x', 'update_part').hint, /一起填写.*10 mil/);
  assert.match(tip('schematic.preview', 'change.edit.y', 'add_circle').label, /圆心/);
  assert.match(tip('schematic.preview', 'change.edit.points', 'add_wire').hint, /2 到 16.*10 mil/);
  assert.match(tip('schematic.preview', 'change.edit.points', 'add_polygon').hint, /3 到 64/);
  assert.match(tip('file.wiring_preview', 'change.start', 'add_wire').hint, /10 mil.*向上/);
  const at = tip('pcb.apply', 'request.change.at.x', 'move_component');
  assert.match(at.hint, /PCB 绝对坐标.*mil/);
  assert.doesNotMatch(at.hint, /10 mil/);
  assert.match(tip('pcb.preview', 'change.rect.max.y', 'add_pour_rect').hint, /大于同一轴/);
});

test('layer, via and net constraints stay specific to the action and channel', () => {
  assert.match(tip('pcb.preview', 'change.layer', 'add_track').hint, /15 到 44/);
  assert.match(tip('file.board_preview', 'change.layer_id', 'line_width').hint, /15 到 46/);
  assert.match(tip('pcb.preview', 'change.layer', 'add_text').hint, /丝印/);
  assert.match(tip('pcb.preview', 'change.hole_diameter', 'add_npth_pad').hint, /不超过/);
  assert.match(tip('pcb.preview', 'change.hole_diameter', 'add_via').hint, /小于/);
  assert.match(tip('pcb.preview', 'change.net', 'add_via').hint, /空字符串/);
  assert.match(tip('pcb.preview', 'change.net', 'add_pour_rect').hint, /具名.*不重新铺铜/);
  assert.match(tip('pcb.drc', 'mode').hint, /刷新.*早于/);
});

test('nested file creation uses a directory while export requires a new file', () => {
  assert.deepEqual(tip('file.design', 'request.project.output_dir'), tip('file.create_preview', 'output_dir'));
  assert.match(tip('file.design_preview', 'page').hint, /图页列表/);
  assert.match(tip('file.design_preview', 'terminals').hint, /10 mil.*焊盘位置与尺寸用 mil/);
  assert.match(tip('file.wiring', 'request.output_dir').hint, /源工程之外/);
  assert.match(tip('file.export', 'output').hint, /目录外.*\.csv.*\.json/);
  assert.match(tip('file.records', 'record_id').hint, /文本.*数字/);
});

test('plan IDs, whole-document saves and local cancellation have distinct meanings', () => {
  assert.match(tip('file.board_apply', 'plan_id').hint, /file\.board_preview.*原样/);
  assert.match(tip('schematic.apply', 'request').hint, /重新预览/);
  assert.match(tip('schematic.apply', 'request.save', 'replace_part').label, /必须保存/);
  assert.match(tip('schematic.preview', 'save', 'save_document').label, /必须保存/);
  assert.match(tip('pcb.preview', 'save', 'add_track').hint, /预览不保存.*已有/);
  assert.match(tip('operation.cancel', 'plan_id').hint, /不能撤销.*文件写入/);
  assert.match(tip('operation.status', 'plan_id').hint, /本机回执/);
});
