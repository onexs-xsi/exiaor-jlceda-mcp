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
    review_required:'待核对写入已变化。请刷新状态，在原工程核对后再切换。',
    plugin_inactive:'只读插件尚未启用，请在桌面连接中核对当前模式。',
    plugin_unavailable:'快照不可用或授权已失效，请在桌面连接中重新核对。'
  };
  const errorText = e => Object.hasOwn(messages,e.code) ? messages[e.code] : e.message;
  const kind = doc => doc?.kind === 'pcb' ? 'PCB' : doc?.kind === 'schematic' ? '原理图' : '图纸';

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
      if (pairedCode || ['generation','phase','owner','snapshot_id','expires_at','review_id','unresolved'].some(k => state[k] !== previous[k])) {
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
            state.phase !== current.phase || state.snapshot_id !== current.snapshot_id) return;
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
        line('器件数', field(component_count)), line('接收时间', date(captured_at)));
    }
    const actions = (...nodes) => {
      const group = el('div', 'actions'); group.append(...nodes); return group;
    };
    const hint = text => el('p','tip',text);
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
        ['plugin','只读插件','lock','V3 为主 · 默认关闭。手动发送当前图纸快照，检索器件并评估字段完整性。']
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
            (key==='plugin'?'所有客户端将停止使用 CLI。完成配对和授权之前无法读取图纸，授权后仅能读取一次发送的快照。':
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
      const box = panel({idle:'接收 V3 图纸快照',pairing:'在目标图纸中配对',pending:'核对来源与读取范围',
        ready:'当前只读快照',other:'连接由另一中控台管理'}[phase]);
      root.append(box);
      const stop = () => button(phase==='pairing'?'取消配对':phase==='pending'?'拒绝并清除':'断开并清除',
        ()=>request(root,state,'plugin_disconnect',{generation},[
          '断开只读插件？','将停止配对，清除本机服务中的快照与授权。已交给其他客户端的结果无法收回。CLI 将继续停用。'
        ]),'close');
      if (phase === 'idle') {
        box.append(hint('在 V3 的「高级 → 扩展管理器」导入只读扩展并核对外部交互权限。打开需要评估的图纸后，再生成一次性配对码。'),
          hint('配对时仅在本机接收数据。收到快照后请在这里核对工程和图纸，再决定是否允许本机客户端读取。'),
          actions(button('生成配对码',()=>request(root,state,'plugin_pair',{generation}),'plug','btn primary')));
      } else if (phase === 'other' || !owner) {
        box.append(hint('请前往发起配对的中控台核对目标、管理授权或断开。断开后才能切换到 CLI。'));
      } else if (phase === 'pairing') {
        box.append(hint('在目标图纸中选择「JLCEDA MCP → 提交当前页只读快照」，输入此码并核对图纸。不要将配对码发给 AI 或其他人。'));
        if (code) {
          const key = el('code','desktop-code',code);
          box.append(actions(key, button('复制配对码',()=>copyText(key.textContent,key,'配对码'),'copy')));
        } else box.append(hint('配对码已隐藏。请取消本次配对后重新生成。'));
        box.append(hint('配对截止时间 · '+date(state.expires_at)+'。接收后自动显示核对信息。'),actions(stop()));
      } else {
        identity(box, state);
        if (phase === 'pending') {
          box.append(hint('此快照尚未共享。核对工程与图纸标识后，只在你信任本机同一用户下所有 MCP 客户端时授权。'),
            actions(button('授权读取快照',()=>request(root,state,'plugin_allow',{snapshot_id:state.snapshot_id},[
              '允许本机客户端只读访问？',
              '工程　'+quoted(state.project.name)+'\n工程 ID　'+quoted(state.project.id)+'\n图纸　'+quoted(state.document.name)+
              '\n图纸 ID　'+quoted(state.document.id)+'\n接收时间　'+date(state.captured_at)+
              '\n\n同一用户的 MCP 客户端和终端都可以读取这份快照。插件无法修改设计。'
            ]),'lock','btn primary'),stop()));
        } else {
          box.append(hint('仅共享当前图纸的快照，不跟随编辑器更新。若要重新采集或切换到 CLI，请先断开。关闭本中控台也会清除授权和快照。'),
            actions(button('检索与评估',()=>go('project'),'search','btn primary'),stop()));
        }
      }
    }
    function hero(head, badge) {
      const {phase, project, document:doc, mode, captured_at} = current;
      const ready = phase === 'ready';
      badge.append(glyph('lock'),el('span','',mode?'V3 只读插件 · '+phases[phase]:phases[phase]));
      head.append(badge,el('h2','',ready?project.name:mode?'只读评估图纸':'请核对桌面连接'),
        el('p','',ready?kind(doc)+' · '+doc.name+' · '+date(captured_at):
          mode?'在桌面连接中接收并授权一份 V3 图纸快照。':'当前无法读取模式，文件工程可独立使用。'),
        actions(...ready?[button('检索与评估',()=>go('project'),'search','btn primary')]:[],
          button('桌面连接',settings,'plug',ready?'btn ghost':'btn primary')));
    }
    function renderReview(root, ui, initial = {}) {
      const state = current;
      root.append(titlebar('桌面工程',state.mode?'V3 只读插件 · 单份图纸快照，不随编辑器更新。':'当前无法确认桌面模式。',
        button('桌面连接',settings,'plug')));
      if (state.phase !== 'ready') {
        const box = panel(phases[state.phase]);
        box.append(hint('请在「桌面连接」中查看连接状态与授权范围。此页不会尝试访问 CLI。'));
        root.append(box);return;
      }
      const live = () => root.isConnected && state.snapshot_id === current.snapshot_id && current.phase === 'ready';
      const meta = el('details','panel home-block review-meta');
      meta.append(el('summary','',state.project.name+'　/　'+kind(state.document)+' · '+state.document.name+'　/　'+date(state.captured_at)));
      identity(meta,state);
      const tabs = el('div','review-tabs'), host = el('div','review-host');
      host.setAttribute('aria-live','polite');
      root.append(meta,tabs,host);
      const labels = {overview:'图纸概况',search:'器件检索',assess:'完整性评估'};
      const controls = new Map();
      let ticket = 0, keyword = '';
      function summary(data) {
        const section = panel('数据覆盖');
        const c = data.coverage, pins = data.document.kind==='pcb'?'焊盘':'引脚';
        const counts = el('div','review-counts');
        for (const [label,n] of [['器件',c.components],[pins,c.pins],['网络名',c.nets],['无'+pins+'数据的器件',c.components_without_pins]]) {
          const metric = el('div');
          metric.append(el('span','muted',label),el('b','',field(n)));
          counts.append(metric);
        }
        section.append(counts);
        for (const [label,values] of [['位号',c.designators],['封装',c.footprints],['网络名',c.net_fields]]) {
          section.append(line(label,values.present+' 已填写 · '+values.empty+' 空值 · '+values.unknown+' 未知'));
        }
        section.append(line(pins+'清单',c.components_with_empty_pins+' 个器件为空 · '+c.components_with_unknown_pins+' 个器件未返回'),
          line('重复位号',field(c.repeated_designators)),hint('“空值”表示读取到空字段。“未知”表示未取得字段，两者均不能直接判定为设计缺陷。'));
        for (const text of data.limitations) section.append(hint(text));
        return section;
      }
      function results(data, tab, query, load) {
        const assessing = tab === 'assess';
        const box = panel((assessing?'需复核或信息不足':'检索结果')+' · '+data.total+' 项');
        if (assessing) box.append(hint('仅检查本次快照中的位号和封装字段。重复位号可能来自多分部器件，请结合原图核对。'));
        if (!data.items.length) box.append(hint(assessing?'在已取得的数据范围内未发现以上疑点。':'没有匹配的器件或引脚，请更换关键词。'));
        for (const row of data.items) {
          const item = el('article','review-item');
          const head = el('div');
          head.append(el('strong','',row.designator || (row.designator==null?'位号未知':'位号为空')),
            el('span','mono muted',row.id));
          if (assessing) {
            head.append(el('span',row.level==='review'?'tag review-flag':'tag',row.level==='review'?'待核对':'信息不足'));
            item.append(head,el('p','',row.message));
          } else {
            item.append(head,el('p','','器件　'+field(row.name)+'　　规格　'+field(row.value)+'　　封装　'+field(row.footprint)));
            if (row.pin) item.append(el('p','',(state.document.kind==='pcb'?'焊盘':'引脚')+'　'+field(row.pin.number)+'　　网络　'+field(row.pin.net)));
          }
          box.append(item);
        }
        if (data.offset || data.next_offset != null) {
          const prev = button('上一页',()=>load(Math.max(0,data.offset-15),query),'back');
          const next = button('下一页',()=>load(data.next_offset,query),'arrow');
          prev.disabled = !data.offset; next.disabled = data.next_offset == null;
          box.append(actions(prev,el('span','tip',(data.offset+1)+' – '+(data.offset+data.items.length)),next));
        }
        return box;
      }
      function open(tab) {
        ++ticket;
        host.replaceChildren();
        for (const [key,control] of controls) control.setAttribute('aria-pressed', String(key === tab));
        const output = el('div','review-output');
        async function load(offset=0,query='') {
          const n = ++ticket;
          const args = tab === 'overview' ? {} : {snapshot_id:state.snapshot_id,offset,limit:15};
          if (tab === 'search') args.query=query;
          output.replaceChildren(hint('正在读取快照…'));
          try {
            const data = await call('read',{id:'plugin.'+tab,args});
            if (!live() || n !== ticket) return;
            if (data.snapshot_id !== state.snapshot_id || data.project?.id !== state.project.id || data.document?.id !== state.document.id) {
              throw new Error('快照或工程身份已改变，请返回桌面连接重新核对。');
            }
            output.replaceChildren();
            if (tab!=='overview') output.append(results(data,tab,query,load));
            if (tab!=='search') output.append(summary(data));
          } catch(e) {
            if (live() && n === ticket) output.replaceChildren(hint(errorText(e)));
          }
        }
        if (tab === 'search') {
          const form = el('form','review-search'), field = el('input','input');
          field.type='search'; field.autocomplete='off'; field.spellcheck=false; field.required=true; field.maxLength=256;
          field.placeholder='位号、器件名、规格、封装、引脚号或网络名';
          field.setAttribute('aria-label','检索器件与引脚');field.value=keyword;
          const search = button('检索',()=>{},'search','btn primary');search.type='submit';
          form.append(field,search);
          form.addEventListener('submit',e=>{
            e.preventDefault();
            keyword=field.value.trim();
            if (keyword) load(0,keyword);
          });
          field.addEventListener('input',()=>{++ticket;keyword='';output.replaceChildren();});
          host.append(form,hint('输入完整位号或对象 ID，可逐行查看该器件已取得的引脚。'));
          field.focus();
        }
        host.append(output);
        if (tab !== 'search' || keyword) load(0,keyword);
      }
      for (const [key, label] of Object.entries(labels)) {
        const control = button(label,()=>open(key),{overview:'list',search:'search',assess:'activity'}[key]);
        controls.set(key,control);tabs.append(control);
      }
      open(controls.has(initial.tab)?initial.tab:'overview');
    }
    return {state:()=>current, label:()=>phases[current.phase], refresh, renderSettings, renderReview, hero};
  };
})();
