"use strict";
const drive="X:";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {createDom,findAll}=require("./test_dom.cjs");
const script=readFileSync(join(__dirname,"outcomes.js"),"utf8");
const digest="a".repeat(64), plan_id="123456-"+digest;
const editor={project:"示例",project_id:"project",editor_version:"4",mode:"OFFLINE"};
const apply=request=>({request,plan_id});
test("PCB 坐标、物料和测试点 仅带入当前板的导出表单，使用独立扩展名",async()=>{
  const {window,root}=createDom(readFileSync(join(__dirname,"export_choices.js"),"utf8"),"export_choices.js");
  const {extension,attach}=window.exportChoices;
  assert.equal(extension("pcb.export","pick_place_xlsx"),"xlsx");
  assert.equal(extension("pcb.export","assembly_step"),"step");
  assert.equal(extension("pcb.export","pick_place_csv"),"csv");
  assert.equal(extension("schematic.export","pick_place_xlsx"),"");
  const active={id:"b",name:"演示板",tab_id:"tab",active:true,kind:"pcb",schematic_id:null};
  const args={project:editor.project,project_id:editor.project_id,window_id:digest,document_id:active.id};
  const context={...args,pcb_id:active.id};
  const value={editor:{...editor,window_id:digest},active,open_documents:[active],related_documents:[active],
    after_save:"stay",applied:false,scope_id:digest,revision:digest,other_sources_verified:false,
    unsaved_changes_known:false,scope_basis:"visible_editing_tabs_and_active_source",same_document_multiple_tabs:false,
    unresolved_page_tabs:0,unresolved_pcb_tabs:0,isolated:true,can_save:true,all_tabs_identified:true,
    can_confirm_export_scope:true};
  const opened=[];
  assert.ok(attach(root,{},args,value,()=>context,(id,data)=>opened.push([id,structuredClone(data)])));
  const [option]=findAll(root,n=>n.localName==="option"&&n.textContent==="贴片坐标 XLSX");
  const [select]=findAll(root,n=>n.localName==="select");
  const [button]=findAll(root,n=>n.localName==="button");
  select.value=option.value;
  await select.fire("change");
  assert.match(root.textContent,/毫米仅为请求单位/);
  assert.equal(opened.length,0);
  await button.fire();
  assert.deepEqual(opened,[["pcb.export",{project:args.project,project_id:args.project_id,
    window_id:digest,pcb_id:"b",format:"pick_place_xlsx"}]]);
  for(const [format,ext,hint] of [
    ['bom_xlsx','xlsx',/物料和数量/],['test_point_csv','csv',/测试点清单/],['test_point_xlsx','xlsx',/测试点、单位/]
  ]){
    const [entry]=findAll(root,n=>n.localName==='option' && n.value==='pcb.export/'+format+'/default');
    assert.equal(extension('pcb.export',format),ext);
    assert.equal(extension('schematic.export',format),'');
    assert.equal(extension('file.export',format),'');
    select.value=entry.value;
    await select.fire('change');
    assert.match(root.textContent,hint);
    const before=opened.length;
    await button.fire();
    assert.equal(opened.length,before+1);
    assert.deepEqual(opened.at(-1),['pcb.export',{...opened[0][1],format}]);
    assert.equal(opened.at(-1)[1].output,undefined);
    assert.equal(opened.at(-1)[1].confirmed_scope,undefined);
  }
  context.pcb_id="changed";
  await button.fire();
  assert.equal(opened.length,4);
});
function show(id,data,submitted,expected) {
  const {window,root}=createDom(script,"outcomes.js");
  const drawn=window.renderOutcome(root,id,data,submitted);
  assert.equal(drawn,Boolean(expected));
  if (!expected) assert.equal(root.children.length,0);
  else for (const fragment of expected) assert.ok(root.textContent.includes(fragment),root.textContent);
  assert.equal(findAll(root,n=>["a","button","script","img"].includes(n.localName)).length,0);
  return root;
}
test("批量图页改名须核对同目录下原名、新名及图页身份",()=>{
  const q={kind:'rename_page',document_id:'A',old_title:'输入',new_title:'电源输入'};
  const s={plan_id,request:{path:'/input',output_dir:'/copy',changes:[q]}};
  const c={...q,schematic_id:'S',old_file:'sch/Main/输入.esch2',new_file:'sch/Main/电源输入.esch2'};
  const v={plan_id,output_dir:'/copy',entry:'one.eprj3',applied:true,verified:true,change_count:1,changes:[c],connections:[],
    source_sha256:digest,output_sha256:'b'.repeat(64),expected_output_sha256:'b'.repeat(64)};
  show('file.batch_apply',v,s,['图页改名','输入 → 电源输入',c.new_file]);
  for(const patch of [{new_title:'输入'},{document_id:'B'},{new_file:'sch/Other/电源输入.esch2'},{old_file:'sch/Main/错.esch2'}]){
    show('file.batch_apply',{...v,changes:[{...c,...patch}]},s);
  }
});
test("批量板级回执逐项核对 PCB 和尺寸，拒绝跨板错位",()=>{
  const entry=document_id=>({document_id,record_id:'a1',change:{kind:'line_width',old_width_mil:8,new_width_mil:10}});
  const s={plan_id,request:{path:'/input',output_dir:'/copy',changes:[entry('A'),entry('B')]}};
  const changes=s.request.changes.map(r=>({document_id:r.document_id,record_id:r.record_id,kind:r.change.kind,
    file:'PCB/board',old_ticket:1,new_ticket:2,before:{width:8},after:{width:10}}));
  const v={plan_id,output_dir:'/copy',entry:'one.eprj3',applied:true,verified:true,change_count:2,changes,units:'mil',
    source_sha256:digest,output_sha256:'b'.repeat(64),expected_output_sha256:'b'.repeat(64)};
  show('file.board_batch_apply',v,s,['板级批量副本','A · a1','B · a1']);
  show('file.board_batch_apply',{...v,changes:changes.slice().reverse()},s);
  changes[1].after.width=9;
  show('file.board_batch_apply',v,s);
});
test("交付清单回执必须有读回与目标绑定",()=>{
  const s={path:'/input',output:'/delivery.json',expected_source_sha256:digest};
  const v={output:s.output,bytes:135,entry:'one.eprj3',manifest_sha256:'b'.repeat(64),source_sha256:digest,
    readback_verified:true,coverage_complete:false,ignored_entries:1,file_count:3};
  show("file.manifest",v,s,["交付清单已写出并读回","未覆盖",v.manifest_sha256]);
  show("file.manifest",{...v,readback_verified:false},s);
  show("file.manifest",v,{...s,output:'/other.json'});
});
test("原生贴片工作簿回执只确认包结构、工作表关联和毫米请求",()=>{
  const s={project:editor.project,project_id:editor.project_id,window_id:digest,pcb_id:"b",
    format:"pick_place_xlsx",output:drive+"\\out\\贴片.XLSX"};
  const c={check:"xlsx_package_and_sheet_links",zip_entries:9,worksheets:2,uncompressed_bytes:4200,
    member_checksums_verified:true,workbook_sheet_links_checked:true,component_inventory_compared:false,
    coordinate_unit_requested:"mm",coordinate_units_evidence:"api_request_only",coordinate_cells_checked:false,
    coordinate_origin_checked:false};
  const v={editor:{...editor,window_id:digest},pcb:{id:s.pcb_id},format:s.format,format_check:c,
    bytes:2400,sha256:digest,output:s.output,readback_verified:true,source_stability:{body_equal:true,
      canonical_header_equal:true,body_utf16_units:42,started_at:"2026-01-01T12:00:00.000Z",
      finished_at:"2026-01-01T12:00:01.000Z",scope:"active PCB document; excludes volatile client, version and updateTime header fields"}};
  const view=show("pcb.export",v,s,["已写出并读回","原生贴片坐标 XLSX","工作表数2","成员数9","解压后字节数4200",
    "校验和","请求值为毫米","未核实文件中的实际单位","未核查坐标单元格、坐标原点或器件覆盖",digest]);
  assert.match(view.children[0].className,/is-warn/);
  assert.doesNotMatch(view.textContent,/已解析文件记录|文件确认毫米|已保存/);
  for(const patch of [{check:"placement_headers_and_numeric_coordinates"},{member_checksums_verified:false},
    {workbook_sheet_links_checked:null},{zip_entries:4},{zip_entries:513},{worksheets:0},{worksheets:6},
    {uncompressed_bytes:96*1024*1024+1},{coordinate_units_evidence:"file_confirms_mm"},{coordinate_unit_requested:"inch"},
    {coordinate_cells_checked:true},{coordinate_origin_checked:true},{component_inventory_compared:true}])
    show("pcb.export",{...v,format_check:{...c,...patch}},s,null);
  for(const patch of [{editor:{...editor,window_id:"b".repeat(64)}},{pcb:{id:"other"}},{bytes:10*1024*1024+1},
    {readback_verified:false},{source_stability:{...v.source_stability,body_equal:false}}])
    show("pcb.export",{...v,...patch},s,null);
  const output=drive+"\\out\\example.csv";
  show("pcb.export",{...v,output},{...s,output},null);
  const err=code=>({code,message:"mock"});
  show("pcb.export",err("invalid_output"),{...s,output},["新 .xlsx 文件"]);
  show("pcb.export",err("unexpected_format"),s,["坐标文件未发布","原生 XLSX"]);
  show("pcb.export",err("verify_failed"),s,["已发布，读回未通过"]);
  show("pcb.export",err("gerber_unit_mismatch"),s,null);
});
function pcbList(format,check) {
  const s={project:editor.project,project_id:editor.project_id,window_id:digest,pcb_id:"b",
    format,output:drive+"\\out\\board."+format.split("_").at(-1).toUpperCase()};
  const v={editor:{...editor,window_id:digest},pcb:{id:s.pcb_id},format:s.format,format_check:check,
    transfer:{method:'inline_base64',payload_bytes:2400,blob_crc32_verified:false},
    bytes:2400,sha256:digest,output:s.output,readback_verified:true,source_stability:{body_equal:true,
      canonical_header_equal:true,body_utf16_units:42,started_at:"2026-01-01T12:00:00.000Z",
      finished_at:"2026-01-01T12:00:01.000Z",scope:"active PCB document; excludes volatile client, version and updateTime header fields"}};
  return {s,v};
}
const sheets=(points=false)=>{
  const c={check:"xlsx_package_and_sheet_links",zip_entries:9,worksheets:2,uncompressed_bytes:4200,
    member_checksums_verified:true,workbook_sheet_links_checked:true,component_inventory_compared:false,
    report_kind:points?'test_points':'bom',report_cells_checked:false};
  if(points)Object.assign(c,{test_point_inventory_compared:false,coordinate_origin_checked:false});
  return c;
};
const reportCsv={check:'test_point_csv_records',report_kind:'test_points',encoding:'utf-8',delimiter:'comma',
  header_columns:6,data_rows:0,numeric_coordinate_rows:0,header_only:true,all_records_parsed:true,
  coordinate_units_checked:false,coordinate_origin_checked:false,test_point_inventory_compared:false};

test('PCB 物料及测试点工作簿分别核对接口类型、结构和校验和，不解读单元格',()=>{
  for (const points of [true,false]){
    const format=points?'test_point_xlsx':'bom_xlsx',c=sheets(points);
    const {s,v}=pcbList(format,c);
    const view=show('pcb.export',v,s,['工作表数2','成员数9','校验和',digest,
      points?'PCB 原生测试点清单 XLSX':'PCB 原生物料表 XLSX',points?'未核对测试点单元格':'未核对物料单元格']);
    assert.match(view.children[0].className,/is-warn/);
    assert.doesNotMatch(view.textContent,/请求值为毫米|数据行|实际单位已核对|已保存|检查通过|贴片坐标/);
    for(const patch of [{check:'test_point_csv_records'},{member_checksums_verified:false},
        {workbook_sheet_links_checked:false},{component_inventory_compared:true},
        {coordinate_unit_requested:'mm'},{report_cells_checked:true},{worksheets:0},{uncompressed_bytes:96*1024*1024+1},
        {report_kind:points?'bom':'test_points'},{test_point_inventory_compared:true},{coordinate_origin_checked:true}])
      show('pcb.export',{...v,format_check:{...c,...patch}},s,null);
    const format2=points?'bom_xlsx':'test_point_xlsx';
    show('pcb.export',{...v,format:format2},{...s,format:format2},null);
    show('schematic.export',v,{...s,page_id:'p'},null);
    show('pcb.export',{...v,format:'xlsx'},{...s,format:'xlsx'},null);
  }
});
test('测试点 CSV 仅表头时明确没有返回数据行，不能据此推断板上覆盖',()=>{
  const {v,s}=pcbList('test_point_csv',reportCsv);
  const render=(patch,expected=null)=>show('pcb.export',{...v,format_check:{...reportCsv,...patch}},s,expected);
  const empty=render({},['PCB 原生测试点清单 CSV','表头列数6','数据行0','本次清单只有表头','无法据此判断']);
  assert.doesNotMatch(empty.textContent,/板上没有测试点|已解析文件记录|毫米|贴片坐标|工作表数/);
  const rows=render({encoding:'utf-16le',delimiter:'tab',header_only:false,header_columns:8,
    data_rows:3,numeric_coordinate_rows:3},['数据行3','制表符','utf-16le','仅统计文件记录','坐标单位和原点']);
  assert.doesNotMatch(rows.textContent,/只有表头|制造通过/);
  for(const patch of [{check:'bom_headers_and_record_widths'},{report_kind:'bom'},{header_only:false},
      {header_columns:5},{header_columns:1025},{encoding:'auto'},{delimiter:'pipe'},{all_records_parsed:false},
      {coordinate_origin_checked:true},{coordinate_units_checked:true},{coordinate_unit_requested:'mm'},
      {test_point_inventory_compared:true},{numeric_coordinate_rows:1},{data_rows:-1},
      {data_rows:100001,numeric_coordinate_rows:100001,header_only:false}])render(patch);
});
test('PCB 清单核对目标和扩展名，原文及无损回包适用独立大小限制，发布与读回失败分开',()=>{
  const mib=1024*1024;
  for(const [format,c] of [['test_point_csv',reportCsv],['test_point_xlsx',sheets(true)],['bom_xlsx',sheets()]]){
    const {s,v}=pcbList(format,c);
    const render=(patch,expected=null)=>show('pcb.export',{...v,...patch},s,expected);
    const transfer={method:'zlib_base64',payload_bytes:6225920,blob_crc32_verified:true};
    const bytes=10*mib;
    render({bytes,transfer},['无损压缩后','CRC32']);
    for(const patch of [{bytes:bytes+1,transfer},{bytes},{bytes,transfer:null},
        {bytes,transfer:{...transfer,payload_bytes:6225921}},{bytes,transfer:{...transfer,blob_crc32_verified:false}},
        {bytes,transfer:{...transfer,method:'inline_base64'}},{pcb:{id:'other'}},{editor},
        {sha256:null},{saved:true},{readback_verified:false},{ok:false},
        {source_stability:{...v.source_stability,canvas_origin:null}},
        {source_stability:{...v.source_stability,body_equal:false}}])render(patch);
    const output=s.output+'.txt';
    show('pcb.export',{...v,output},{...s,output},null);
    const err=code=>({code,message:'fixture'});
    show('pcb.export',err('invalid_output'),{...s,output},['新 .'+format.split('_').at(-1)+' 文件']);
    show('pcb.export',err('too_large'),s,['10 MiB']);
    show('pcb.export',err('unexpected_format'),s,[format==='test_point_csv'?'CSV':'XLSX']);
    show('pcb.export',err('no_file'),s,['未返回非空文件']);
    show('pcb.export',err('verify_failed'),s,['已发布，读回未通过']);
    show('pcb.export',err('transfer_too_large'),s,['压缩后','未发布']);
    show('pcb.export',err('transfer_mismatch'),s,['校验和']);
    show('pcb.export',err('transfer_unavailable'),s,['无法压缩']);
    show('pcb.export',err('gerber_unit_mismatch'),s,null);
    show('pcb.export',{...err('unexpected_format'),format_check:c},s,null);
  }
});
test("贴片 CSV 区分中心、参考点和焊盘单位，并核对位号、板面、贴片标记和角度统计",()=>{
  const s={...editor,pcb_id:"b",format:"pick_place_csv",output:drive+"\\out\\贴片.csv"};
  const pair=(columns,mm,other,unknown)=>({columns,explicit_mm_pairs:mm,non_mm_or_conflicting_pairs:other,
    unit_unconfirmed_pairs:unknown,numeric_pairs:mm+other+unknown,unreadable_pairs:4-mm-other-unknown});
  const pairs={mid:pair("both",2,0,2),reference:pair("both",1,1,1),pad:pair("partial",0,0,0)};
  const summary={designators:{complete:true,distinct:3,duplicate_rows:1},
    side:{column:"present",top:2,bottom:1,unknown:1},mount:{column:"present",smd:3,non_smd:1,unknown:0},
    rotation:{column:"present",deg_0:1,deg_90:1,deg_180:0,deg_270:0,other:1,unknown:1},
    coordinate_pairs:pairs,coordinate_origin_checked:false,component_inventory_compared:false};
  const check={check:"placement_headers_and_numeric_coordinates",encoding:"UTF-8",data_rows:4,all_records_parsed:true,
    component_inventory_compared:false,coordinate_unit_requested:"mm",explicit_mm_values:5,
    coordinate_units_evidence:"partial_file_labels_plus_api_request",placement_summary:summary};
  const receipt={editor,pcb:{id:s.pcb_id},format:s.format,bytes:320,sha256:digest,output:s.output,readback_verified:true,
    source_stability:{canonical_header_equal:true,body_equal:true,body_utf16_units:42}};
  const render=(c,expected=null)=>show("pcb.export",{...receipt,format_check:c},s,expected);
  const view=render(check,["不同位号 3 · 重复行 1","顶面 2 · 底面 1 · 未知 1","贴片 3 · 非贴片 1",
    "0° 1 · 90° 1","其他 1 · 未知 1","中心坐标单位部分轴值有毫米标记","中心坐标对数值 4 · 明确毫米 2 · 单位待核 2",
    "参考点坐标对数值 3 · 明确毫米 1 · 单位待核 1 · 非毫米或冲突 1 · 不可读 1","焊盘坐标对仅有一轴",
    "未核对板上器件覆盖和坐标原点"]);
  assert.match(view.children[0].className,/is-warn/);
  const limited={...summary,designators:{complete:false,distinct:null,duplicate_rows:null},
    side:{column:"ambiguous",top:0,bottom:0,unknown:4},mount:{column:"missing",smd:0,non_smd:0,unknown:4},
    coordinate_pairs:{...pairs,mid:pair("both",4,0,0),reference:pair("missing",0,0,0),pad:pair("ambiguous",0,0,0)}};
  const bounded=render({...check,placement_summary:limited,coordinate_units_evidence:"file_confirms_mm",explicit_mm_values:8},
    ["超出统计上限","板面列有歧义","贴片标记缺列","中心坐标单位文件确认毫米","参考点坐标对缺列","焊盘坐标对列有歧义"]);
  assert.doesNotMatch(bounded.textContent,/重复行 0|不同位号 0|null/);
  const emptyPair=columns=>({...pair(columns,0,0,0),unreadable_pairs:0});
  render({...check,data_rows:0,coordinate_units_evidence:"file_confirms_mm",explicit_mm_values:0,
    placement_summary:{...summary,designators:{complete:true,distinct:0,duplicate_rows:0},
      side:{column:"missing",top:0,bottom:0,unknown:0},mount:{column:"missing",smd:0,non_smd:0,unknown:0},
      rotation:{column:"missing",deg_0:0,deg_90:0,deg_180:0,deg_270:0,other:0,unknown:0},
      coordinate_pairs:{mid:emptyPair("both"),pad:emptyPair("missing"),reference:emptyPair("missing")}}},
    ["数据行0","表头标注毫米，无数据行","旋转角度缺列"]);
  for(const patch of [{component_inventory_compared:true},{explicit_mm_values:7},{coordinate_units_evidence:"file_confirms_mm"},
    {coordinate_units_evidence:"api_request_only"},{placement_summary:null}]) render({...check,...patch});
  for(const patch of [{designators:{...summary.designators,distinct:4}},{designators:{...limited.designators,duplicate_rows:0}},
    {side:{...summary.side,column:"missing"}},{mount:{...summary.mount,unknown:-1}},{rotation:{...summary.rotation,deg_90:0}},
    {coordinate_origin_checked:true},{component_inventory_compared:true}]) render({...check,placement_summary:{...summary,...patch}});
  for(const patch of [{mid:pair("both",2,1,1)},{mid:pair("both",2,0,1)},{reference:{...pairs.reference,explicit_mm_pairs:2}},
    {pad:pair("partial",1,0,0)}]) render({...check,placement_summary:{...summary,coordinate_pairs:{...pairs,...patch}}});
});
test("结构预览、改名回执和创建中断只展示精确目标与备份锚点",()=>{
  const request={project:editor.project,project_id:editor.project_id,window_id:digest,document_id:"p",
    target_id:"b",kind:"rename_board",name:"主板"};
  const preview={editor:{...editor,window_id:digest},plan_id,expires_unix:123456,request,
    active:{kind:"page",id:"p",name:"输入",parent_id:"sch"},
    target:{kind:"board",id:"b",name:"原板",parent_id:null},revision:digest,inventory_sha256:digest,applied:false};
  show("project.structure_preview",preview,request,["仅预览","原板","主板","输入"]);
  const result={plan_id,operation:request.kind,page_id:"p",pcb_id:null,state:"verified",verified:true,
    before_revision:digest,inventory_sha256:digest,after_inventory_sha256:"b".repeat(64),
    target_id:"b",name:"主板",board_id:"b",target_pcb_id:"peerPCB",target_schematic_id:"peerSch",
    active_document_id:"p",active_tab_changed:false,added_pages:0};
  const shown=show("project.structure_apply",result,apply(request),["重命名逻辑板","主板","备份锚点","未主动保存"]);
  assert.doesNotMatch(shown.textContent,/peerPCB|peerSch/);
  const {structureEvidence}=require("./outcomes.js");
  assert.ok(structureEvidence.receipt(result,apply(request),preview));
  assert.equal(structureEvidence.receipt(result,apply(request),{...preview,revision:"c".repeat(64)}),null);
  assert.equal(structureEvidence.receipt(result,apply(request),{...preview,inventory_sha256:"d".repeat(64)}),null);
  for(const change of [{page_id:"other"},{target_id:"other"},{active_tab_changed:true},{added_pages:1},
    {state:"partial"},{name:"different"},{after_inventory_sha256:digest},{saved:true}])
    show("project.structure_apply",{...result,...change},apply(request),null);
  const create={...request,kind:"add_board"};
  delete create.target_id;
  const added={...result,operation:create.kind,active_document_id:"new-page",active_tab_changed:true,added_pages:1};
  show("project.structure_apply",added,apply(create),["同时新增的原理图","peerSch","peerPCB","new-page"]);
  show("project.structure_apply",{...added,target_pcb_id:null},apply(create),null);
  const partial={code:"structure_partial",message:"partial"};
  show("project.structure_apply",partial,apply(create),["尚未完整核实","不要再次创建"]);
  show("project.structure_apply",partial,apply(request),null);
});

test("a replacement batch receipt must cover the submitted targets in order",()=>{
  const targets=[{id:"a",designator:"R1"},{id:"b",designator:"R2"}];
  const req=apply({...editor,page_id:"p",save:true,change:{kind:"replace_parts",targets}});
  const steps=targets.map(t=>({previous_primitive_id:t.id,designator:t.designator,primitive_id:t.id+"2",
    state:"confirmed",source_accepted:true}));
  const receipt={plan_id,page_id:"p",before_revision:digest,after_revision:digest,primitive_id:"a2",
    operation:"replace_parts",verified:true,state:"verified",saved:true,phase:"after_save",
    replacement_steps:steps,confirmed_steps:2,planned_steps:2};
  show("schematic.apply",receipt,req,["已核实换件","R1","R2","b → b2"]);
  for(const patch of [{confirmed_steps:1},{saved:false},{replacement_steps:[...steps].reverse()},
      {replacement_steps:[steps[0],{...steps[1],state:"unknown"}]}])
    show("schematic.apply",{...receipt,...patch},req,null);
});
test("schematic readback distinguishes saved, unsaved and save-only, with exact plan and original page",()=>{
  const req={...editor,page_id:"p",change:{kind:"replace_text",id:"t"}};
  const receipt={plan_id,page_id:"p",before_revision:digest,after_revision:digest,primitive_id:"t",
    operation:"replace_text",verified:true,state:"verified",saved:false,phase:"readback"};
  show("schematic.apply",receipt,apply(req),["尚未保存","原语标识","t"]);
  const local=apply({...req,change:{kind:'add_part',library_id:'project',device_id:'unit-a',expected_part:'C1'}});
  const part={...receipt,operation:'add_part',project_footprint_source:'empty'};
  show('schematic.apply',part,local,['工程库','unit-a','封装属性为空','同库定义']);
  show('schematic.apply',{...part,project_footprint_source:'unknown'},local,null);
  show('schematic.apply',part,apply({...req,change:{kind:'add_part',device_id:'unit-a'}}),null);
  show("schematic.apply",{...receipt,saved:true,phase:"after_save"},apply({...req,save:true}),["已核实并保存"]);
  const save={...receipt,primitive_id:null,operation:"save_document",saved:true,phase:"after_save"};
  show("schematic.apply",save,apply({...req,save:true,change:{kind:"save_document"}}),["图页保存已核实"]);
  for (const patch of [{page_id:"other"},{saved:true},{plan_id:"other"},{state:"unknown"},{primitive_id:"other"},
                       {after_revision:null},{phase:"after_save"},{verified:false}])
    show("schematic.apply",{...receipt,...patch},apply(req),null);
  show("schematic.apply",{...save,after_revision:"b".repeat(64)},apply({...req,save:true,change:{kind:"save_document"}}),null);
});
test("PCB change needs delta evidence; page tree success needs the returned page and name",()=>{
  const req={project:editor.project,project_id:editor.project_id,pcb_id:"b",save:false,
    change:{kind:"remove",primitive:"through_via",id:"via"}};
  const receipt={plan_id,pcb_id:"b",before_revision:digest,primitive_id:"via",operation:"remove",accepted:true,
    applied:true,phase:"complete",verified:true,state:"verified",saved:false,
    source_delta:{initialized_unassigned_net:false,removed_unused_unassigned_net:true,sequential_tickets:true}};
  show("pcb.apply",receipt,apply(req),["移除未使用","尚未保存"]);
  const removed={...receipt,source_delta:{...receipt.source_delta,removed_unused_unassigned_net:false,removed_unused_named_net:"SIG"}};
  show("pcb.apply",removed,apply(req),["已随过孔清除的网络","SIG"]);
  show("pcb.apply",{...removed,primitive_id:"other"},apply(req),null);
  show("pcb.apply",{...removed,source_delta:{...removed.source_delta,removed_unused_unassigned_net:true}},apply(req),null);
  show("pcb.apply",{...receipt,source_delta:{...receipt.source_delta,sequential_tickets:false}},apply(req),null);
  show("pcb.apply",receipt,apply({...req,change:{...req.change,primitive:"silkscreen_text"}}),null);
  show("pcb.apply",receipt,apply({...req,save:true}),null);
  show("pcb.apply",{...receipt,pcb_id:"other"},apply(req),null);
  const line={kind:"add_track",layer:1,net:"",start:{x:0,y:0},end:{x:5,y:10},line_width:2};
  const created={...receipt,operation:"add_track",primitive_id:"t",saved:true,
    source_delta:{initialized_unassigned_net:true,removed_unused_unassigned_net:false,sequential_tickets:true}};
  const planned=change=>apply({...req,change,save:true});
  show("pcb.apply",created,planned(line),["新增默认网络","已核实并保存"]);
  show("pcb.apply",created,planned({...line,net:"GND"}),null);
  show("pcb.apply",{...created,source_delta:{...created.source_delta,initialized_unassigned_net:false,sequential_tickets:false}},
    planned({...line,net:"GND"}),["已核实并保存"]);
  show("pcb.apply",{...created,source_delta:receipt.source_delta},planned(line),null);
  const drawing={...created,operation:"add_graphic_line",source_delta:{...created.source_delta,
    initialized_unassigned_net:false,graphic_primitive:"graphic_polyline"}};
  const graphic=planned({kind:"add_graphic_line",layer:11,start:line.start,end:line.end,line_width:2});
  show("pcb.apply",drawing,graphic,["graphic_polyline","已核实并保存"]);
  show("pcb.apply",{...drawing,source_delta:{...drawing.source_delta,graphic_primitive:"copper_line"}},graphic,null);
  show("pcb.apply",{...drawing,operation:"add_track"},planned(line),null);
  const via={kind:"add_via",net:"VREF",create_named_net:true,at:{x:12,y:20},diameter:20,hole_diameter:8};
  const newly={...created,operation:"add_via",source_delta:{...created.source_delta,initialized_unassigned_net:false,created_named_net:"VREF"}};
  show("pcb.apply",newly,planned(via),["已新增网络","VREF"]);
  show("pcb.apply",newly,planned({...via,create_named_net:false}),null);
  show("pcb.apply",newly,planned({...via,net:"other"}),null);
  show("pcb.apply",{...newly,source_delta:{...newly.source_delta,sequential_tickets:false}},planned(via),null);
  const request={...editor,page_id:"p",schematic_id:"sch",kind:"add_page",name:"<img>"};
  const page={plan_id,page_id:"p",schematic_id:"sch",operation:"add_page",state:"verified",verified:true,
    opened_new_tab:true,name:"<img>",before_revision:digest,target_page_id:"p2"};
  show("project.page_apply",page,apply(request),["新图页已创建","<img>","p2"]);
  show("project.page_apply",{...page,target_page_id:"p"},apply(request),null);
  show("project.page_apply",{...page,name:"other"},apply(request),null);
});
test("folder creations and edits confirm the receipt and new output, not a matching request alone",()=>{
  const output_dir=drive+"\\work\\example", request={output_dir,pages:[{title:"A"}]};
  const base={applied:true,verified:true,plan_id,output_dir,entry:"example.eprj3",output_sha256:digest};
  const created={...base,board_id:"board",schematic_id:"sch",pages:[{title:"A",document_id:"p"}]};
  show("file.create",created,apply(request),["新工程","example.eprj3",digest]);
  show("file.create",{...created,pages:[{title:"B",document_id:"p"}]},apply(request),null);
  show("file.design",{...created,device_id:"dev",symbol_id:"s",component_id:"u",footprint_id:"fp",terminals:[{}],document_id:"p"},
    apply({project:request,page:"A",terminals:[{}]}),null);
  const copy={...base,source_sha256:digest,change:{file:"sch/A.esch2",line:1,old_ticket:3,new_ticket:4,before:"a",after:"b"}};
  const edit={path:drive+"\\source",document_id:"p",output_dir,record_id:"text",old_value:"a",new_value:"b"};
  show("file.apply",copy,apply(edit),["工程副本","3 → 4","sch/A.esch2"]);
  for (const patch of [{output_dir:"other"},{output_sha256:"bad"},{plan_id:"wrong"},{verified:false},{applied:false}])
    show("file.apply",{...copy,...patch},apply(edit),null);
  const board={...copy,units:"mil",change:{...copy.change,kind:"line_width",before:{width:1},after:{width:2},record_id:"t",document_id:"b",record_type:"LINE"}};
  const pcbRequest=apply({...edit,document_id:"b",record_id:"t",change:{kind:"line_width",old_width_mil:1,new_width_mil:2}});
  show("file.board_apply",board,pcbRequest,["板级原语","线宽（mil）1 → 2","制造规则"]);
  show("file.board_apply",{...board,change:{...board.change,after:{width:3}}},pcbRequest,null);
  const wiring={...copy,change:{wire_id:"wire",appended_records:1,old_net:"old",new_net:"new"},connections:{before:{},after:{}}};
  show("file.wiring",wiring,apply({...edit,change:{kind:"rename_wire",wire_id:"wire",old_net:"old",new_net:"new"}}),null);
});
test("local exports expose omitted pages, native CSVs distinguish requested and evidenced coordinate units",()=>{
  const output=drive+"\\out\\资料.csv", submitted={path:drive+"\\src",output,scope:"project",format:"materials_csv"};
  const local={output:"\\\\?\\"+output,scope:"project",document_id:null,format:"materials_csv",project:{entry:"示例.eprj3",sha256:digest},
    bytes:12,sha256:digest,readback_verified:true,source_snapshot_rechecked:true,selected_pages:1,omitted_pages:2,coverage:{
      component_rows:0,omitted_pages_by_reason:{profile_only:1,deleted:1},missing_or_unknown_designators:0,
      unsupported_component_ids_omitted:0,ambiguous_component_ids:0,formula_protected_cells:0,escaped_apostrophe_cells:0}};
  show("file.export",local,submitted,["省略图页2","器件记录数0","仅在索引中 1","已删除 1",output]);
  show("file.export",{...local,omitted_pages:1},submitted,null);
  show("file.export",{...local,coverage:{...local.coverage,ambiguous_component_ids:1}},submitted,null);
  const sparse={...local,coverage:{...local.coverage,component_rows:3,missing_or_unknown_designators:2,
    unsupported_component_ids_omitted:1,ambiguous_component_ids:2,formula_protected_cells:1,escaped_apostrophe_cells:2}};
  const warning=show("file.export",sparse,submitted,["位号缺失或待核2","器件标识有歧义2","省略的器件记录1","前导单引号转义2","公式样式防护1","去掉一个"]);
  assert.match(warning.children[0].className,/is-warn/);
  const links={...submitted,format:"connections_json",output:drive+"\\out\\data.json"};
  const data={...local,format:links.format,output:links.output,omitted_pages:1,
    coverage:{groups:1,segments:1,pins:2,issues:3,contacts:2,omitted_pages_by_reason:{unsupported_sheet_axis:1}}};
  show("file.export",data,links,["不支持的坐标轴 1","连接疑点3","接触观察2","需另行核对"]);
  show("file.export",{...data,coverage:{...data.coverage,issues:null}},links,null);
  show("file.export",{...local,source_snapshot_rechecked:false},submitted,null);
  show("file.export",local,{...submitted,output:drive+"\\other.csv"},null);
  const request={...editor,pcb_id:"b",output,format:"pick_place_csv"};
  const csv={editor,pcb:{id:"b"},readback_verified:true,output,format:request.format,bytes:12,sha256:digest,
    source_stability:{canonical_header_equal:true,body_equal:true,body_utf16_units:42},format_check:{check:"placement_headers_and_numeric_coordinates",
      encoding:"UTF-8",data_rows:1,all_records_parsed:true,coordinate_unit_requested:"mm",coordinate_units_evidence:"api_request_only"}};
  show("pcb.export",csv,request,["中心坐标未见单位标记","未核对板上器件覆盖和坐标原点","UTF-8"]);
  show("pcb.export",{...csv,format_check:{...csv.format_check,coordinate_units_evidence:"file_confirms_mm"}},request,["文件确认毫米"]);
  show("pcb.export",{...csv,editor:{...editor,project_id:"wrong"}},request,null);
  const schematic={editor,page:{id:"p"},bytes:12,sha256:digest,verified:true,output,format:"csv",
    scope:"schematic",scope_basis:"schematic_context",schematic_id:"sch",page_ids:["p"],coverage_verified:false,
    source_stability:{body_equal:true,canonical_header_equal:true,inventory_equal:true},
    format_check:{check:"text_encoding_only",encoding:"UTF-8"},save_scope:null,
    save_effect:{confirmation_required:false,explicit_save_requested:false,host_saved:null,other_sources_verified:false}};
  show("schematic.export",schematic,{...request,page_id:"p",format:"csv"},["其他图页","宿主是否另行保存未知"]);
  const largeCsv={...schematic,bytes:8*1024*1024,transfer:{method:'zlib_base64',payload_bytes:329898,blob_crc32_verified:true}};
  show("schematic.export",largeCsv,{...request,page_id:"p",format:"csv"},["329898 字节","CRC32 一致"]);
  show("schematic.export",{...largeCsv,transfer:undefined},{...request,page_id:"p",format:"csv"},null);
  show("schematic.export",{...schematic,format:"gerber_zip"},{...request,page_id:"p",format:"gerber_zip"},null);
});
test("PADS 回执按请求绑定窗口、PCB 与新文件，分别展示 UTF-8、原生标头、观察时间及声明范围",()=>{
  const s={project:editor.project,project_id:editor.project_id,window_id:digest,pcb_id:"board-b",
    format:"pads_netlist_asc",output:drive+"\\out\\电路.ASC"};
  const time=Date.UTC(2026,0,2,3,4,5), stamp=new Date(time).toISOString();
  const c={dialect:"PADS-POWERPCB-V9.0",host_return_type:"string",file_encoding:"UTF-8",header_declared_encoding:"CP936",
    utf8_bom:false,original_byte_encoding_known:false,original_text_preserved:true,captured_at_unix_ms:time,
    declarations_repeat_equal:true,embedded_pcb_id:null,part_section_present:true,recognized_part_rows:2,opaque_part_rows:1,
    signals:2,declared_terminals:3,opaque_terminals:1,empty_signals:1,electrical_connectivity_checked:false,persisted_board_state_checked:false};
  const stability={body_equal:true,canonical_header_equal:true,body_utf16_units:35,started_at:stamp,finished_at:stamp,active_tab_id:"tab-one"};
  const v={editor:{...editor,window_id:digest},pcb:{id:s.pcb_id},bytes:130,format:s.format,format_check:c,readback_verified:true,
    saved:false,output:s.output,sha256:digest,source_stability:stability,captured_at_unix_ms:time};
  const display=show("pcb.export",v,s,["已写出并读回","UTF-8（无 BOM）","CP936","中文失真",stamp,"tab-one",
    "归属未拆分的端子1","未解析器件行1","零端子信号1","未调用保存","实际电气连通"]);
  assert.match(display.children[0].className,/is-warn/);
  const plain={...c,dialect:"PADS2000",header_declared_encoding:null,utf8_bom:true,part_section_present:false,
    recognized_part_rows:0,opaque_part_rows:0,signals:0,declared_terminals:0,opaque_terminals:0,empty_signals:0};
  const optional={...s}; delete optional.window_id;
  show("pcb.export",{...v,format_check:plain},optional,["器件段未提供","信号数0","UTF-8（含 BOM）","标头编码声明未声明"]);
  for (const change of [{header_declared_encoding:null},{file_encoding:"CP936"},{declarations_repeat_equal:false},
    {opaque_terminals:4},{signals:1},{part_section_present:false},{empty_signals:3},{signals:60000},
    {captured_at_unix_ms:time+1},{embedded_pcb_id:s.pcb_id},{original_text_preserved:false},
    {original_byte_encoding_known:true},{electrical_connectivity_checked:true},{persisted_board_state_checked:true}])
    show("pcb.export",{...v,format_check:{...c,...change}},s,null);
  for (const change of [{readback_verified:false},{saved:true},{saved:undefined},{bytes:10*1024*1024+1},
    {editor:{...v.editor,window_id:"b".repeat(64)}},{pcb:{id:"elsewhere"}},{output:s.output+".bak"},
    {source_stability:{...stability,started_at:new Date(time+1).toISOString()}},
    {source_stability:{...stability,active_tab_id:""}}]) show("pcb.export",{...v,...change},s,null);
  const badPath=drive+"\\out\\board.txt";
  show("pcb.export",{...v,output:badPath},{...s,output:badPath},null);
});
test("PADS 失败回执保留请求目标，区分发布前拒绝、磁盘读回失败与不明回包",()=>{
  const s={project:"甲",project_id:"a",pcb_id:"b",format:"pads_netlist_asc",window_id:digest,output:drive+"\\out\\net.asc"};
  const error=code=>({code,message:"诊断未展示 <private>"});
  for (const [code,meaning] of [["pcb_netlist_format","格式不受支持"],["no_file","未返回 PADS"],
    ["pads_export_changed","声明不一致"],["export_revision_changed","源内容发生变化"],["pcb_changed","活动 PCB"],
    ["pads_export_size","上限"],["pads_export_unavailable","无法读取"],["no_active_pcb","未处于活动"]]) {
    const view=show("pcb.export",error(code),s,["未发布",meaning,"请求工程","请求 PCB 标识","请求窗口"]);
    assert.doesNotMatch(view.textContent,/private/);
  }
  show("pcb.export",error("verify_failed"),s,["已发布，读回未通过"]);
  show("pcb.export",error("output_exists"),s,["输出位置已存在","新文件名"]);
  show("pcb.export",error("invalid_output"),{...s,output:drive+"\\out\\net.txt"},["新 .asc 文件"]);
  show("pcb.export",{...error("pcb_changed"),pcb:{id:"other"}},s,null);
  for(const code of ["cli_failed","gerber_unit_mismatch","outcome_unknown"]) show("pcb.export",error(code),s,null);
  for(const change of [{project_id:""},{pcb_id:""},{output:"net.asc"},{window_id:"bad"}])
    show("pcb.export",error("pads_export_changed"),{...s,...change},null);
});
test('装配 STEP 回执只证明有可解析的实体，不断言模型覆盖和位置',()=>{
  const s={...editor,window_id:digest,pcb_id:'b',format:'assembly_step',output:'/output/case.step'};
  const c={kind:'step_part21',mode_requested:'Outfit',elements_requested:['Component Model'],entity_records:712,
    auto_generate_models_requested:false,header_sections_checked:true,entity_references_resolved:true,
    component_coverage_verified:false,model_transforms_verified:false};
  const v={editor:{...editor,window_id:digest},pcb:{id:'b'},format:s.format,output:s.output,bytes:1024,sha256:digest,
    readback_verified:true,saved:false,source_stability:{canonical_header_equal:true,body_equal:true,body_utf16_units:20},format_check:c};
  const transfer={method:'zlib_base64',payload_bytes:4676470,blob_crc32_verified:true};
  const big={...v,bytes:25*1024*1024,transfer};
  show('pcb.export',big,s,['装配 STEP','实体记录数712','模型覆盖','机械 CAD','4676470 字节','CRC32 一致']);
  for(const t of [undefined,null,{...transfer,method:'inline_base64'},{...transfer,payload_bytes:6225921},{...transfer,blob_crc32_verified:false}]){
    show('pcb.export',{...big,transfer:t},s);
  }
  show('pcb.export',{...v,transfer:{method:'inline_base64',payload_bytes:v.bytes,blob_crc32_verified:false}},s,['装配 STEP']);
  show('pcb.export',{...big,bytes:32*1024*1024+1},s);
  show('pcb.export',{code:'transfer_too_large',message:'limit'},s,['文件未发布','手动导出']);
  show('pcb.export',{code:'transfer_mismatch',message:'checksum'},s,['文件未发布','校验和']);
  show('pcb.export',{code:'too_large',message:'limit'},s,['装配 STEP 未发布','32 MiB']);
  show('pcb.export',{code:'step_entity_limit',message:'limit'},s,['50 万']);
  for(const patch of [{entity_records:0},{component_coverage_verified:true},{entity_references_resolved:false},{mode_requested:'Other'}])
    show('pcb.export',{...v,format_check:{...c,...patch}},s);
  show('pcb.export',{...v,saved:true},s);
});
test("manufacturing summary requires file unit counts and format evidence, including archives with no recognized drill",()=>{
  const s={...editor,pcb_id:"b",format:"gerber_zip",output:drive+"\\out\\m.zip"};
  const check={all_member_crcs_verified:true,recognized_artwork_settings_match_request:true,
    requested:{unit:"mm",artwork_coordinate_format:"X45Y45",metallic_drilling_information:true,
      non_metallic_drilling_information:true},recognized_gerber_files:4,recognized_drill_files:0,
    artwork_coordinate_format_counts:{X45Y45:4},recognized_member_unit_counts:{mm:4},drill_unit_counts:{},
    zip_entries:5,auxiliary_files_or_directories:1,drill_coordinate_format_checked:false,
    requested_drill_coverage_checked:false,artwork_geometry_or_drill_positions_compared:false,layer_stack_completeness_checked:false};
  const v={editor,pcb:{id:"b"},format:s.format,output:s.output,bytes:1024,sha256:digest,
    readback_verified:true,source_stability:{canonical_header_equal:true,body_equal:true,body_utf16_units:20},format_check:check};
  const noDrill=show("pcb.export",v,s,["已识别钻孔文件0","未识别到钻孔文件","钻孔覆盖","X/Y","图形文件4"]);
  const withOrigin=o=>({...v,source_stability:{...v.source_stability,canvas_origin:o}});
  const origin={offset_x_mil:0,offset_y_mil:-100.5,manufacturing_origin_verified:false};
  show("pcb.export",withOrigin(origin),s,["X 0 mil · Y -100.5 mil","制造原点未核实"]);
  show("pcb.export",withOrigin(null),s,["两次均未取得完整偏移"]);
  show("pcb.export",withOrigin({...origin,manufacturing_origin_verified:true}),s,null);
  show("pcb.export",withOrigin({...origin,offset_y_mil:"private"}),s,null);
  assert.match(noDrill.children[0].className,/is-warn/);
  assert.doesNotMatch(noDrill.textContent,/钻孔单位声明/);
  const both={...check,zip_entries:7,recognized_drill_files:2,recognized_member_unit_counts:{mm:6},drill_unit_counts:{mm:2}};
  const withDrill=show("pcb.export",{...v,format_check:both},s,["钻孔单位声明毫米","钻孔坐标格式与孔位","层叠完整性均未核查"]);
  assert.doesNotMatch(withDrill.textContent,/未识别到钻孔文件/);
  for (const patch of [{drill_unit_counts:{}},{drill_unit_counts:{mm:1,inch:1}},{auxiliary_files_or_directories:0},
    {requested:{...both.requested,metallic_drilling_information:false}},{requested_drill_coverage_checked:true}])
    show("pcb.export",{...v,format_check:{...both,...patch}},s,null);
  for(const patch of [{recognized_member_unit_counts:{inch:4}},{recognized_member_unit_counts:{mm:4,inch:1}},
    {all_member_crcs_verified:false},{artwork_coordinate_format_counts:{X24Y24:4}}])
    show("pcb.export",{...v,format_check:{...check,...patch}},s,null);
  show("pcb.export",{...v,source_stability:{body_equal:false}},s,null);
});
test("error summaries follow the dispatched capability and actual Rust or bridge error",()=>{
  const req=apply({...editor,page_id:"p",pcb_id:"b",kind:"add_page",save:true});
  const err=(code,extra)=>Object.assign(new Error("host"),{code,...extra});
  const local={path:drive+"\\src",output:drive+"\\out\\资料.csv",scope:"project",format:"materials_csv"};
  const pcb={...editor,pcb_id:"b",output:drive+"\\out\\m.zip",format:"gerber_zip"};
  show("project.page_apply",err("page_partial"),req,["部分完成","后续步骤未核实"]);
  show("project.page_apply",err("page_partial"),apply({...req.request,kind:"rename_page"}),null);
  show("pcb.apply",err("save_failed"),req,["变更已读回","保存失败"]);
  show("schematic.apply",err("save_failed"),req,["图页保存失败"]);
  show("pcb.apply",err("outcome_unknown"),req,["结果不明确"]);
  show("pcb.apply",err("busy",{notSent:true}),req,["请求未派发"]);
  show("pcb.apply",err("busy"),req,null);
  show("file.design",err("output_unverified"),apply({project:{output_dir:drive+"\\new"}}),["可能已创建"]);
  show("file.export",err("verify_failed"),local,["已发布，读回未通过"]);
  const drawing={...editor,page_id:"p",output:drive+"\\out\\电源.pdf",format:"pdf"};
  const report={...drawing,format:"html",output:drive+"\\out\\电源.html"};
  for(const c of ["no_file","export_failed","drawing_archive","unexpected_format","too_large","export_revision_changed"])
    show("schematic.export",err(c),drawing,["原理图文件未发布","可能已保存","不能证明宿主保存"]);
  show("schematic.report",err("invalid_netlist"),report,["未能核实原生网表","可能已保存"]);
  show("schematic.report",err("verify_failed"),report,["文件已发布","读回未通过","可能已保存"]);
  show("schematic.export",err("export_unsupported"),drawing,["未调用原生导出接口"]);
  show("schematic.export",err("transfer_too_large"),drawing,["压缩后","可能已保存"]);
  show("schematic.report",err("transfer_mismatch"),report,["校验和","可能已保存"]);
  show("schematic.export",err("cli_timeout"),drawing,["未取得可核实","保存结果仍待核实"]);
  show("schematic.export",err("output_exists"),drawing,["未覆盖目标","保存状态"]);
  show("schematic.export",err("invalid_output"),drawing,["检查目标目录","宿主的保存状态"]);
  show("schematic.export",err("export_failed",{notSent:true}),drawing,null);
  show("pcb.export",err("no_file"),pcb,["未生成导出文件"]);
  show("pcb.export",err("pcb_origin_changed"),pcb,["未发布","画布原点偏移"]);
  show("file.export",err("no_file"),local,null);
  show("file.export",err("unsafe_csv_identity"),local,["物料明细未发布","图页、组件或源文件标识"]);
  show("file.export",err("page_unavailable"),local,["导出文件未发布","没有可用"]);
  show("pcb.export",err("gerber_declarations_unknown"),pcb,["未发布"]);
  show("pcb.export",err("no_file"),{output:pcb.output},null);
  show("file.export",err("unknown_code"),local,null);
  show("other.apply",err("save_failed"),req,null);
});
