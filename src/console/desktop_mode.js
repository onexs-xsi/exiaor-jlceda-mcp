// Only the console may change the desktop adapter or grant snapshot access.
// All labels and component attributes from EDA are inserted as plain text.
(() => {
  'use strict';
  const phases = {
    cli:'按需连接', idle:'尚未配对', pairing:'等待快照', pending:'待核对图纸',
    ready:'快照可读', other:'其他中控台管理中', unavailable:'状态不可用'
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
    comparison_scope:'请先授权同一工程的原理图和 PCB，再选择一张目标 PCB。',
    review_required:'待核对写入已变化。请刷新状态，在原工程核对后再切换。',
    plugin_inactive:'只读插件尚未启用，请在桌面连接中核对当前模式。',
    stale_snapshot:'授权范围已变化，请重新核对图纸并从第一页查询。',
    unknown_document:'所选图纸不在当前授权范围内，请刷新后重新选择。',
    snapshot_unavailable:'快照不可用或授权已失效，请在桌面连接中重新核对。',
    plugin_unavailable:'快照不可用或授权已失效，请在桌面连接中重新核对。'
  };
  const errorText = e => Object.hasOwn(messages,e.code) ? messages[e.code] : e.message;
  const kind = doc => doc?.kind === 'pcb' ? 'PCB' : doc?.kind === 'schematic' ? '原理图' : '图纸';
  const kindNames = {wire:'导线',netflag:'网络标记',netport:'网络端口',netlabel:'网络标签',
    line:'直线',arc:'圆弧',via:'过孔',pour:'铺铜'};
  const category = key => Object.hasOwn(kindNames,key)?kindNames[key]+' ('+key+')':key;
  const check = doc => doc.component_check==='stable'?'器件 ID 集合稳定':'器件 ID 集合未核实';
  const missing = doc => Array.isArray(doc.unavailable)
    ? doc.unavailable.length ? '未取得 '+doc.unavailable.map(category).join('、') : '已返回支持的图元类别'
    : '未提供图元覆盖范围';
  const docs = state => state.documents || (state.phase==='ready'?[{...state.document,
    captured_at:state.captured_at,component_count:state.component_count}]:[]);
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
          ['pending','ready'].includes(state.phase) && (!state.snapshot_id || !state.project?.id || !state.document?.id)) {
        throw new Error('无法识别桌面连接状态。');
      }
      const previous = current;
      if (state.phase !== 'pairing' || !state.owner) code = '';
      else if (pairedCode) code = pairedCode;
      current = state;
      if (pairedCode || ['generation','phase','owner','snapshot_id','approved_id','expires_at','review_id','unresolved','problem']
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
            state.phase !== current.phase || state.snapshot_id !== current.snapshot_id ||
            state.approved_id !== current.approved_id) return;
        accept(await call(op, args, true));
      } catch (e) {
        notify(errorText(e) || '连接状态已改变，请刷新后核对。', 'error');
      } finally {
        changing = false;
        // Never retry a state-changing request, even when its reply was lost.
        await refresh();
      }
    }
    function identity(box, state) {
      const {project, document:doc, component_count, captured_at} = state;
      box.append(line('工程', project.name || '未命名'), line('工程 ID', project.id, 'mono'),
        line(kind(doc), doc.name || '未命名'), line('图纸 ID', doc.id, 'mono'),
        line('器件与图元', field(component_count)+' 个器件 · 图元 '+field(state.object_count)),
        line('覆盖情况', check(state)+' · '+missing(state)),line('接收时间', date(captured_at)));
    }
    const actions = (...nodes) => {
      const group = el('div', 'actions'); group.append(...nodes); return group;
    };
    const hint = text => el('p','tip',text);
    function sources(list, caption) {
      const block=el('details','review-meta');
      block.append(el('summary','',caption+' · '+scopeLine(list)));
      list.forEach((doc,i)=>{
        const item=el('article','review-source');
        item.append(el('strong','',(i+1)+'　'+kind(doc)+' · '+doc.name),
          el('code','',doc.id),hint('接收于 '+date(doc.captured_at)+' · 器件 '+field(doc.component_count)+
            ' · 图元 '+field(doc.object_count)+' · '+check(doc)+' · '+missing(doc)));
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
        ['plugin','只读插件','lock','V3 为主 · 默认关闭。手动提交同一工程的图纸快照，检索器件与图元，核对原理图和 PCB。']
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
            (key==='plugin'?'所有客户端将停止使用 CLI。每次手动提交一张图纸，只有经你逐张核对与授权的快照可供读取。':
              '切换后将按需使用 CLI。请重新核对打开的 V4 工程，只读插件不会连接。')+
            '\n\n旧的桌面目标与预览将失效。此选择将在重启后保留，文件工程不受影响。'
          ]),'arrow');
          change.disabled = !['cli','idle'].includes(phase);
          if (change.disabled) change.title='请先在管理快照的中控台断开。';
          card.append(actions(change));
        }
        modes.append(card);
      }
      root.append(modes);
      if (mode === 'cli') {
        const box = panel('连接已打开的工程');
        if (state.unresolved > 0) {
          box.append(hint('有 '+state.unresolved+' 笔写入结果需要在原工程核对。'),
            button('查看操作记录',()=>go('records'),'clock','text-button'));
        }
        box.append(hint('使用桌面专业版的官方 CLI，无需安装扩展。此模式下只读插件服务保持关闭。'),
          actions(button('前往桌面工程',()=>go('project'),'computer','btn primary')));
        root.append(box);return;
      }
      const list = docs(state);
      const appending = list.length > 0;
      const box = panel({idle:'接收 V3 图纸快照',pairing:'在目标图纸中配对',pending:'核对本次提交的图纸',
        ready:'已授权 · '+(state.project?.name || '当前工程'),other:'连接由另一中控台管理'}[phase]);
      root.append(box);
      if (state.problem) {
        const warning = el('p','review-warning',state.problem);
        warning.setAttribute('role','alert');
        box.append(warning);
      }
      const stop = () => button('断开并清除',()=>request(root,state,'plugin_disconnect',{generation},[
        '断开只读插件？','停止配对并清除全部快照与授权。已交给其他客户端的结果无法收回。CLI 将继续停用。'
      ]),'close');
      const cancel = () => button(phase==='pairing'?'取消配对':'拒绝本张',
        ()=>request(root,state,'plugin_cancel',{generation},[
          phase==='pairing'?'取消本次配对？':'拒绝接收本张图纸？',
          '本次配对码将失效，尚未授权的数据将被清除。'+(appending?'先前授权的 '+list.length+' 张图纸仍可读取。':'')
        ]),'close');
      if (phase === 'idle') {
        box.append(hint('在 V3 的「高级 → 扩展管理器」导入只读扩展并核对外部交互权限。打开需要评估的图纸后，再生成一次性配对码。'),
          hint('每次配对接收一张图纸。可逐张授权同一工程的原理图与 PCB，最多 8 张、合计 16 MiB。'),
          actions(button('生成配对码',()=>request(root,state,'plugin_pair',{generation}),'plug','btn primary')));
      } else if (phase === 'other' || !owner) {
        box.append(hint('请前往发起配对的中控台核对目标、管理授权或断开。断开后才能切换到 CLI。'));
      } else if (phase === 'ready') {
        const append = button('追加图纸',()=>request(root,state,'plugin_pair',
          {generation,append_to:state.snapshot_id}),'layers');
        append.disabled = list.length >= 8;
        box.append(line('工程 ID',state.project.id,'mono'),sources(list,'查看已授权图纸与来源'),
          hint('只读快照按图纸分别接收，不随编辑器更新。重新采集同一张图纸或更换工程时，请先断开并清除全部快照。'),
          hint(append.disabled?'已达到 8 张图纸的上限。':'仅可追加同一工程的其他图纸。最多 8 张、合计 16 MiB，每次都需要重新配对和授权。'),
          actions(button('检索与评估',()=>go('project'),'search','btn primary'),append,stop()));
      } else {
        if (appending) box.append(sources(list,'先前授权仍有效'));
        if (phase === 'pairing') {
          box.append(hint('在目标图纸中选择「JLCEDA MCP → 提交当前页只读快照」，输入此码并核对图纸。不要将配对码发给 AI 或其他人。'));
          if (code) {
            const key = el('code','desktop-code',code);
            box.append(actions(key, button('复制配对码',()=>copyText(key.textContent,key,'配对码'),'copy')));
          } else box.append(hint('配对码已隐藏。请取消本次配对后重新生成。'));
          box.append(hint('配对截止时间 · '+date(state.expires_at)+'。接收后自动显示核对信息。'),
            actions(cancel(),...(appending?[stop()]:[])));
        } else {
          identity(box, state);
          box.append(hint('本张图纸尚未共享。仅在你信任本机同一用户下所有 MCP 客户端时授权。'),
            actions(button(appending?'授权追加本张':'授权读取快照',()=>request(root,state,'plugin_allow',{snapshot_id:state.snapshot_id},[
              appending?'确认追加这张图纸？':'允许本机客户端只读访问？',
              '工程　'+quoted(state.project.name)+'\n工程 ID　'+quoted(state.project.id)+'\n图纸　'+quoted(state.document.name)+
              '\n图纸 ID　'+quoted(state.document.id)+'\n接收时间　'+date(state.captured_at)+
              '\n\n本次授权后，同一用户的 MCP 客户端和终端可读取 '+(list.length+1)+' 张图纸快照。插件无法修改设计。'
            ]),'lock','btn primary'),cancel(),...(appending?[stop()]:[])));
        }
      }
    }
    function hero(head, badge) {
      const {phase, project, mode} = current;
      const ready = phase === 'ready';
      badge.append(glyph('lock'),el('span','',mode?'V3 只读插件 · '+phases[phase]:phases[phase]));
      head.append(badge,el('h2','',ready?project.name:mode?'只读评估图纸':'请核对桌面连接'),
        el('p','',ready?scopeLine(docs(current)):
          mode?'在桌面连接中逐张核对并授权 V3 图纸快照。':'当前无法读取模式，文件工程可独立使用。'),
        actions(...ready?[button('检索与评估',()=>go('project'),'search','btn primary')]:[],
          button('桌面连接',settings,'plug',ready?'btn ghost':'btn primary')));
    }
    function renderReview(root, ui, initial = {}) {
      const state = current;
      root.append(titlebar('桌面工程',state.mode?'V3 只读插件 · 各张图纸独立采集，编辑器后续变更不会同步。':'当前无法确认桌面模式。',
        button('桌面连接',settings,'plug')));
      if (state.phase !== 'ready') {
        const box = panel(phases[state.phase]);
        box.append(hint('请在「桌面连接」中核对目标与授权。此页不会尝试访问 CLI。'));
        if (docs(state).length) box.append(hint('先前授权仍有效。完成或取消追加后可在此继续查看。'));
        root.append(box);return;
      }
      const live = () => root.isConnected && state.snapshot_id === current.snapshot_id && current.phase === 'ready';
      const list=docs(state), byId=new Map(list.map(doc=>[doc.id,doc]));
      const boards=list.filter(doc=>doc.kind==='pcb'), sheets=list.filter(doc=>doc.kind==='schematic');
      const meta=el('section','panel review-meta-bar');
      const project=el('div');
      project.append(el('strong','',state.project.name),el('code','',state.project.id));
      meta.append(project,sources(list,'查看来源'));
      const tabs = el('div','review-tabs'), host = el('div','review-host');
      host.setAttribute('aria-live','polite');
      root.append(meta,tabs,host);
      const labels = {overview:'图纸概况',search:'快照检索',assess:'完整性评估',bom:'器件汇总',nets:'网络汇总',compare:'跨图核对'};
      const icons = {overview:'list',search:'search',assess:'activity',bom:'chip',nets:'diagram',compare:'layers'};
      const fields = {all:'全部字段',id:'对象 ID',designator:'位号',name:'器件名',value:'规格',footprint:'封装',
        pin:'引脚号或焊盘号',net:'网络名',kind:'图元类别',layer:'层编号'};
      const statuses = {schematic_only:'仅原理图',pcb_only:'仅 PCB',ambiguous:'位号不唯一',
        footprint_unknown:'封装信息不足',footprint_diff:'封装不同',match:'匹配'};
      const controls = new Map(), terms = {search:'',bom:'',nets:'',compare:''};
      const limit=15;
      let ticket=0, documentId='', pcbId=boards.length===1?boards[0].id:'', fieldName='all', exact=false, include=false;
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
        return doc ? (list.indexOf(doc)+1)+' · '+kind(doc)+' · '+doc.name : '来源未确认';
      };
      const objectTally = groups => Object.entries(groups||{}).map(([k,v])=>category(k)+' × '+v).join('、');
      function summary(data) {
        const section = panel('数据覆盖');
        const c=data.coverage;
        const counts=el('div','review-counts');
        for (const [label,n] of [['器件',c.components],['引脚或焊盘',c.pins],['图元',c.objects],['网络名',c.nets]]) {
          const metric=el('div');
          metric.append(el('span','muted',label),el('b','',field(n)));
          counts.append(metric);
        }
        section.append(counts);
        for (const [label,values] of [['位号',c.designators],['封装',c.footprints],['引脚与焊盘网络',c.net_fields],['图元网络',c.object_net_fields]]) {
          if(values)section.append(line(label,values.present+' 已填写 · '+values.empty+' 空值 · '+values.unknown+' 未知'));
        }
        section.append(line('引脚或焊盘清单',c.components_with_empty_pins+' 个器件为空 · '+c.components_with_unknown_pins+' 个器件未返回'),
          line('图纸内的重复位号',field(c.repeated_designators)),line('图元类别',objectTally(c.object_kinds)||'无可列出的图元'),
          line('器件稳定性未核实',field(c.unverified_documents)+' 张图纸'),
          hint('“空值”表示读取到空字段。“未知”表示未取得字段，两者均不能直接判定为设计缺陷。'));
        if (c.primitive_coverage && Object.keys(c.primitive_coverage).length) {
          const groups=el('details','review-meta');
          groups.append(el('summary','','按类别查看图元采集范围'));
          for (const [id,coverage] of Object.entries(c.primitive_coverage)) {
            groups.append(line(category(id),coverage.available+' 张已采集 · '+coverage.unavailable+' 张未取得 · '+
              coverage.not_collected+' 张未采集'));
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
          box.append(hint('匹配 '+s.matched+' · 待复核 '+s.review+' · 位号缺失或未知 '+s.unknown_designators+'。只比较已授权的图纸，未采集的器件不参与核对。'));
        }
        if (!data.items.length) box.append(hint(tab==='assess'?'在已获取的数据范围内没有符合条件的疑点。':
          tab==='compare'?'当前筛选下无结果。可尝试包含匹配项或清除关键词。':'当前范围没有匹配项。请检查图纸与筛选条件。'));
        for (const row of data.items) {
          const item=el('article','review-item'),head=el('div');
          if(tab==='compare')comparison(row,item,head);
          else {
            const doc=byId.get(row.document_id);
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
            item.append(el('small','review-origin',sourceName(row.document_id)+'　·　接收于 '+date(doc?.captured_at)));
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
        host.replaceChildren();
        for (const [key,control] of controls) control.setAttribute('aria-pressed',String(key===tab));
        const comparing=tab==='compare', searchable=Object.hasOwn(terms,tab);
        if (comparing && (!boards.length || !sheets.length)) {
          const note=panel('需要原理图和 PCB');
          note.append(hint('请先在桌面连接追加同一工程的原理图和 PCB。跨图核对会使用所有已授权的原理图和一张选定的 PCB。'),
            actions(button('管理已授权图纸',settings,'layers')));
          host.append(note);return;
        }
        const filters=el('form','review-search'), output=el('div','review-output');
        const scope=select(comparing?'对照 PCB':'图纸范围',[
          ...(comparing&&boards.length===1?[]:[['',comparing?'选择一张 PCB':'全部已授权图纸']]),
          ...(comparing?boards:list).map(d=>[d.id,sourceName(d.id)])
        ],comparing?pcbId:documentId);
        filters.append(scope);
        const note={
          overview:'统计范围限于所选图纸。图元清单和器件 ID 复核是两项独立证据。',
          search:'按字段检索，忽略大小写。完整位号或器件 ID 可展开引脚。图元类别可输入 wire、netflag、netport、netlabel、line、arc、via 或 pour。',
          assess:'仅检查已采集到的数据。缺少字段、图元未采集和明确空值需要分别复核。',
          bom:'每张图纸按名称、规格和封装分组，最多列举 8 个位号。按位号筛选会列出所在组。器件数不能直接用作采购数量。',
          nets:'每张图纸按完整网络名分组，名称区分大小写。仅统计已取得的同名对象，无法确认电气连通。',
          compare:'核对全部 '+sheets.length+' 张已授权原理图与所选 PCB 的位号及封装。默认仅列出差异和待核对项，每侧最多展示 4 个对象。'
        };
        async function load(offset=0) {
          if (!live()) return;
          const n=++ticket;
          const args={snapshot_id:state.snapshot_id};
          if (comparing) {
            if (!pcbId) {output.replaceChildren(hint('请选择一张 PCB 再核对。'));return;}
            args.pcb_id=pcbId;
            if (include) args.include_matches=true;
          } else if (documentId) args.document_id=documentId;
          if (tab!=='overview') Object.assign(args,{offset,limit});
          if (terms[tab]) args.query=terms[tab];
          if (tab==='search') {
            if (!args.query) {output.replaceChildren(hint('请输入检索关键词。'));return;}
            args.field=fieldName;args.exact=exact;
          }
          output.replaceChildren(hint('正在读取快照…'));
          try {
            const data=await call('read',{id:'plugin.'+tab,args});
            if (!live() || n!==ticket) return;
            const scopeIds = new Set((comparing?[...sheets,byId.get(pcbId)]:documentId?[byId.get(documentId)]:list).map(doc=>doc.id));
            if (data.snapshot_id!==state.snapshot_id || data.project?.id!==state.project.id ||
                !Array.isArray(data.documents) || data.documents.length!==scopeIds.size ||
                new Set(data.documents.map(d=>d.id)).size!==scopeIds.size || data.documents.some(d=>!scopeIds.has(d.id)) ||
                data.items?.some(row=>comparing?[...row.schematic,...row.pcb].some(ref=>!scopeIds.has(ref.document_id)):!scopeIds.has(row.document_id))) {
              throw new Error('快照或工程身份已改变，请返回桌面连接重新核对。');
            }
            output.replaceChildren();
            if (tab!=='overview') output.append(results(data,tab,load));
            if (tab==='overview' || tab==='assess') output.append(summary(data));
            const limits=el('details','review-meta panel');
            limits.append(el('summary','','范围与限制 · '+data.documents.length+' 张图纸'));
            for (const text of data.limitations) limits.append(hint(text));
            limits.open=tab==='overview';
            output.append(limits);
          } catch(e) {
            if (live() && n===ticket) output.replaceChildren(hint(errorText(e)));
          }
        }
        let input;
        const run=()=>{
          if (input) terms[tab]=input.value.trim();
          return load();
        };
        scope.addEventListener('change',()=>{
          if (comparing) pcbId=scope.value;
          else documentId=scope.value;
          run();
        });
        filters.addEventListener('submit',e=>{e.preventDefault();run();});
        if (tab==='search') {
          const match=select('检索字段',Object.entries(fields),fieldName);
          match.addEventListener('change',()=>{fieldName=match.value;run();});
          filters.append(match);
        }
        if (searchable) {
          input=el('input','input');
          input.type='search';input.autocomplete='off';input.spellcheck=false;input.maxLength=256;
          input.placeholder={search:'位号、器件、图元或网络',bom:'筛选器件',nets:'筛选网络名',compare:'筛选位号'}[tab];
          input.setAttribute('aria-label',input.placeholder);input.value=terms[tab];
          const submit=button(tab==='search'?'检索':'筛选',()=>{},'search','btn primary');
          submit.type='submit';
          filters.append(input);
          if(tab==='search')filters.append(toggle('完整匹配',exact,value=>{exact=value;run();}));
          if(comparing)filters.append(toggle('包含匹配项',include,value=>{include=value;run();}));
          filters.append(submit);
          input.addEventListener('input',()=>{
            ++ticket;terms[tab]='';output.replaceChildren();
            if (!input.value && tab!=='search') load();
          });
        }
        host.append(filters,hint(note[tab]),output);
        if(tab==='search') input.focus();
        if(tab!=='search' || terms[tab]) load();
      }
      for (const [key,label] of Object.entries(labels)) {
        const control=button(label,()=>open(key),icons[key]);
        controls.set(key,control);tabs.append(control);
      }
      open(controls.has(initial.tab)?initial.tab:'overview');
    }
    return {state:()=>current, label:()=>phases[current.phase], refresh, renderSettings, renderReview, hero};
  };
})();
