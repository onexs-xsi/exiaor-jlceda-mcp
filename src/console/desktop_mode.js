// Only the console may change the desktop adapter or grant access to a live project.
// All labels and component attributes from EDA are inserted as plain text.
(() => {
  'use strict';
  const phases = {
    cli:'按需连接', idle:'尚未配对', pairing:'等待插件连接', pending:'待核对工程',
    ready:'已连接 · 按需读取', other:'其他中控台管理中', unavailable:'状态不可用'
  };
  const date = seconds => Number.isFinite(seconds)
    ? new Date(seconds * 1000).toLocaleString('zh-CN', {hour12:false}) : '时间未提供';
  const field = value => value == null ? '未返回' : value === '' ? '空值' : String(value);
  // Keep untrusted labels on one line in the plain-text confirmation dialog.
  const quoted = value => JSON.stringify(String(value)).replace(/[\u2028-\u202e\u2066-\u2069]/g,
    char=>'\\u'+char.charCodeAt(0).toString(16));
  const messages = {
    desktop_busy:'仍有桌面操作或插件会话。请等待任务结束，或先在发起配对的中控台断开。',
    desktop_changed:'桌面模式已变化，请刷新状态并重新选择目标。',
    comparison_scope:'请读取图纸目录，确认工程有原理图并选择一张 PCB。',
    review_required:'待核对写入已变化。请刷新状态，在原工程核对后再切换。',
    plugin_inactive:'只读插件尚未启用，请在桌面连接中核对当前模式。',
    stale_revision:'图纸或查询条件已变化，请重新查询。',
    unknown_document:'请在 EDA 激活原理图或 PCB，或读取目录后指定一张图纸。',
    project_changed:'工程已变化。请在目标工程中重新连接。',
    plugin_unsupported:'当前编辑器未提供本次读取需要的接口。',
    plugin_timeout:'插件查询超时，请检查 EDA 窗口和连接状态。',
    plugin_too_large:'读取结果过大，请缩小查询范围或指定一张图纸。',
    plugin_read_failed:'EDA 未能完成读取，请检查图纸和插件状态。',
    stale_session:'插件连接已变化，请核对当前连接并重新查询。',
    invalid_plugin_reply:'插件返回的信息不完整，请核对连接与插件版本。',
    plugin_unavailable:'未连接到已授权的插件，请在桌面连接中核对。'
  };
  const errorText = e => Object.hasOwn(messages,e.code) ? messages[e.code] : e.message;
  const kind = doc => doc?.kind === 'pcb' ? 'PCB' : doc?.kind === 'schematic' ? '原理图' : '图纸';
  const kindNames = {wire:'导线',netflag:'网络标记',netport:'网络端口',netlabel:'网络标签',
    line:'直线',arc:'圆弧',via:'过孔',pour:'铺铜'};
  const category = key => Object.hasOwn(kindNames,key)?kindNames[key]+' ('+key+')':key;
  const hasId = id => typeof id==='string' && !!id.trim();
  const scopeLine = list => list.length+' 张图纸 · '+list.filter(d=>d.kind==='schematic').length+
    ' 张原理图 · '+list.filter(d=>d.kind==='pcb').length+' 张 PCB';

  window.createDesktopMode = ({call, confirm, notify, go, copyText, element:el, button, glyph,
                               line, titlebar, panel, changed}) => {
    let current = {phase:'unavailable'}, code = '', changing = false, revision = 0;
    function accept(reply) {
      const {code:pairedCode, ...state} = reply;
      if (!Number.isSafeInteger(state.generation) ||
          !(state.mode === 'cli' && state.phase === 'cli' ||
            state.mode === 'plugin' && ['idle','pairing','pending','ready','other'].includes(state.phase)) ||
          ['pending','ready'].includes(state.phase) &&
            (!state.owner || !hasId(state.session_id) || !hasId(state.project?.id))) {
        throw new Error('无法识别桌面连接状态。');
      }
      const previous = current;
      if (state.phase !== 'pairing' || !state.owner) code = '';
      else if (pairedCode) code = pairedCode;
      current = state;
      if (pairedCode || state.project?.id!==previous.project?.id || state.project?.name!==previous.project?.name ||
          ['generation','phase','owner','session_id','expires_at','review_id','unresolved','problem']
          .some(k => state[k] !== previous[k])) {
        changed(previous, state);
      }
    }
    async function refresh() {
      if (changing) return;
      const ticket = ++revision;
      try {
        const next = await call('desktop_status');
        if (ticket === revision) accept(next);
      } catch {
        if (ticket !== revision || current.phase === 'unavailable') return;
        const previous = current;
        current = {phase:'unavailable'};
        code = '';
        changed(previous, current);
      }
    }
    async function request(root, state, op, args, prompt) {
      if (changing || !root.isConnected) return;
      changing = true;
      ++revision;
      try {
        if (prompt && !await confirm(...prompt)) return;
        if (op === 'desktop_switch' && state.mode === 'cli' && state.unresolved > 0) {
          if (!state.review_id) throw new Error('缺少核对标识，请刷新并检查本机操作记录。');
          if (!await confirm('已在原工程核对全部写入结果？',
              '仍有 '+state.unresolved+' 笔 CLI 写入未核实。请在原 EDA 工程逐项核对。尚未完成时，请取消切换。\n\n确认表示你已完成核对并继续切换。此操作不会重发写入或改动回执。')) return;
          args.reviewed = state.review_id;
        }
        if (!root.isConnected || state.generation !== current.generation ||
            state.phase !== current.phase || state.session_id !== current.session_id || state.project?.id !== current.project?.id) return;
        accept(await call(op, args, true));
      } catch (e) {
        notify(errorText(e) || '连接状态已改变，请刷新后核对。', 'error');
      } finally {
        changing = false;
        // Never retry a state-changing request, even when its reply was lost.
        await refresh();
      }
    }
    const actions = (...nodes) => {
      const group = el('div', 'actions'); group.append(...nodes); return group;
    };
    const hint = text => el('p','tip',text);
    function sources(list, caption, activeId) {
      const block=el('details','review-meta');
      block.append(el('summary','',caption+' · '+scopeLine(list)));
      list.forEach((doc,i)=>{
        const item=el('article','review-source');
        item.append(el('strong','',(i+1)+'　'+kind(doc)+' · '+doc.name+(doc.id===activeId?' · 当时活动页':'')),
          el('code','',doc.id));
        const facts=[];
        for (const [label,count] of [['器件',doc.components],['图元',doc.objects],
          ['匹配器件',doc.matched_components],['匹配图元',doc.matched_objects]]) {
          if (Number.isInteger(count)) facts.push(label+' '+count);
        }
        if (doc.component_check) facts.push(doc.component_check==='stable'?'器件 ID 集合稳定':'器件 ID 集合未核实');
        if (doc.unavailable?.length) facts.push('未取得 '+doc.unavailable.map(category).join('、'));
        if (facts.length) item.append(hint(facts.join(' · ')));
        block.append(item);
      });
      return block;
    }
    const settings = () => go('desktop');
    function renderSettings(root) {
      const state = current;
      const {mode, generation, phase, owner} = state;
      root.append(titlebar('桌面连接','本机同一用户的中控台、终端和 MCP 客户端共用一种模式。文件工程独立运行。',
        button('刷新状态', refresh, 'refresh')));
      if (!mode) {
        const error = panel('无法读取模式');
        error.append(hint('已暂停桌面操作。请刷新状态后再试，仍可独立使用文件工程。'));
        root.append(error);
        return;
      }
      const modes = el('div','desktop-modes');
      modes.setAttribute('role','group');modes.setAttribute('aria-label','桌面连接模式');
      for (const [key,name,icon,description] of [
        ['cli','官方 CLI','computer','V4 为主 · 默认模式。直接访问打开的工程，沿用原有预览、修改和保存权限。'],
        ['plugin','只读插件','lock','默认关闭。允许本机客户端按需读取当前工程的原理图和 PCB，支持检索和跨图核对。']
      ]) {
        const selected = mode === key;
        const badge = el('span','mini-status'+(selected?' ok':''),selected?'当前模式':'已停用');
        const heading = el('span','desktop-heading');
        heading.append(glyph(icon),el('span','',name));
        const card = panel(heading, badge);
        card.className += ' desktop-option' + (selected?' selected':'');
        card.append(hint(description));
        if (selected) {
          const text = el('strong','desktop-active');
          text.append(glyph('check'),el('span','',phases[phase]));
          card.append(text);
        } else {
          const change = button('切换到'+name,()=>request(root, state, 'desktop_switch', {mode:key, generation}, [
            '停用'+(key==='plugin'?'官方 CLI':'只读插件')+'，切换到'+name+'？',
            (key==='plugin'?'所有客户端将停止使用 CLI。请在本机配对插件并核对工程，随后决定是否允许本机客户端按需读取。':
              '切换后将按需使用 CLI。请重新核对打开的 V4 工程，只读插件不会连接。')+
            '\n\n旧的桌面目标与预览将失效。此选择将在重启后保留，文件工程不受影响。'
          ]),'arrow');
          change.disabled = !['cli','idle'].includes(phase);
          if (change.disabled) change.title='请先在发起配对的中控台断开。';
          card.append(actions(change));
        }
        modes.append(card);
      }
      if (mode === 'cli') {
        root.append(modes);
        const box = panel('连接已打开的工程');
        if (state.unresolved > 0) {
          box.append(hint('有 '+state.unresolved+' 笔写入结果需要在原工程核对。'),
            button('查看操作记录',()=>go('records'),'clock','text-button'));
        }
        box.append(hint('使用桌面专业版的官方 CLI，无需安装扩展。此模式下只读插件服务保持关闭。'),
          actions(button('前往桌面工程',()=>go('project'),'computer','btn primary')));
        root.append(box);return;
      }
      const box = panel({idle:'连接本机只读插件',pairing:'在目标工程中配对',
        pending:'核对工程 · '+state.project?.name, ready:'已授权 · '+state.project?.name,
        other:'连接由另一中控台管理'}[phase]);
      // Keep the code and consent controls above the mode cards on compact displays.
      root.append(box,modes);
      if (state.problem) {
        const warning = el('p','review-warning',state.problem);
        warning.setAttribute('role','alert');
        box.append(warning);
      }
      const stop = () => button('断开连接',()=>request(root,state,'plugin_disconnect',{generation},[
        '断开只读插件？','将撤销本次授权。其他客户端已经取得的结果无法收回。CLI 将继续停用。'
      ]),'close');
      const cancel = () => button(phase==='pairing'?'取消配对':'拒绝连接',
        ()=>request(root,state,'plugin_cancel',{generation},[
          phase==='pairing'?'取消本次配对？':'拒绝本次连接？',
          '本次配对码将失效。如需连接，请重新生成配对码。'
        ]),'close');
      if (phase === 'idle') {
        box.append(hint('在 EDA 的「高级 → 扩展管理器」导入只读插件，确认信任后允许外部交互。打开目标工程。'),
          hint('配对和授权只核对工程身份，不读取图纸目录或图纸内容，也不切换页面。'),
          actions(button('生成配对码',()=>request(root,state,'plugin_pair',{generation}),'plug','btn primary')));
      } else if (phase === 'other' || !owner) {
        box.append(hint('请前往发起配对的中控台核对目标、管理授权或断开。断开后才能切换到 CLI。'));
      } else if (phase === 'pairing') {
        box.append(hint('在 EDA 选择「JLCEDA MCP → 连接设置」，输入配对码，核对工程后选择「允许连接」。请勿将配对码交给 AI 或他人。'));
        if (code) {
          const key = el('code','desktop-code',code);
          box.append(actions(key, button('复制配对码',()=>copyText(key.textContent,key,'配对码'),'copy')));
        } else box.append(hint('配对码已隐藏。请取消本次配对后重新生成。'));
        box.append(hint('配对截止时间 · '+date(state.expires_at)+'。连接后请在此核对工程并授权。'),actions(cancel()));
      } else {
        box.append(line('工程 ID',state.project.id,'mono'),
          line('只读范围','当前工程的全部原理图页和 PCB'));
        if (phase === 'ready') {
          box.append(hint('已允许本机客户端按需查询。每次查询从 EDA 读取所需信息。更换工程前请先断开连接。'),
            actions(button('检索与评估',()=>go('project'),'search','btn primary'),stop()));
        } else {
          box.append(hint('授权时不会读取目录或图纸，也不会切换页面。仅在信任本机同一用户下的 MCP 客户端和终端时允许读取。'),
            actions(button('允许本机客户端读取',()=>request(root,state,'plugin_allow',{session_id:state.session_id},[
              '允许本机客户端按需读取这个工程？',
              '工程　'+quoted(state.project.name)+'\n工程 ID　'+quoted(state.project.id)+
              '\n范围　全部原理图页和 PCB'+
              '\n\n授权时不读取图纸，也不切换页面。本机同一用户下的 MCP 客户端和终端可在连接期间发起只读查询。查询其他图纸时，EDA 可能临时切页并保留新打开的标签。'
            ]),'lock','btn primary'),cancel()));
        }
      }
    }
    function hero(head, badge) {
      const {phase, project, mode} = current;
      const ready = phase === 'ready';
      badge.append(glyph('lock'),el('span','',mode?'只读插件 · '+phases[phase]:phases[phase]));
      head.append(badge,el('h2','',ready?project.name:mode?'只读评估工程':'请核对桌面连接'),
        el('p','',ready?'已授权整个工程。查询时按需读取原理图和 PCB。':
          mode?'在「桌面连接」中配对插件，核对工程后允许本机客户端读取。':'当前无法读取模式，文件工程可独立使用。'),
        actions(...ready?[button('检索与评估',()=>go('project'),'search','btn primary')]:[],
          button('桌面连接',settings,'plug',ready?'btn ghost':'btn primary')));
    }
    function renderReview(root, ui, initial = {}) {
      const state = current;
      root.append(titlebar('桌面工程',state.mode?'只读插件 · 发起查询时从 EDA 读取所需信息。再次查询可查看最新结果。':'当前无法确认桌面模式。',
        button('桌面连接',settings,'plug')));
      if (state.phase !== 'ready') {
        const box = panel(phases[state.phase]);
        box.append(hint('请在「桌面连接」中核对目标与授权。此页不会尝试访问 CLI。'));
        root.append(box);return;
      }
      const live = () => root.isConnected && current.phase==='ready' &&
        state.session_id===current.session_id && state.project.id===current.project.id;
      const mismatch='读取结果或工程身份已改变，请核对连接并重新查询。';
      async function read(tab,args) {
        const id='plugin.'+tab;
        const data=await call('read',{id,args});
        if (data?.project?.id!==state.project.id || !window.pluginReadMatches(id,args,data)) throw new Error(mismatch);
        return data;
      }
      const crossPage='查询非活动图纸时，EDA 可能临时切页。插件会尝试返回原活动页，并保留新打开的标签。';
      const meta=el('section','panel review-meta-bar'), project=el('div'), directory=el('section');
      const listButton=button('读取图纸目录',loadDirectory,'list');
      directory.setAttribute('aria-live','polite');
      directory.append(hint('指定图纸或跨图核对前，请先读取目录。此操作只列出图纸，不读取内容或切页。'));
      project.append(el('strong','',state.project.name),el('code','',state.project.id),listButton);
      meta.append(project,directory);
      const tabs = el('div','review-tabs'), host = el('div','review-host');
      host.setAttribute('aria-live','polite');
      root.append(meta,tabs,host);
      const labels = {overview:'图纸概况',search:'工程检索',assess:'完整性评估',bom:'器件汇总',nets:'网络汇总',compare:'跨图核对'};
      const icons = {overview:'list',search:'search',assess:'activity',bom:'chip',nets:'diagram',compare:'layers'};
      const fields = {all:'全部字段',id:'对象 ID',designator:'位号',name:'器件名',value:'规格',footprint:'封装',
        pin:'引脚号或焊盘号',net:'网络名',kind:'图元类别',layer:'层编号'};
      const statuses = {schematic_only:'仅原理图',pcb_only:'仅 PCB',ambiguous:'位号不唯一',
        footprint_unknown:'封装信息不足',footprint_diff:'封装不同',match:'匹配'};
      const controls = new Map(), terms = {search:'',bom:'',nets:'',compare:''};
      const limit=15;
      let list=null, selected='active', pcbId='', activeTab, ticket=0, fieldName='all', exact=false, include=false;
      let byId=new Map();
      const docName = (doc,i) => (i+1)+' · '+kind(doc)+' · '+doc.name;
      async function loadDirectory() {
        if (!live() || listButton.disabled) return;
        listButton.disabled=true;
        directory.replaceChildren(hint('正在读取图纸目录…'));
        try {
          const data=await read('documents',{session_id:state.session_id});
          if (!live()) return;
          list=data.documents;
          directory.replaceChildren(sources(list,'图纸目录',data.active_document_id));
          if (selected.startsWith('document:') && !list.some(d=>'document:'+d.id===selected)) selected='active';
          const boards=list.filter(d=>d.kind==='pcb');
          if (!boards.some(d=>d.id===pcbId)) pcbId=boards.length===1?boards[0].id:'';
        } catch(e) {
          if (!live()) return;
          list=null;selected='active';pcbId='';
          directory.replaceChildren(hint(errorText(e)));
        } finally {
          listButton.disabled=false;
          if (live()) open(activeTab);
        }
      }
      function select(label, entries, selected) {
        const node=el('select','select');
        node.setAttribute('aria-label',label);
        for (const [id,name] of entries) {
          const option=el('option','',name);option.value=id;node.append(option);
        }
        node.value=selected;
        return node;
      }
      function toggle(caption,value,change) {
        const label=el('label','review-toggle'), input=el('input');
        input.type='checkbox';input.checked=value;
        input.addEventListener('change',()=>change(input.checked));
        label.append(input,el('span','',caption));
        return label;
      }
      const sourceName = id => {
        const doc=byId.get(id);
        return doc ? docName(doc,doc.index) : '来源未确认';
      };
      const objectTally = groups => Object.entries(groups||{}).map(([k,v])=>category(k)+' × '+v).join('、');
      function summary(data) {
        const section = panel('数据覆盖');
        const c=data.coverage;
        const counts=el('div','review-counts');
        for (const [label,n] of [['器件',c.components],['引脚或焊盘',c.pins],['图元',c.objects],['网络名',c.nets]]) {
          if (n==null) continue;
          const metric=el('div');
          metric.append(el('span','muted',label),el('b','',field(n)));
          counts.append(metric);
        }
        section.append(counts);
        for (const [label,values] of [['位号',c.designators],['封装',c.footprints],['引脚与焊盘网络',c.net_fields],['图元网络',c.object_net_fields]]) {
          if(values)section.append(line(label,values.present+' 已填写 · '+values.empty+' 空值 · '+values.unknown+' 未知'));
        }
        if (c.pins!=null) section.append(line('引脚或焊盘清单',c.components_with_empty_pins+' 个器件为空 · '+c.components_with_unknown_pins+' 个器件未返回'));
        section.append(line('图纸内的重复位号',field(c.repeated_designators)),line('图元类别',objectTally(c.object_kinds)||'无可列出的图元'),
          line('器件稳定性未核实',field(c.unverified_documents)+' 张图纸'),
          hint('“空值”表示读取到空字段。“未知”表示未取得字段，两者均不能直接判定为设计缺陷。'));
        if (c.primitive_coverage && Object.keys(c.primitive_coverage).length) {
          const groups=el('details','review-meta');
          groups.append(el('summary','','按类别查看图元读取范围'));
          for (const [id,coverage] of Object.entries(c.primitive_coverage)) {
            groups.append(line(category(id),coverage.available+' 张已读取 · '+coverage.unavailable+' 张未取得 · '+
              coverage.not_read+' 张未读取'));
          }
          section.append(groups);
        }
        return section;
      }
      function comparison(row,item,head) {
        head.append(el('strong','',field(row.designator)),
          el('span',row.status==='match'?'tag':'tag review-flag',statuses[row.status]||'待核对'));
        item.append(head,el('p','',row.message));
        for(const [key,label] of [['schematic','原理图'],['pcb','PCB']]){
          const group=el('div','review-evidence');
          group.append(el('span','muted',label+' · '+row[key+'_count']+' 个'));
          for(const ref of row[key]){
            group.append(el('span','',sourceName(ref.document_id)+'　'+ref.id+'　封装 '+field(ref.footprint)));
          }
          if(row[key+'_count']>row[key].length)group.append(el('span','muted','仅列举前 '+row[key].length+' 个对象'));
          item.append(group);
        }
      }
      function evidence(row,item,head,tab) {
        const doc = byId.get(row.document_id);
        const docRow=row.target==='document', graphic=row.target==='object';
        const title = docRow?(row.object_kind?category(row.object_kind)+' · 图纸范围':'图纸范围'):
          graphic?category(row.object_kind):row.designator || (row.designator==null?'位号未知':'位号为空');
        head.append(el('strong','',title),el('span','mono muted',row.id));
        item.append(head);
        if (tab==='assess') {
          head.append(el('span',row.level==='review'?'tag review-flag':'tag',row.level==='review'?'待核对':'信息不足'));
          item.append(el('p','',row.message));
        }
        if (row.matched?.length) {
          const labels={...fields,'pin.number':'引脚号或焊盘号','pin.net':'引脚或焊盘网络'};
          item.append(hint('匹配字段　'+row.matched.map(key=>labels[key]||key).join('、')));
        }
        if (graphic) item.append(el('p','','网络　'+field(row.net)+
          (['line','arc','pour'].includes(row.object_kind)?'　　层编号　'+field(row.layer):'')));
        else if (tab==='search') {
          item.append(el('p','','器件　'+field(row.name)+'　　规格　'+field(row.value)+'　　封装　'+field(row.footprint)));
          if (row.pin) item.append(el('p','',(doc?.kind==='pcb'?'焊盘':'引脚')+'　'+field(row.pin.number)+'　　网络　'+field(row.pin.net)));
        }
      }
      function results(data,tab,load) {
        const box=panel((tab==='assess'?'需复核或信息不足':tab==='search'?'检索结果':labels[tab])+' · '+data.total+' 项');
        if (tab==='compare') {
          const s=data.summary;
          box.append(hint('匹配 '+s.matched+' · 待复核 '+s.review+' · 位号缺失或未知 '+s.unknown_designators+'。仅核对本次读取的原理图和所选 PCB。'));
        }
        if (!data.items.length) box.append(hint(tab==='assess'?'在已获取的数据范围内没有符合条件的疑点。':
          tab==='compare'?'当前筛选下无结果。可尝试包含匹配项或清除关键词。':'当前范围没有匹配项。请检查图纸与筛选条件。'));
        for (const row of data.items) {
          const item=el('article','review-item'),head=el('div');
          if(tab==='compare')comparison(row,item,head);
          else {
            if (tab==='bom') {
              head.append(el('strong','','器件　'+field(row.name)),el('span','tag',row.count+' 个'));
              if(row.ungrouped_id) head.append(el('code','','单列对象 '+row.ungrouped_id));
              item.append(head,el('p','','规格　'+field(row.value)+'　　封装　'+field(row.footprint)),
                hint('位号示例　'+(row.designators.join('、')||'无')+'　　位号未知或缺失 '+row.unknown_designators+' 个'));
            } else if (tab==='nets') {
              head.append(el('strong','',field(row.net)),el('span','tag',row.pins+' 个引脚或焊盘 · '+row.objects+' 个图元'));
              item.append(head);
              if (row.samples.length) item.append(el('p','','对象示例　'+row.samples.join('、')));
              if (row.objects) item.append(hint(objectTally(row.kinds)));
            } else evidence(row,item,head,tab);
            item.append(el('small','review-origin',sourceName(row.document_id)));
          }
          box.append(item);
        }
        if(data.offset || data.next_offset!=null) {
          const prev=button('上一页',()=>load(Math.max(0,data.offset-limit)),'back');
          const next=button('下一页',()=>load(data.next_offset),'arrow');
          prev.disabled=!data.offset;next.disabled=data.next_offset==null;
          box.append(actions(prev,el('span','tip',(data.offset+1)+' – '+(data.offset+data.items.length)+' / '+data.total),next));
        }
        return box;
      }
      function open(tab) {
        ++ticket;
        activeTab=tab;
        byId.clear();
        host.replaceChildren();
        for (const [key,control] of controls) control.setAttribute('aria-pressed',String(key===tab));
        const comparing=tab==='compare', searchable=Object.hasOwn(terms,tab);
        const boards=(list||[]).filter(doc=>doc.kind==='pcb'), sheets=(list||[]).filter(doc=>doc.kind==='schematic');
        if (comparing && (!boards.length || !sheets.length)) {
          const note=panel('跨图核对');
          note.append(hint(list?'当前目录中缺少原理图或 PCB。请核对工程，或在图纸变动后重新读取目录。':
            '请先点「读取图纸目录」，再选择一张 PCB 与工程内的全部原理图核对。'));
          host.append(note);return;
        }
        const filters=el('form','review-search'), output=el('div','review-output');
        const scope=select(comparing?'对照 PCB':'图纸范围',comparing?[
          ...(boards.length===1?[]:[['','选择一张 PCB']]),
          ...boards.map(d=>[d.id,docName(d,list.indexOf(d))])
        ]:[
          ['active','当前活动图纸'],['project','整个工程'],
          ...(list||[]).map((d,i)=>['document:'+d.id,docName(d,i)])
        ],comparing?pcbId:selected);
        filters.append(scope);
        const note={
          overview:'统计范围限于所选图纸。图元清单和器件 ID 复核是两项独立证据。',
          search:'按字段检索，忽略大小写。完整位号或器件 ID 可展开引脚。图元类别可输入 wire、netflag、netport、netlabel、line、arc、via 或 pour。',
          assess:'仅检查本次读取的内容。缺少字段、未读取图元和明确空值需要分别复核。',
          bom:'每张图纸按名称、规格和封装分组，最多列举 8 个位号。按位号筛选会列出所在组。器件数不能直接用作采购数量。',
          nets:'每张图纸按完整网络名分组，名称区分大小写。仅统计已取得的同名对象，无法确认电气连通。',
          compare:'核对当前工程全部原理图与所选 PCB 的位号及封装。默认仅列出差异和待核对项，每侧最多展示 4 个对象。'
        };
        const caption={overview:'读取概况',search:'检索',assess:'开始评估',bom:'汇总器件',nets:'汇总网络',compare:'开始核对'};
        const submit=button(caption[tab],()=>{},icons[tab],'btn primary');
        submit.type='submit';
        async function load(offset=0, revision) {
          if (!live() || submit.disabled) return;
          if (listButton.disabled) {output.replaceChildren(hint('上次读取尚未结束，请稍后再试。'));return;}
          const n=++ticket;
          const args={session_id:state.session_id};
          if (comparing) {
            if (!pcbId) {output.replaceChildren(hint('请选择一张 PCB 再核对。'));return;}
            args.pcb_id=pcbId;
            if (include) args.include_matches=true;
          } else if (selected.startsWith('document:')) args.document_id=selected.slice('document:'.length);
          else args.scope=selected;
          if (tab!=='overview') Object.assign(args,{offset,limit});
          if (revision) args.revision=revision;
          if (terms[tab]) args.query=terms[tab];
          if (tab==='search') {
            if (!args.query) {output.replaceChildren(hint('请输入检索关键词。'));return;}
            args.field=fieldName;args.exact=exact;
          }
          submit.disabled=listButton.disabled=true;
          output.replaceChildren(hint('正在通过插件读取 EDA…'));
          try {
            const data=await read(tab,args);
            if (!live() || n!==ticket) return;
            const docs=data.documents;
            byId=new Map(docs.map((doc,index)=>[doc.id,{...doc,index}]));
            output.replaceChildren(sources(docs,'本次查询范围'));
            if (tab!=='overview') output.append(results(data,tab,page=>load(page,data.revision)));
            if (tab==='overview' || tab==='assess') output.append(summary(data));
            const limits=el('details','review-meta panel');
            limits.append(el('summary','','范围与限制 · '+docs.length+' 张图纸'));
            for (const text of data.limitations) limits.append(hint(text));
            limits.open=tab==='overview';
            output.append(limits);
          } catch(e) {
            if (live() && n===ticket) output.replaceChildren(hint(errorText(e)));
          } finally {
            submit.disabled=listButton.disabled=false;
          }
        }
        let input;
        const clear=()=>{++ticket;output.replaceChildren();};
        scope.addEventListener('change',()=>{
          if (comparing) pcbId=scope.value;
          else selected=scope.value;
          clear();
        });
        filters.addEventListener('submit',e=>{
          e.preventDefault();
          if (input) terms[tab]=input.value.trim();
          return load();
        });
        if (tab==='search') {
          const match=select('检索字段',Object.entries(fields),fieldName);
          match.addEventListener('change',()=>{fieldName=match.value;clear();});
          filters.append(match);
        }
        if (searchable) {
          input=el('input','input');
          input.type='search';input.autocomplete='off';input.spellcheck=false;input.maxLength=256;
          input.placeholder={search:'位号、器件、图元或网络',bom:'筛选器件',nets:'筛选网络名',compare:'筛选位号'}[tab];
          input.setAttribute('aria-label',input.placeholder);input.value=terms[tab];
          filters.append(input);
          if(tab==='search')filters.append(toggle('完整匹配',exact,value=>{exact=value;clear();}));
          if(comparing)filters.append(toggle('包含匹配项',include,value=>{include=value;clear();}));
          input.addEventListener('input',()=>{terms[tab]=input.value;clear();});
        }
        filters.append(submit);
        host.append(filters,hint(note[tab]),hint(crossPage),output);
        if(tab==='search') input.focus();
      }
      for (const [key,label] of Object.entries(labels)) {
        const control=button(label,()=>open(key),icons[key]);
        controls.set(key,control);tabs.append(control);
      }
      open(controls.has(initial.tab)?initial.tab:'overview');
    }
    return {state:()=>current, label:()=>phases[current.phase], refresh, renderSettings, renderReview, hero, errorText};
  };
})();
