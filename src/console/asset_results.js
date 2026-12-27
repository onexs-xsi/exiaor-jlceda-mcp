(() => {
  'use strict';
  const obj = x => !!x && typeof x==='object' && !Array.isArray(x);
  const text = x => typeof x==='string' && !!x.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(x);
  const key = x => typeof x==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(x);
  const count = n => Number.isSafeInteger(n) && n>=0;
  const known = (dict,k) => typeof k==='string' && Object.hasOwn(dict,k);
  const types = {device:'器件',symbol:'符号',footprint:'封装',model:'三维模型'};
  const roles = {project:'工程库',system:'系统库'};
  const states = {available:'已取得库标识',ambiguous:'库标识冲突',unavailable:'未取得库标识'};
  const links = {declared:'已声明同库标识',unqualified:'未注明所属库',outside_scope:'关联指向库外',
    not_reported:'未报告关联',inconsistent:'标识不完整或矛盾'};
  const references = {present:'已从工程库读取',missing_reference:'缺少引用',invalid_reference:'引用无效或重复',
    project_library_unavailable:'工程库不可用',unavailable:'未读到对象',identity_mismatch:'身份不符',
    invalid_geometry:'几何不完整',unit_unresolved:'单元未确认'};
  const attributes = {present:'已记录',absent:'未记录',ambiguous:'重复',empty:'空值',invalid:'无效'};
  const numbers = {reference_disagreement:'引用不一致',invalid_numbers:'包含无效编号',unavailable:'资料不足',
    pad_only:'仅有焊盘',no_live_pin:'缺在图引脚',no_symbol_pin:'缺符号引脚',multiple_pins:'多个引脚',
    no_pad:'缺焊盘',multiple_pads:'多个焊盘',ambiguous_id:'标识不唯一或缺失',one_each:'各一项'};
  const show = x => typeof x==='boolean'?(x?'是':'否'):Number.isFinite(x)?String(x):
    !text(x)?'—':/^\s*(?:data|file|https?):|[\\]|^[a-z]:\/|^\.{0,2}\/\S*\/|\S@\S+\.\S|[a-z0-9+/]{80}/i.test(x)?'已省略':
      x.length>160?x.slice(0,159)+'…':x;
  const cell = (...args) => args.map(show);
  const table = (m,title,headers,rows) => Object.assign(m,{title,headers,rows});
  const coords = r => [r.x,r.y].every(Number.isFinite)?'('+r.x+', '+r.y+')':'坐标未知';
  const angle = r => Number.isFinite(r.rotation)?r.rotation+'°':'转角未知';

  function paged(m,v,a) {
    const limit=a.limit??20,n=v.items.length;
    if(!count(v.offset) || v.offset!==(a.offset??0) || !count(v.total) || !count(limit) ||
       limit<1 || limit>100 || n!==Math.max(0,Math.min(limit,v.total-v.offset)) ||
       v.next_offset!==(v.offset+n<v.total?v.offset+n:null)) return false;
    m.range='共 '+v.total+' 项'+(n && n<v.total?' · '+(v.offset+1)+'–'+(v.offset+n):'');
    if(!n && v.total) m.notes.push('起始位置已超出结果范围。');
    else if(!n && v.available!==false) m.notes.push('此视图没有条目。');
    return true;
  }

  function libraries(m,v) {
    const rows=v.items;
    if(rows.length!==2 || rows[0].role!=='project' || rows[1].role!=='system' ||
       !rows.every(r=>known(states,r.status) && (r.status==='available'?key(r.library_id):r.library_id===null)) ||
       (rows[0].library_id && rows[0].library_id===rows[1].library_id)) return null;
    m.range='仅查询库标识';
    m.notes.push('只列当前工程库和系统库。取得标识不代表有权访问每一类对象。搜索或读取详情时客户端可能联网。');
    if(rows.some(r=>r.status!=='available')) m.warnings.push('未确定库标识的行不能用于搜索。');
    return table(m,'可查询的器件库',['范围','状态','库标识'],rows.map(r=>[cell(roles[r.role]),cell(states[r.status]),cell(r.library_id)]));
  }

  function search(m,v,a) {
    const page=a.page??1,size=a.page_size??10,n=v.items.length;
    const precise=a.properties!=null;
    if(precise){
      const fields=['name','part_number','supplier_id','value','symbol_name','footprint_name'];
      if(v.search_mode!=='properties' || v.role!=='system' || v.asset_type!=='device' || a.query!=null ||
         !obj(a.properties) || !Object.values(a.properties).some(text) ||
         Object.entries(a.properties).some(([k,x])=>!fields.includes(k) || x!=null && (!text(x) || x!==x.trim() || [...x].length>128))) return null;
    } else if(!text(a.query) || (v.search_mode??'keyword')!=='keyword') return null;
    if(!count(page) || !page || page!==v.page || !count(size) || size<1 || size>50 ||
       size!==v.page_size || n>size || v.may_have_more!==(n===size) ||
       !v.items.every(r=>key(r.id)) || new Set(v.items.map(r=>r.id)).size!==n) return null;
    m.range='第 '+page+' 页 · '+n+' 项'+(v.may_have_more?' · 可能还有下一页':'');
    m.notes.push('仅展示原生'+(precise?'属性检索':'关键词搜索')+'的当前页。请按对象标识核对详情。');
    if(!n) m.notes.push('本页没有候选。');
    const device=v.asset_type==='device';
    return table(m,types[v.asset_type]+'候选',device?['器件 / 料号','型号 / 厂商','标识']:['名称','标识'],
      v.items.map(r=>device?[cell(r.name,r.part),cell(r.model,r.manufacturer),cell(r.id)]:[cell(r.name),cell(r.id)]));
  }

  function geometry(m,v,live=false) {
    const pad=v.view==='pads';
    const name=pad?'封装局部焊盘':live?'图页引脚':'符号局部引脚';
    if(!v.items.every(r=>r.number_status==='present'?text(r.number):
       ['unnumbered','invalid'].includes(r.number_status) && r.number===null)) return null;
    m.notes.push((live?'图页坐标':pad?'以封装锚点为原点，未叠加板上姿态':'以符号锚点为原点')+
      '，坐标和尺寸单位为 '+(pad?'mil':'10 mil')+'，角度单位为度。');
    if(v.items.some(r=>r.number_status==='invalid')) m.warnings.push('本页有无法识别的编号，不能视为未编号。');
    return table(m,name,['编号 / 标识','坐标 / 角度',pad?'宽 × 高 / 孔金属化':'引脚名 / '+(live?'禁连':'长度')],
      v.items.map(r=>[
        cell(r.number_status==='present'?r.number:r.number_status==='unnumbered'?'未编号':'编号无效',r.id),
        cell(coords(r),angle(r)),
        pad?cell([r.width,r.height].every(Number.isFinite)?r.width+' × '+r.height:'尺寸未知',r.plated):
          cell(r.name,live?r.no_connect:r.length)
      ]));
  }

  // A summary may expand into several visible rows. Bind each row to its own
  // read-only destination instead of interpreting it as an index in v.items.
  function detail(m,v,a) {
    const t=v.asset_type,asset=v.asset;
    if(!key(a.id) || asset?.id!==a.id || v.view!==(a.view??'summary') || !paged(m,v,a)) return null;
    m.subject+=' · '+show(asset.name)+' · '+asset.id;
    if(v.identity_evidence==='project_search'){
      if(v.role!=='project'||v.library_id!=='project'||t!=='device'||v.view!=='summary')return null;
      m.warnings.push('未取得独立器件详情。下方信息来自当前工程库中唯一匹配该器件标识的清单项。');
    }else if(v.identity_evidence==='project_search_and_get'){
      if(v.role!=='project'||v.library_id!=='project'||t==='model'||!text(asset.name))return null;
      m.notes.push('已对照当前工程库清单与详情中的名称、标识和归属信息。');
    }else if(v.identity_evidence!=null&&v.identity_evidence!=='get')return null;
    if(v.view!=='summary') {
      if(v.units?.rotation!=='deg' || (v.view==='pins'?
        t!=='symbol' || v.units.symbol!=='10 mil' || a.sub_part!=null && a.sub_part!==asset.selected_sub_part:
        v.view!=='pads' || t!=='footprint' || v.units.footprint!=='mil' || a.sub_part!=null)) return null;
      if(asset.selected_sub_part) m.subject+=' · 单元 '+show(asset.selected_sub_part);
      return geometry(m,v);
    }
    if(v.total!==1 || a.sub_part!=null || v.units!==null) return null;
    const row=v.items[0];
    if(!row) return table(m,types[t]+'详情',[],[]);
    if(row.id!==asset.id || row.name!==asset.name) return null;
    m.range='单项详情';
    const target={asset_type:t,id:a.id,library_id:v.library_id};
    if(t==='model'){
      m.notes.push('只读模型标识和可展示名称，未加载模型文件，未核对尺寸、方向或装配。');
      return table(m,'三维模型资料',['名称','模型标识'],[[cell(row.name),cell(row.id)]]);
    }
    if(t==='symbol'){
      const list=row.sub_parts,n=row.sub_part_count;
      if(n===null && list===null) {
        m.warnings.push('未取得单元列表，无法确认要查看的引脚。');
        return table(m,'符号单元',[],[]);
      }
      if(!count(n) || !Array.isArray(list) || list.length!==Math.min(256,n) ||
         row.sub_parts_truncated!==(n>256)) return null;
      const names=n?list:[null];
      if(n>256) m.warnings.push('只返回前 256 个单元，无法确认名称唯一性。');
      m.range=n?'共 '+n+' 个单元':'未列子单元';
      const rows=names.map((s,i)=>{
        const blank=!n || n===1 && s==='';
        const usable=blank || n<=256 && text(s) && [...s].length<=160 && list.indexOf(s)===list.lastIndexOf(s);
        if(usable) m.targets[i]={...target,view:'pins',...(blank?{}:{sub_part:s})};
        return [cell(blank?'未命名':s),cell(usable?(blank?'读取时核对单元':'按此名称读取'):'名称缺失、重复或未能核实')];
      });
      return table(m,'符号单元',['单元','引脚查询'],rows);
    }
    const rows=[];
    if(t==='device'){
      m.notes.push('料号 '+show(row.part)+' · 型号 '+show(row.model)+' · 厂商 '+show(row.manufacturer));
      if(v.role==='project' && v.library_id==='project' &&
          row.symbol?.status==='declared' && row.footprint?.status==='declared')
        m.notes.push('工程库标识与对象归属可能不同。可先用两次工程几何读取核对端子编号，不能据此确认库归属或实际绑定。');
    }
    else {
      m.targets[0]={...target,view:'pads'};
      rows.push([cell('封装焊盘'),cell('需单独读取几何'),cell(a.id)]);
    }
    m.notes.push('仅展示关联声明，尚未核实目标。库外引用不提供跳转。');
    for(const [type,r] of t==='device'?[['symbol',row.symbol],['footprint',row.footprint]]:[['model',row.model_3d]]){
      if(!known(links,r?.status) || (r.status==='declared'?!key(r.id):r.id!=null)) return null;
      if(r.status==='declared') m.targets[rows.length]={asset_type:type,id:r.id,library_id:v.library_id,view:'summary'};
      rows.push([cell(types[type]),cell(links[r.status]),cell(r.id)]);
    }
    return table(m,types[t]+'与关联对象',['对象','状态','标识'],rows);
  }

  function instance(m,v,a) {
    const p=v.instance,s=v.summary,refs=v.references,u=v.units;
    if(!text(a.id) || p?.id!==a.id || !text(a.page_id) || v.page?.id!==a.page_id ||
       !obj(s) || !obj(refs) || typeof v.available!=='boolean' || v.view!==(a.view??'summary') ||
       u?.pins!=='10 mil' || u.symbol_pins!=='10 mil' || u.pads!=='mil' || u.rotation!=='deg' ||
       !paged(m,v,a) || !v.available && v.total!==0) return null;
    const lists=['pins','symbol_pins','pads'];
    if(!lists.every(k=>s[k]===null || count(s[k]?.total)) || !count(s.numbers) ||
        lists.includes(v.view) && (v.available!==(s[v.view]!==null) || v.total!==(s[v.view]?.total??0)) ||
        v.view==='numbers' && (v.available!==lists.some(k=>s[k]!==null) || v.total!==s.numbers)) return null;
    m.subject+=' · '+show(v.page.name)+' · '+show(p.designator)+' · '+show(p.id);
    if(p.unit) m.subject+=' · 单元 '+show(p.unit);
    m.facts=[['在图引脚',show(s.pins?.total)],['符号引脚',show(s.symbol_pins?.total)],
      ['封装焊盘',show(s.pads?.total)],['不同编号',show(s.numbers)]];
    m.notes.push('只读当前图页和工程库。范围限已放置单元，不能据此确定原始来源、连通性或装配。');
    if(!v.available) m.warnings.push('此视图没有可核实的资料，不能据此认定数量为零。');
    if(s.different_positions || s.positions_unknown) m.warnings.push('图页引脚与符号投影坐标不一致 '+show(s.different_positions)+
        ' 个编号，位置未知 '+show(s.positions_unknown)+' 个编号。');
    if(v.view==='summary'){
      if(!v.available || v.total!==1) return null;
      m.range='实例摘要';
      const rows=[];
      if(!v.items.length) return table(m,'实例与工程库',[],[]);
      const reported={project:'工程库',non_project:'非工程库',unknown:'库未明'};
      for(const type of ['device','symbol','footprint']){
        const r=refs[type],attr=r?.page_attribute;
        if(!known(references,r?.status) || !known(attributes,attr?.status) || !known(reported,r.reported_library)) return null;
        const lookup=r.lookup_id,lib=v.project_library_id,live=r.reported;
        const conflict=r.id_agreement===false || (text(live?.id) && text(attr.id) && attr.id!==live.id);
        const direct=attr.status==='present' && attr.id===lookup;
        const observed=type==='footprint' && r.association_basis==='getter_only';
        const bound=key(lib) && key(lookup) && r.project_item?.library_id===lib && r.project_item?.id===lookup;
        const fallback=observed?(['empty','absent'].includes(attr.status) && live?.id===lookup && bound):
          attr.status==='absent' && r.reported_library==='project' && live?.library_id===lib && live?.id===lookup;
        if(observed)m.notes.push('图页未声明有效封装标识。'+(bound?'实例报告的标识在工程库中可查，仍需复核实际关联。':
          '仅取得实例报告的标识，未确认工程库对象。'));
        if(conflict) m.warnings.push(types[type]+'的图页记录与现场标识不一致。');
        const identified=type==='device'?v.project_device?.id===lookup:!!s[type==='symbol'?'symbol_pins':'pads'];
        if(!conflict && r.status==='present' && key(lookup) && key(lib) && (direct || fallback) && identified) {
          m.targets[rows.length]={library_id:lib,asset_type:type,id:lookup,view:'summary'};
        }
        rows.push([cell(types[type],references[r.status]),cell(attr.id,attributes[attr.status]),
          cell(live?.id,reported[r.reported_library]),cell(lookup,...(observed?[bound?'仅实例报告 · 同标识对象已核实':'仅实例报告']:[]))]);
      }
      return table(m,'实例与工程库',['对象 / 读取状态','图页属性','现场报告 / 库','工程库查询标识'],rows);
    }
    if(v.view==='numbers'){
      if(!v.items.every(r=>text(r.number) && known(numbers,r.status))) return null;
      m.notes.push('按编号逐项计数。坐标仅对可确认的四分之一圈整数倍姿态进行投影比较。');
      return table(m,'编号对应情况',['编号 / 状态','在图 / 符号 / 焊盘','图页与投影坐标一致'],
        v.items.map(r=>[cell(r.number,numbers[r.status]),cell([r.pins,r.symbol_pins,r.pads].map(show).join(' / ')),
          cell(r.position_agrees==null?'未核实':r.position_agrees)]));
    }
    if(v.view==='attributes'){
      if(!v.items.every(r=>['present','value_omitted'].includes(r.status))) return null;
      return table(m,'图页直接属性',['名称','值','属性标识'],v.items.map(r=>[
        cell(r.key),cell(r.status!=='present' || !text(r.key) || /3D Model|password|token|secret|密钥|密码/i.test(r.key)?
          '已省略':r.value===''?'空字符串':r.value),cell(r.id)]));
    }
    return lists.includes(v.view)?geometry(m,v,v.view==='pins'):null;
  }

  const specStatus={unavailable:'缺少可比值',different_dimension:'量纲不同',same_quantity:'换算后相同',
    different_quantity:'数值或范围不同',same_reported_value:'报告值相同',different_reported_value:'报告值不同'};
  const pairStatus={unavailable:'几何缺失',invalid_numbers:'含无效编号',no_entries:'双方均无此编号',
    multiple:'一侧或双方重号',right_only:'仅右侧',left_only:'仅左侧',different:'有差异',
    same_fields:'所查字段相同',incomplete:'字段不全',ambiguous_id:'标识不唯一或缺失'};
  const fieldNames={x:'横坐标',y:'纵坐标',rotation:'角度',width:'宽',height:'高',shape:'形状',type:'类型',
    plated:'孔金属化',layers:'层列表',hole_diameter:'孔径',length:'长度',name:'引脚名',direction:'电气方向'};
  function candidate(d,a) {
    if(!obj(d) || !key(a?.device_id) || d.device_id!==a.device_id || !text(a.expected_part) ||
       !/^C\d+$/.test(d.part) || d.part!==a.expected_part.toUpperCase() || d.datasheet?.content_read!==false ||
       !['declared_https','not_reported','omitted'].includes(d.datasheet.status)) return false;
    if(a.sub_part!=null) return text(a.sub_part) && d.selected_sub_part===a.sub_part;
    return d.selected_sub_part===(d.sub_part_count===1?d.sub_parts?.[0]??null:null);
  }
  function compare(m,v,a) {
    const s=v.summary;
    const attrs=a.attributes??[];
    if(v.source!=='system' || !key(v.library_id) || !obj(s) || !count(s.numbers) ||
       !candidate(v.left,a.left) || !candidate(v.right,a.right) ||
       !Array.isArray(v.attributes) || !Array.isArray(attrs) || v.attributes.length!==attrs.length ||
       !attrs.every((k,i)=>text(k) && k===v.attributes[i]) || v.units?.pins!=='10 mil' || v.units.pads!=='mil' ||
       v.units.rotation!=='deg' || v.view!==(a.view??'summary') || !paged(m,v,a)) return null;
    const sides=['left','right'];
    for(const k of sides){
      for(const [group,kind] of [['pins','symbol'],['pads','footprint']]){
        const hit=v[k][kind];
        if(!text(hit?.status) || (hit.status==='present'?!key(hit.id) || !count(s[group]?.[k]?.total):s[group]?.[k]!==null)) return null;
        if(hit.status!=='present') m.warnings.push((k==='left'?'左侧':'右侧')+types[kind]+' · '+
          (known(references,hit.status)?references[hit.status]:known(links,hit.status)?links[hit.status]:
            hit.status==='too_large'?'几何条目过多':'几何无法核对'));
      }
    }
    m.subject+=' · 系统库 '+v.library_id+' · 左 '+v.left.part+' / 右 '+v.right.part;
    m.facts=[['所选规格',String(attrs.length)],['不同编号',String(s.numbers)],
      ['引脚数（左 / 右）',sides.map(k=>show(s.pins[k]?.total)).join(' / ')],
      ['焊盘数（左 / 右）',sides.map(k=>show(s.pads[k]?.total)).join(' / ')]];
    m.notes.push('只读系统库，可能联网。数据手册仅核对链接声明，未获取正文。未查实时库存、价格或可采购量。');
    m.notes.push('比较所选符号单元和整个封装的局部字段，不能证明电气兼容、可替换或可装配。');
    if(v.view==='summary'){
      if(v.total!==1) return null;
      m.range='双候选';
      const entry=d=>cell(d.name,d.device_id);
      const ref=(d,k)=>cell(d[k].id,k==='symbol'?'单元 '+show(d.selected_sub_part):'整个封装');
      const sheet=d=>cell(({declared_https:'有链接声明，未访问',omitted:'已省略',not_reported:'未报告'})[d.datasheet.status]);
      const line=(name,fn)=>[cell(name),fn(v.left),fn(v.right)];
      return table(m,'系统器件对照',['项目','左侧 · '+v.left.part,'右侧 · '+v.right.part],v.items.length?[
        line('器件 / 标识',entry),line('型号 / 厂商',d=>cell(d.model,d.manufacturer)),
        line('符号',d=>ref(d,'symbol')),line('封装',d=>ref(d,'footprint')),line('数据手册',sheet)
      ]:[]);
    }
    if(v.view==='specs'){
      if(v.total!==attrs.length || !v.items.every((r,i)=>r.key===attrs[v.offset+i] && known(specStatus,r.status))) return null;
      m.notes.push(attrs.length?'只有受支持的带单位十进制数或范围才会换算。文字差异不表示性能差异。':'未选择规格，请在 attributes 中指定库属性名。');
      return table(m,'指定规格对照',['属性','左侧','右侧','对照'],v.items.map(r=>[
        cell(r.key),cell(r.left),cell(r.right),cell(specStatus[r.status])]));
    }
    if(v.view!=='terminals' || v.total!==s.numbers || !v.items.every(r=>text(r.number) &&
       [r.pins,r.pads].every(p=>known(pairStatus,p?.status) && Array.isArray(p.different_fields) && Array.isArray(p.unavailable_fields)))) return null;
    m.notes.push('引脚局部坐标和长度单位为 10 mil，焊盘为 mil，角度单位为度。重号未强行配对。');
    const result=p=>{
      const fields=keys=>keys.map(k=>known(fieldNames,k)?fieldNames[k]:'其他字段').join('、');
      const details=[];
      if(p.different_fields.length)details.push('差异 · '+fields(p.different_fields));
      if(p.unavailable_fields.length)details.push('缺失 · '+fields(p.unavailable_fields));
      return cell(pairStatus[p.status],show(p.left_count)+' / '+show(p.right_count),...details);
    };
    return table(m,'各编号的局部差异',['编号','引脚 · 左 / 右','焊盘 · 左 / 右'],v.items.map(r=>[
      cell(r.number),result(r.pins),result(r.pads)]));
  }

  function select(m,v,a) {
    const names={matched:'符合',unknown:'证据不足',conflict:'不符'};
    const fields={manufacturer:'厂商',package:'封装',model:'型号',pins:'引脚数',pads:'焊盘数'};
    const ops={within:'落入',covers:'覆盖',eq:'等于',gte:'至少',lte:'至多'};
    const matches=(rules,input)=>Array.isArray(rules) && Array.isArray(input) && rules.length===input.length &&
      rules.every((r,i)=>obj(r) && obj(input[i]) && known(ops,r.op) && text(r.value) &&
        (r.field==='spec'?text(r.key):known(fields,r.field)) &&
        ['field','key','op','value','tolerance_key'].every(k=>(r[k]??null)===(input[i][k]??null)));
    if (v.source!=='system' || !key(v.library_id) || !Array.isArray(a.candidates) ||
        a.candidates.length!==v.items.length || v.items.length<1 || v.items.length>8 ||
        !matches(v.requirements,a.requirements) || !matches(v.preferences,a.preferences??[]) ||
        !v.requirements.length || v.requirements.length+v.preferences.length>12 ||
        !Object.keys(names).every(k=>v.items.filter(r=>r.status===k).length===v.summary?.[k])) return null;
    const rows=[],seen=new Set();
    const render=(rules,evidence)=>rules.map((rule,i)=>{
      const r=evidence[i], value=show(r.observed)+(r.tolerance!=null?' '+show(r.tolerance):'');
      return show(rule.key??fields[rule.field])+' '+ops[rule.op]+' '+show(rule.value)+' · '+value+' · '+names[r.status];
    });
    for(const r of v.items){
      const i=r.candidate_index, c=a.candidates[i];
      if (!count(i) || seen.has(i) || !key(c?.device_id) || c.device_id!==r.device_id ||
          !text(c.expected_part) || c.expected_part.toUpperCase()!==r.expected_part ||
          (c.sub_part??null)!==(r.sub_part??null) || !known(names,r.status) || !count(r.preference_matches)) return null;
      seen.add(i);
      const first=cell(r.expected_part,r.device_id,...(r.selected_sub_part?[r.selected_sub_part]:[]));
      if (r.identity_verified===false) {
        if (r.status!=='unknown' || r.preference_matches!==0 || !text(r.issue) || r.declarations!=null) return null;
        rows.push([first,cell('身份未核实',r.issue),cell('—'),cell('证据不足')]);
        continue;
      }
      if (r.identity_verified!==true || c.sub_part!=null && r.selected_sub_part!==c.sub_part ||
          !['requirements','preferences'].every(k=>Array.isArray(r[k]) && r[k].length===v[k].length &&
            r[k].every(x=>known(names,x?.status))) ||
          r.preferences.filter(x=>x.status==='matched').length!==r.preference_matches) return null;
      const status=r.requirements.some(x=>x.status==='conflict')?'conflict':
        r.requirements.some(x=>x.status==='unknown')?'unknown':'matched';
      if (status!==r.status) return null;
      const d=r.declarations, sheets={declared_https:'附手册链接',not_reported:'无手册声明',omitted:'手册链接已过滤'};
      if (!obj(d) || d.stock_verified!==false || d.price_verified!==false ||
          d.datasheet?.content_read!==false || !known(sheets,d.datasheet.status))return null;
      if (text(d.manufacturer) || text(d.model))first.push([d.manufacturer,d.model].filter(text).map(show).join(' · '));
      if (text(d.package))first.push('封装 '+show(d.package));
      if (text(d.supplier))first.push('供应商 '+show(d.supplier));
      first.push(sheets[d.datasheet.status]);
      rows.push([first,render(v.requirements,r.requirements),v.preferences.length?
        [r.preference_matches+' / '+v.preferences.length,...render(v.preferences,r.preferences)]:cell('无偏好条件'),cell(names[r.status])]);
    }
    m.range='共 '+rows.length+' 个候选';
    m.facts=Object.entries(names).map(([k,title])=>[title,String(v.summary[k])]);
    m.notes.push('必选条件决定分组，偏好只影响组内顺序。未查库存、价格或手册正文。更换前请另行核对引脚和封装。');
    return table(m,'系统器件选型',['料号 / 单元','必选条件与库中声明','偏好条件','结论'],rows);
  }

  function binding(m,v,a) {
    const labels={matched:'编号一一对应',unknown:'无法确定',missing_pin:'缺少引脚',missing_pad:'缺少焊盘',
      multiple_pins:'引脚重号',multiple_pads:'焊盘重号',multiple_both:'两侧均重号',mechanical_candidate:'疑似机械孔',
      test_pad:'测试焊盘',marker:'标记',unknown_pad:'焊盘类型不明',compound_pin:'复合引脚号',compound_pad:'复合焊盘号',
      unnumbered_pin:'引脚无编号',unnumbered_pad:'焊盘无编号',invalid_pin:'引脚编号无效',invalid_pad:'焊盘编号无效'};
    const s=v.summary,u=v.sub_parts,geometry=v.scope==='project_geometry',metadata=v.metadata;
    if (v.scope!==(a.scope??'project_assets') || !geometry && v.scope!=='project_assets' ||
        v.association_verified!==false || v.observation_count!==(geometry?2:1) || geometry && v.library_id!=='project' ||
        !['symbol_library_match','footprint_library_match'].every(k=>typeof metadata?.[k]==='boolean'&&(geometry||metadata[k])) ||
        v.source!=='project' || !['library_id','symbol_id','footprint_id'].every(k=>key(a[k]) && a[k]===v[k]) ||
        !Array.isArray(u) || u.length>32 || !u.every(text) || new Set(u).size!==u.length ||
        (a.sub_parts!=null?(!Array.isArray(a.sub_parts) || a.sub_parts.length!==u.length || !u.every(n=>a.sub_parts.includes(n))):u.length>1) ||
        !/^[a-f0-9]{64}$/.test(v.mapping_sha256) || a.expected_mapping_sha256!=null && a.expected_mapping_sha256!==v.mapping_sha256 ||
        !obj(s) || !['pins','pads','matched','conflicts','unknown','empty_units','missing_or_repeated_ids'].every(k=>count(s[k])) ||
        s.matched+s.conflicts+s.unknown!==v.total || v.status!==(s.conflicts?'conflict':s.matched>0 && s.matched===v.total && !s.empty_units?'matched':'unknown') ||
        !paged(m,v,a)) return null;
    const rows=[];
    for(const r of v.items) {
      if (!known(labels,r.status) || !['pin','pad'].every(k=>{
        const samples=r[k+'s'],n=r[k+'_count'];
        return count(n) && Array.isArray(samples) && samples.length===Math.min(n,4) &&
          r['omitted_'+k+'s']===n-samples.length && samples.every(x=>obj(x) &&
            (k==='pin'?count(x.unit) && x.unit<Math.max(1,u.length):x.unit===null));
      })) return null;
      const sample=(k,items)=>[r[k+'_count']+' 个',...items.map(x=>(x.unit==null?'':show(u[x.unit]??'默认单元')+' · ')+show(x.id)),
        ...(r['omitted_'+k+'s']?['另有 '+r['omitted_'+k+'s']+' 个']:[])];
      rows.push([cell(r.number),sample('pin',r.pins),sample('pad',r.pads),cell(labels[r.status])]);
    }
    m.facts=[['引脚',show(s.pins)],['焊盘',show(s.pads)],['对应',show(s.matched)],['冲突',show(s.conflicts)],['待核对',show(s.unknown)]];
    if (s.empty_units) m.warnings.push('有 '+s.empty_units+' 个单元没有引脚记录。');
    if (s.missing_or_repeated_ids) m.warnings.push('有 '+s.missing_or_repeated_ids+' 项标识缺失或重复。');
    if(geometry){
      m.facts.push(['工程几何','两次读取一致']);
      const unmatched=[metadata.symbol_library_match?'':'符号',metadata.footprint_library_match?'':'封装'].filter(Boolean);
      if(unmatched.length)m.warnings.push(unmatched.join('、')+'的元数据报告其它库。编号对应不能证明跨库来源或实际绑定。');
    }
    m.notes.push('只核对工程库内的声明编号。未建立绑定，也未验证封装尺寸或电气兼容性。');
    return table(m,'工程库引脚与焊盘',['编号','符号引脚','封装焊盘','核对结果'],rows);
  }

  function assetResult(id,v,a) {
    const e=v?.editor;
    if(!obj(v) || !obj(a) || !obj(e) || v.issue || v.code || v.error || v.ok===false ||
       !text(e.project) || e.project!==a.project || !text(e.project_id) || e.project_id!==a.project_id ||
       !text(e.window_id) || !/^[a-f0-9]{64}$/.test(e.window_id) || a.window_id!=null && a.window_id!==e.window_id ||
       !text(v.observed_at) || !Array.isArray(v.items) || v.items.length>100 || !v.items.every(obj)) return null;
    const m={subject:show(e.project),range:'',facts:[],warnings:[],notes:[],targets:[]};
    if(id==='parts.instance') return instance(m,v,a);
    if(id==='parts.libraries') return libraries(m,v);
    if(id==='parts.compare') return compare(m,v,a);
    if(id==='parts.select') return select(m,v,a);
    if(id==='parts.binding') return binding(m,v,a);
    if(!known(roles,v.role) || !key(v.library_id) || v.library_id!==a.library_id ||
       !known(types,v.asset_type) || v.asset_type!==a.asset_type) return null;
    m.subject+=' · '+roles[v.role]+' '+v.library_id;
    m.notes.push('只读指定库，客户端可能联网。未写入库或放置器件。');
    if(id==='parts.assets') return search(m,v,a);
    return id==='parts.asset'?detail(m,v,a):null;
  }
  if(typeof window==='undefined') module.exports={assetResult};
  else globalThis.assetResult=assetResult;
})();
