'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { describeField } = require('./fields.js');
const tip = (id, path, kind, info = {}) => describeField(id, path.split('.'), info, kind);

test('结构变更区分活动图纸、改名实体与计划请求',()=>{
  assert.match(tip('project.structure_preview','document_id').hint,/active.id.*只备份/);
  assert.match(tip('project.structure_preview','target_id','rename_board').hint,/board 行/);
  assert.match(tip('project.structure_apply','request.target_id','rename_schematic').hint,/schematic 行.*图页/);
  assert.match(tip('project.structure_apply','request.target_id','rename_pcb').hint,/pcb 行.*逻辑板/);
  assert.match(tip('project.structure_apply','plan_id').hint,/project.structure_preview/);
  assert.equal(tip('project.structure_preview','page_id'),null);
});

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

test('空网络副作用提示仅覆盖相关 PCB 原语', () => {
  for (const kind of ['add_track', 'add_via']) {
    assert.match(tip('pcb.preview', 'change.net', kind).hint, /空字符串.*可能初始化空网络.*规则选择器/);
  }
  assert.match(tip('pcb.preview', 'change.number', 'add_npth_pad').hint, /可能初始化空网络/);
  assert.match(tip('pcb.apply', 'request.change.primitive', 'remove').hint, /可能.*移除.*空网络.*规则选择器/);
  assert.doesNotMatch(tip('pcb.preview', 'change.net', 'add_pour_rect').hint, /空网络/);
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

test('PCB 物料工作簿和测试点清单分别说明文件类型及核查边界', () => {
  assert.match(tip('pcb.export','format').hint,/物料表.*测试点清单.*贴片坐标/);
  assert.match(tip('pcb.export','output').hint,/10 MiB.*5 MiB.*无损/);
  assert.match(tip('pcb.export','output','bom_xlsx').hint,/\.xlsx.*工作簿.*物料/);
  for (const ext of ['csv','xlsx']) {
    const field=tip('pcb.export','output','test_point_'+ext);
    assert.match(field.label,/PCB 测试点/);
    assert.ok(field.hint.includes('.'+ext));
    assert.match(field.hint,/单位.*原点/);
    assert.doesNotMatch(field.hint,/贴片|毫米/);
  }
  assert.doesNotMatch(tip('schematic.export','output','bom_xlsx').label,/PCB/);
});

test('装配资料的两个来源分别说明互斥字段及工作表边界',()=>{
  for(const [side,name] of [['bom','物料表'],['placement','贴片表']]){
    for(const ext of ['csv','xlsx']){
      const entry=tip('pcb.assembly_compare',side+'_'+ext);
      assert.ok(entry.label.includes(name));
      assert.match(entry.hint,/绝对路径.*3 MiB/);
      assert.ok(entry.hint.includes(side+(ext==='csv'?'_xlsx':'_csv')));
      if(ext==='xlsx')assert.match(entry.hint,/可见工作表.*公式/);
      else assert.match(entry.hint,/留空.*当前 PCB/);
    }
  }
  assert.match(tip('pcb.assembly_compare','placement_xlsx').hint,/毫米/);
  assert.doesNotMatch(tip('pcb.export','output','bom_xlsx').hint,/互斥|可见工作表/);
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

test('区分图页名称、活动图页标识与源数据视图的组件选择条件', () => {
  assert.match(tip('project.documents', 'parent_id').hint, /图页.*原理图.*逻辑板/);
  assert.match(tip('schematic.interfaces', 'page_id').hint, /当前.*UUID/);
  assert.match(tip('schematic.interfaces', 'target_page').hint, /完整页名.*不填图页 UUID/);
  assert.match(tip('schematic.interfaces', 'view').hint, /source_pins.*source_properties.*页名.*位号/);
  assert.match(tip('schematic.interfaces', 'id').hint, /跨页重复.*二选一/);
  assert.match(tip('schematic.interfaces', 'unique_id').hint, /aliases.*parts/);
  assert.match(tip('schematic.substitution', 'id').hint, /已放置.*候选器件/);
  assert.match(tip('schematic.substitution', 'pin_number').hint, /无编号.*空字符串/);
  assert.match(tip('file.diff', 'path').hint, /第一份/);
  assert.match(tip('file.diff', 'other_path').hint, /第二份/);
  for (const path of ['source', 'target']) assert.equal(tip('schematic.interfaces', path), null);
  assert.equal(tip('schematic.page', 'target_page'), null);
});

test('位号与网名的可用视图和数据来源随工具变化', () => {
  assert.match(tip('file.review', 'designator').hint, /显式.*materials.*duplicates.*直属属性/);
  assert.match(tip('file.review', 'net').hint, /nets.*NET.*不代表连通/);
  assert.match(tip('file.connections', 'designator').hint, /只在 pins/);
  assert.match(tip('file.connections', 'net').hint, /segments.*无歧义/);
  assert.match(tip('file.board', 'net').hint, /mappings/);
  assert.match(tip('schematic.netlist', 'net').hint, /pins.*原生网表/);
  assert.match(tip('schematic.page', 'net').hint, /wires.*当前图页/);
  assert.match(tip('schematic.interfaces', 'net').hint, /net_names.*markers/);
  assert.match(tip('pcb.audit', 'net').hint, /任一侧.*被测孔/);
  assert.match(tip('pcb.drc', 'mode').hint, /run.*last/);
  assert.equal(tip('schematic.drc', 'mode'), null);
  assert.equal(tip('file.records', 'net'), null);
});

test('区分网名改写范围、端口同名约束与仅核对原网名的 PCB 操作', () => {
  assert.match(tip('schematic.apply', 'request.change.edit.net', 'rename_wire').hint, /整条.*分支/);
  assert.match(tip('schematic.preview', 'change.edit.net', 'add_net_port').hint, /端点同名/);
  assert.match(tip('file.wiring', 'request.change.new_net', 'rename_wire').hint, /不批量改名/);
  assert.match(tip('file.wiring_preview', 'change.net', 'add_wire').hint, /512.*NET/);
  assert.equal(tip('file.wiring_preview', 'change.net', 'remove_wire'), null);
  assert.equal(tip('file.wiring_preview', 'change.new_net', 'add_wire'), null);
  assert.match(tip('file.board_apply', 'request.change.net', 'via_size').hint, /netName.*不修改/);
  assert.match(tip('file.board_preview', 'change.old_text', 'silk_text').hint, /STRING.*512/);
  assert.equal(tip('file.board_preview', 'change.net', 'silk_text'), null);
});

test('文件记录、导出格式及自定义器件的字段保留真实作用域', () => {
  assert.match(tip('file.inspect', 'document_id').hint, /索引.*files/);
  assert.match(tip('file.records', 'record_type').hint, /DOCHEAD.*历史/);
  assert.match(tip('file.records', 'parent_id').hint, /data\.parentId/);
  assert.match(tip('file.records', 'record_id').hint, /"1".*数字 1.*9007199254740991.*--stdin/);
  assert.doesNotMatch(tip('file.preview', 'record_id').hint, /--stdin/);
  assert.match(tip('file.diff', 'record_type').hint, /records.*conflicts/);
  assert.match(tip('file.export', 'format').hint, /materials_csv.*connections_json/);
  assert.match(tip('file.design', 'request.body_width').hint, /正偶数.*10 mil/);
  assert.match(tip('file.design_preview', 'value').hint, /图页实例.*Value/);
  assert.match(tip('file.compare_library', 'number').hint, /numbers.*前导零/);
  assert.match(tip('file.library', 'number').hint, /pins.*pads.*前导零/);
  assert.equal(tip('file.library', 'record_type'), null);
});

test('模块使用相对偏移和图页对象，保存范围仅由下一步确认决定', () => {
  const field = key => tip('schematic.module', key);
  assert.match(field('origin').hint, /绝对坐标.*10 mil.*相对/);
  assert.match(field('page_id').hint, /当前.*原理图页/);
  assert.match(field('parts').hint, /device_id.*sub_part/);
  assert.match(field('wires').hint, /pin_number.*前导零.*14/);
  assert.match(field('placements').hint, /primitive_id.*回执/);
  assert.match(field('wire_ids').hint, /顺序.*原语/);
  assert.match(field('save').hint, /仅读取.*整个图页/);
});

test('修订与异网铜净距的提示限定在对应的桌面请求',()=>{
  for(const id of ['schematic.page','pcb.inspect'])assert.match(tip(id,'include_revision').hint,/修订/);
  assert.match(tip('schematic.preview','expected_revision').hint,/schematic\.page/);
  for(const id of ['pcb.route','pcb.route_pads'])
    assert.match(tip(id,'min_foreign_copper_gap_mil').hint,/同层.*DRC/);
  assert.equal(tip('pcb.placement','min_foreign_copper_gap_mil'),null);
});
