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
function show(id,data,submitted,expected) {
  const {window,root}=createDom(script,"outcomes.js");
  const drawn=window.renderOutcome(root,id,data,submitted);
  assert.equal(drawn,Boolean(expected));
  if (!expected) assert.equal(root.children.length,0);
  else for (const fragment of expected) assert.ok(root.textContent.includes(fragment),root.textContent);
  assert.equal(findAll(root,n=>["a","button","script","img"].includes(n.localName)).length,0);
  return root;
}
test("schematic readback distinguishes saved, unsaved and save-only, with exact plan and original page",()=>{
  const req={...editor,page_id:"p",change:{kind:"replace_text",id:"t"}};
  const receipt={plan_id,page_id:"p",before_revision:digest,after_revision:digest,primitive_id:"t",
    operation:"replace_text",verified:true,state:"verified",saved:false,phase:"readback"};
  show("schematic.apply",receipt,apply(req),["尚未保存","原语标识","t"]);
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
    apply({project:request,page:"A",terminals:[{}]}),["端子数","实例标识"]);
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
  show("file.wiring",wiring,apply({...edit,change:{kind:"rename_wire",wire_id:"wire",old_net:"old",new_net:"new"}}),["导线标识","接线核对"]);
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
  show("pcb.export",csv,request,["文件中缺少单位证据","UTF-8"]);
  show("pcb.export",{...csv,format_check:{...csv.format_check,coordinate_units_evidence:"file_confirms_mm"}},request,["文件确认毫米"]);
  show("pcb.export",{...csv,editor:{...editor,project_id:"wrong"}},request,null);
  const schematic={editor,page:{id:"p"},bytes:12,sha256:digest,verified:true,output,format:"csv"};
  show("schematic.export",schematic,{...request,page_id:"p",format:"csv"},["其他图页"]);
  show("schematic.export",{...schematic,format:"gerber_zip"},{...request,page_id:"p",format:"gerber_zip"},null);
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
  show("pcb.export",err("no_file"),pcb,["未生成导出文件"]);
  show("file.export",err("no_file"),local,null);
  show("file.export",err("unsafe_csv_identity"),local,["物料明细未发布","图页、组件或源文件标识"]);
  show("file.export",err("page_unavailable"),local,["导出文件未发布","没有可用"]);
  show("pcb.export",err("gerber_declarations_unknown"),pcb,["未发布"]);
  show("pcb.export",err("no_file"),{output:pcb.output},null);
  show("file.export",err("unknown_code"),local,null);
  show("other.apply",err("save_failed"),req,null);
});
