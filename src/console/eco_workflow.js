(() => {
  'use strict';
  const capture='board.capture_schematic', review='board.eco_review', compare='board.compare_netlist';
  const preview='board.import_preview', submit='board.import_apply';
  const single='board.eco_preview', rename='board.eco_apply';
  const supported=[capture,review,preview,submit,single,rename];
  const hash=s=>typeof s==='string' && /^[0-9a-f]{64}$/.test(s);
  const text=s=>typeof s==='string' && s.trim() && s.length<=512 && !/[\x00-\x1f\x7f]/.test(s);
  const same=(a,b,keys)=>keys.every(k=>a?.[k]===b?.[k]);
  const project=['project','project_id','window_id'],board=[...project,'board_id'];
  const docs=[...board,'document_id','page_id','schematic_id','pcb_id','tab_id'];
  const missing='工程、窗口、逻辑板或活动文档已变化，请刷新目录并核对目标。';
  const restart='本次回包与采集、原页或板面证据不一致。请重新采集并建立基线。';
  const expired='采集或基线已过期，或本机时钟不符。请回原理图重新采集。';
  const handoff='手动切换 EDA 标签，再刷新桌面工程目录。';
  const uncertain='提交结果未核实。请先检查原窗口、原生对话框和操作回执，勿重新提交。';
  const tool=(id,args)=>({id,args});
  const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const inventory=v=>[v?.scope,v?.parts,v?.terminal_observations,v?.omitted_unscoped_parts,
    v?.project_definitions_requested===true,v?.project_definitions??0].join(':');
  const now=()=>Math.floor(Date.now()/1000);
  const target=c=>c && text(c.project) && text(c.project_id) && hash(c.window_id) && text(c.board_id);
  const page=c=>text(c.page_id) && !c.pcb_id && text(c.schematic_id) &&
    (!c.document_id || c.document_id===c.page_id);
  const pcb=c=>text(c.pcb_id) && !c.page_id && !c.schematic_id &&
    (!c.document_id || c.document_id===c.pcb_id);
  const pick=(v,keys)=>Object.fromEntries(keys.map(k=>[k,v[k]]));
  const stamp=c=>JSON.stringify(pick(c??{},docs));
  const api=()=>typeof window!=='undefined' ? window : {
    boardCompare:require('./board_compare.js'),boardEcoReview:require('./board_eco_review.js'),
    nativeEco:require('./board_eco_native.js'),boardEco:require('./board_eco.js')
  };
  function session(){
    // One short-lived handoff in this window. No result object, netlist, plan request or row is retained.
    let step=null, ticket=null, reason='', generation=0;
    function stop(message){
      step=null;reason=message;generation++;
      return false;
    }
    function reset(){ticket=null;stop('');}
    function belongs(c){
      if(!target(c) || !same(c,step,board))return false;
      if(page(c))return same(c,step,['schematic_id','page_id']) && (!c.tab_id||c.tab_id===step.sourceTab);
      return pcb(c) && (!step.pcb_id || c.pcb_id===step.pcb_id && (!c.tab_id||c.tab_id===step.pcbTab));
    }
    function live(t){
      return step && Number.isSafeInteger(t) && t>=step.last && t<step.expires &&
        (!step.second || t>=step.secondAt && t<step.secondAt+900);
    }
    // Keep only a transient request stamp between dispatch and reply. A later
    // request invalidates the ticket even if it fails or has identical arguments.
    function begin(id,args,ctx){
      if(!supported.includes(id))return null;
      const token={};
      ticket={token,id,args:JSON.stringify(args),context:stamp(ctx)};
      generation++;
      if(step && (id===submit||id===rename)){
        step.dispatched=true;
        step.pairDispatched=false;
        step.reviewPage=null;
        if(id===step.preview?.id && args?.plan_id===step.preview.plan_id)step.plan=args.plan_id;
        step.message=uncertain;
      }
      return token;
    }
    function fail(id,message){
      if(step?.dispatched && id!==review){
        step.message=uncertain;step.preview=null;reason=message;
        return false;
      }
      return stop(message || (id===capture?'本次采集没有可核实的来源，请核对活动原页后再读。':restart));
    }
    function captured(v,a,c,t){
      if(!page(c)||!same(v,c,['schematic_id','page_id'])||c.tab_id && v.tab_id!==c.tab_id||
          !text(v.tab_id)||!api().boardCompare?.result(capture,v,a)||
          t<v.captured_at || t>=v.expires_at)return fail(capture,expired);
      if(!step){
        step={...pick(c,board),page_id:v.page_id,schematic_id:v.schematic_id,sourceTab:v.tab_id,
          definitions:a.check_project_footprints===true,
          revision:v.revision,inventory:inventory(v.coverage),capture_id:v.capture_id,issued:v.captured_at,expires:v.expires_at,last:v.captured_at};
        return true;
      }
      if(v.tab_id!==step.sourceTab)return fail(capture,'原理图标签已更换。请从当前原页重新采集。');
      if((a.check_project_footprints===true)!==step.definitions)
        return fail(capture,'工程库封装核对选项与首次采集不同，请重新采集并建立基线。');
      if(v.revision!==step.revision || inventory(v.coverage)!==step.inventory)
        return fail(capture,'原理图页修订、器件清单或封装证据已有变化。请按新内容重新采集并建立基线。');
      if(!step.baseline_id){
        step.capture_id=v.capture_id;step.issued=v.captured_at;step.expires=v.expires_at;step.last=v.captured_at;
        return true;
      }
      if(step.dispatched && step.second)return stop('本轮已提交后又采集了原图，请按新采集重新建立基线。');
      if(step.dispatched || !step.ready)return fail(capture,'本次基线只供复核。如需新一轮，请重新开始。');
      if(v.captured_at<=step.baselineAt || v.capture_id===step.capture_id){
        step.message='采集时间须晚于建立基线的那一秒。请稍候再手动采集一次原页。';
        return false;
      }
      step.second=v.capture_id; step.secondAt=v.captured_at; step.last=v.captured_at;
      step.message='已取得同页独立采集，原页修订相同。两份网表仍须由服务在预检时核对。';
      return true;
    }
    // A second capture replaces the first lookup only for this exact,
    // confirmed native dispatch. It is never an alternate write credential.
    function currentPair(c,t){
      return step?.pairDispatched && live(t) && belongs(c) && pcb(c) && c.tab_id===step.pcbTab &&
        api().boardCompare?.lookup?.(c,step.board_id,t)===step.second;
    }
    const reviewStamp=v=>JSON.stringify([v.snapshot_id,v.pcb_revision,v.observed_at,v.offset,v.next_offset,v.total]);
    function reviewAccess(v,a,c){
      if(!step?.dispatched || !step.second || v?.capture_id!==step.capture_id)return null;
      if(ticket || !currentPair(c,now()) || step.reviewPage!==reviewStamp(v) ||
          !same(v,step,['board_id','page_id','schematic_id','pcb_id','baseline_id']) ||
          !same(v.editor,step,project) || !same(a,step,['board_id','capture_id','pcb_id','baseline_id']) ||
          v.baseline_created!==false || v.tab_id!==step.pcbTab || v.baseline_at!==step.baselineAt ||
          v.baseline_snapshot_id!==step.snapshot || v.baseline_pcb_revision!==step.boardRevision ||
          v.schematic_revision!==step.revision || v.expires_at!==step.expires || v.captured_at!==step.issued)return 'blocked';
      return 'readonly';
    }
    function checked(v,a,c,t){
      if(!api().boardEcoReview?.result(review,v,a) || !text(v.tab_id) || c.tab_id && c.tab_id!==v.tab_id ||
          !same(v,step,['page_id','schematic_id','capture_id']) || v.pcb_id!==c.pcb_id ||
          v.captured_at!==step.issued || v.expires_at!==step.expires || v.schematic_revision!==step.revision ||
          inventory(v.summary.schematic_coverage)!==step.inventory || t<v.observed_at || t>=v.expires_at || v.observed_at<step.last)return fail(review,restart);
      if(v.baseline_created){
        if(step.baseline_id)return fail(review,'已切换复核基线。请重新采集，避免将两套基线混用。');
        Object.assign(step,{baseline_id:v.baseline_id,pcb_id:c.pcb_id,pcbTab:v.tab_id,baselineAt:v.baseline_at,
          snapshot:v.baseline_snapshot_id,boardRevision:v.baseline_pcb_revision});
      }
      if(!same(v,step,['baseline_id','pcb_id']) || step.pcbTab!==v.tab_id || step.baselineAt!==v.baseline_at ||
          step.snapshot!==v.baseline_snapshot_id || step.boardRevision!==v.baseline_pcb_revision)
        return fail(review,restart);
      const s=v.summary;
      if(step.pairDispatched && (!currentPair(c,t) || a.baseline_id!==step.baseline_id))
        return stop(restart);
      step.reviewPage=step.pairDispatched?reviewStamp(v):null;
      step.last=v.observed_at;
      step.preview=null;
      step.changed=v.observation_changed;
      step.single=!!s.statuses.reference_change_candidate;
      step.padNet=!!s.statuses.pin_net_change_candidate;
      step.total=s.total;
      step.gapCount=s.gaps.length;
      step.subset=s.change_scope.schematic_subset===true;
      step.inventoryOnly=s.gaps.includes('schematic_inventory_only');
      step.emptyInventory=s.gaps.includes('schematic_inventory_empty');
      step.incompleteAdditions=s.new_component_terminals?.unverified_components??0;
      const evidence=s.change_scope.terminal_evidence;
      step.ready=!step.dispatched && !v.observation_changed && s.parent_count===1 && !s.gaps.length &&
        s.categories.candidate>0 && !s.categories.ambiguous && !s.categories.unknown &&
        s.change_scope.schematic_subset===false && s.change_scope.pads_part_table_present===true &&
        evidence?.unverified===0 && evidence.incomplete_inventories===0 && evidence.unknown_number_observations===0;
      step.candidates=s.categories.candidate??0;
      if(!step.ready && !step.dispatched){step.second=null;step.secondAt=null;}
      step.observedAgain=!!step.dispatched;
      step.message=step.dispatched?'已按原始基线重新观察。未见的行仍需核实，回执和保存状态不变。':'';
      return true;
    }
    function matchesPreview(v,a,whole,t){
      if(!step.baseline_id || step.dispatched || !same(v,step,['schematic_id','page_id']) || v.captured_at!==step.issued
          || v.schematic_revision!==step.revision || v.pcb_revision!==step.boardRevision ||
          v.capture_expires_at!==step.expires || t>=v.expires_unix || v.expires_unix>t+600 ||
          v.request?.capture_id!==step.capture_id || v.request?.pcb_id!==step.pcb_id || v.tab_id!==step.pcbTab)return false;
      if(!whole){
        const candidates=a.change?.kind==='reassign_pad_net'?step.padNet:step.single;
        return candidates && !step.changed && !step.second && api().boardEco?.preview(v,a) &&
          a.expected_pcb_revision===step.boardRevision;
      }
      return step.ready && !!step.second && api().nativeEco?.preview(v,a) &&
        v.baseline_at===step.baselineAt && v.schematic_rechecked_at===step.secondAt &&
        v.request.schematic_recheck_capture_id===step.second && v.request.baseline_id===step.baseline_id &&
        v.snapshot_id===step.snapshot && v.summary.categories.candidate===step.candidates &&
        v.summary.total===step.total;
    }
    function submitted(id,v,a,c){
      const p=step.preview,r=a?.request;
      step.preview=null;step.ready=false;
      if(!p || p.expires<=now() || p.id!==id || p.plan_id!==a.plan_id || !r || !same(r,step,['project','project_id','board_id']) ||
          r.capture_id!==step.capture_id || r.pcb_id!==step.pcb_id || v.window_id!==step.window_id)
        return fail(id,uncertain);
      if(id===submit){
        if(!api().nativeEco?.receipt(v,a) || v.tab_id!==step.pcbTab || v.native_parent_id!==step.schematic_id ||
            v.before_revision!==p.revision || v.pcb_revision!==step.boardRevision || v.snapshot_id!==step.snapshot ||
            v.baseline_id!==step.baseline_id || v.schematic_recheck_capture_id!==step.second)
          return fail(id,uncertain);
        step.pairDispatched=v.dispatched===true && c.tab_id===step.pcbTab &&
          api().boardCompare?.lookup?.(c,step.board_id,now())===step.second;
        step.message=v.dispatched===false?'原生操作未派发。请先核对计划回执与原板。':
          v.dispatched===true?'已调用原生整板接口。请处理原窗口可能出现的确认，再核对回执与原板。':
          '原生导入是否派发尚不明确。请先检查原生窗口与回执，切勿重试。';
      } else {
        if(!api().boardEco?.receipt(v,a)||v.before_revision!==p.revision ||
            r.change?.kind!==p.kind || r.change.unique_id!==p.uid || r.change.from!==p.from || r.change.to!==p.to ||
            v.primitive_id!==p.component || p.pad && (p.pad!==v.pad_id || r.change.number!==p.number ||
              r.change.designator!==p.designator || r.expected_pcb_revision!==step.boardRevision))
          return fail(id,uncertain);
        step.message=p.pad?'已读回一个焊盘的目标网络，未保存、未布线。请复核飞线和覆铜并运行 DRC，再按原基线核对。':
          '只读回了一件位号，未请求保存。核对文字间距，再按原基线复核。';
      }
      step.preview=null;
      return true;
    }
    function observe(token,id,v,a,c){
      if(!ticket||token!==ticket.token)return false;
      const started=ticket;
      ticket=null;generation++;
      try{
        const t=now(),r=id===submit||id===rename?a?.request:a;
        if(id!==started.id||!target(c)||started.context!==stamp(c)||started.args!==JSON.stringify(a)||
            !r||c.project!==r.project||c.project_id!==r.project_id||c.board_id!==r.board_id||
            r.window_id!=null&&c.window_id!==r.window_id||id!==capture && (!pcb(c)||c.pcb_id!==r.pcb_id) ||
            step && !belongs(c))return stop(missing);
        if(!v || v.code || v.error || v.issue || v.problem)return fail(id,
          v?.code==='eco_schematic_recheck_required'?'两次采集的来源或网表未通过预检，请回原页从头核对。':undefined);
        if(step&&!live(t))return stop(expired);
        if(id!==rename && id!==submit && !same(c,v.editor,project))return fail(id,missing);
        if(id===capture)return captured(v,a,c,t);
        if(!step)return stop('本窗口缺少首份采集，请从原理图页开始。');
        if(id===review)return checked(v,a,c,t);
        if(id===submit||id===rename)return submitted(id,v,a,c);
        const whole=id===preview;
        if(!matchesPreview(v,a,whole,t))return fail(id,restart);
        step.preview={id:whole?submit:rename,plan_id:v.plan_id,revision:v.revision,
          kind:v.request.change?.kind,number:v.request.change?.number,designator:v.request.change?.designator,
          pad:v.before?.pad_id,
          uid:v.request.change?.unique_id,from:v.request.change?.from,to:v.request.change?.to,
          component:v.before?.component_id,expires:v.expires_unix};
        return true;
      }catch{return fail(id,restart);}
    }
    function model(ctx,source=''){
      const actions=[],t=now();
      const show=(label,note,stepNo=0,warning=false)=>({label,note,step:stepNo,warning,actions});
      const add=(label,id,args)=>{if(id!==source && [review,compare,capture,preview,'operation.status'].includes(id))
        actions.push([label,tool(id,args)]);};
      if(!step){
        if(reason)return show('本轮带入已停止',reason,0,true);
        if(!target(ctx) || !page(ctx) && !pcb(ctx))return null;
        if(pcb(ctx))return show('从原理图开始','要把原理图变更带到此板，请先在同一编辑器窗口激活原页并刷新目录。');
        if(source!=='project.documents' && source!==capture)add('填写原理图采集',capture,{
          ...pick(ctx,board),page_id:ctx.page_id,schematic_id:ctx.schematic_id});
        return show('先采集原理图','请核对逻辑板与活动原页，手动采集。后续可单件改位号、单焊盘改网，或检查原生整板导入的条件。',1);
      }
      if(!live(t)){
        stop(expired);
        return show('本轮带入已停止',reason,0,true);
      }
      if(project.some(k=>ctx?.[k] && ctx[k]!==step[k])){
        stop(missing);
        return show('目标已变化',reason,0,true);
      }
      if(!target(ctx))return show('待刷新活动文档',step.dispatched?uncertain:'请刷新桌面工程目录，核实当前窗口、逻辑板与活动文档。');
      if(!belongs(ctx)){
        stop(missing);
        return show('目标已变化',reason,0,true);
      }
      const base=pick(step,board),sourceArgs={...base,schematic_id:step.schematic_id,page_id:step.page_id};
      if(step.definitions)sourceArgs.check_project_footprints=true;
      const requested={...base,pcb_id:ctx.pcb_id,capture_id:step.capture_id};
      const native={...requested,baseline_id:step.baseline_id,expected_snapshot:step.snapshot,
        schematic_recheck_capture_id:step.second};
      const fresh=api().boardCompare?.lookup?.(base,step.board_id,t);
      if(fresh && fresh!==(step.second||step.capture_id) || step.pairDispatched && fresh!==step.second){
        stop('本窗口出现了不同的采集，请从活动原理图页重新开始。');
        return show('采集已替换',reason,0,true);
      }
      if(!step.baseline_id){
        if(!pcb(ctx))return show('原理图已采集','请切到同一逻辑板的 PCB，刷新桌面工程目录。建立基线时会读取整板。',2);
        if(source!==compare)add('填写整板复核基线',review,requested);
        return show('记录当前 PCB','保留板面变更前的证据。先看候选和缺口，再决定单件或整板范围。',2);
      }
      const repeat=()=>{
        if(pcb(ctx) && source!==review)add('按原基线复核',review,{...requested,baseline_id:step.baseline_id});
      };
      if(step.dispatched){
        if(step.plan && source!=='board.import_apply' && source!=='board.eco_apply')
          add('核对原计划回执','operation.status',{plan_id:step.plan});
        if(!step.second || currentPair(ctx,t) || !fresh && !step.pairDispatched)repeat();
        if(step.observedAgain)return show('已重新核对原板',step.message,5,true);
        return show('核对原板与回执',(step.message||uncertain)+' '+(pcb(ctx)?
          '先确认原生流程已结束。复核须使用首个原理图采集。':'请回到原 PCB，刷新目录后按原基线对照。'),5,true);
      }
      if(step.preview){
        if(t>=step.preview.expires){
          repeat();
          return show('预检计划已过期','请重新读取原板及来源，不沿用旧计划。',4,true);
        }
        return show('请核对预检结果',step.preview.id===submit?
          '整板导入可能改变器件、位号、网络和已有铜。请核对计划范围，并在原预检页手动决定是否提交。原生界面如有选择，请自行逐项确认。':
          step.preview.pad?'本次只预检一个焊盘的网络分配。请手动核对器件身份、原始脚号、板上原网和原理图目标网，不自动保存或布线。提交后请运行 DRC。':
          '本次只预检一个现有器件的位号。请在原预检页核对器件身份和新旧位号，另行决定是否提交。',4,true);
      }
      const references=()=>{
        if(!pcb(ctx) || source===compare || source===review)return;
        if(step.single)
          add('查看逐件位号候选',compare,{...requested,view:'changes',change_category:'candidate',
            change_status:'reference_change_candidate'});
        if(step.padNet)
          add('查看单焊盘改网候选',compare,{...requested,view:'changes',change_category:'candidate',
            change_status:'pin_net_change_candidate'});
      };
      if(!step.ready){
        repeat();
        if(!step.changed)references();
        const detail=step.changed?'当前板或清单与基线有变化。请重新采集并另建基线。':
          step.emptyInventory?'原理图器件清单为空。请检查活动原页和采集范围，勿据此删除板上器件。':
          step.incompleteAdditions?'有 '+step.incompleteAdditions+' 件新增候选的端子未核实。请检查引脚清单、脚号和网络后重新采集。':
          step.inventoryOnly?'单页器件清单已核对。工程内还有其他原理图，当前网表不能独立证明电气范围。可继续核对具体条目。':
          step.subset?'工程含多份原理图，采集仅覆盖可核实的子集。原生整板导入要求全工程仅一份原理图，可含多页。':
          step.gapCount?'存在 '+step.gapCount+' 类证据缺口，整板导入的前提未齐。请查阅复核明细。':
          '本次未取得可继续的整板候选。请核对观察范围、端子和封装。';
        return show('保留清单供核对',detail+(step.single||step.padNet?' 单项修改仍须单独预检。':''),2,true);
      }
      if(!step.second){
        if(page(ctx)){
          if(t<=step.baselineAt)return show('等待下一秒',step.message||'请在基线建立的下一秒或之后手动重新采集原页。',3);
          add('再次采集原页',capture,sourceArgs);
          return show('复核原理图来源','须读取相同标签上的同一页。保留首份采集作为整板基线。',3);
        }
        references();
        return show('核对 '+step.candidates+' 项候选','单项预检区分一件位号和一个焊盘改网。若要原生整板导入，请先查看完整清单，再切回最初的原理图页并刷新目录。',3);
      }
      if(page(ctx))return show('返回建立基线的 PCB',step.message+' '+handoff,4);
      add('填写整板导入预检',preview,native);
      return show('两份采集已就绪','预检会再次核对原理图证据、活动 PCB 标签及基线。预检后仍须单独确认整板范围。',4);
    }

    function render(host,choices){
      if(!host||typeof choices?.context!=='function')return false;
      const previous=Array.from(host.children).find(node=>node.className==='eco-guide');
      if(previous){
        if(typeof previous.remove==='function')previous.remove();
        else host.replaceChildren(...Array.from(host.children).filter(n=>n!==previous));
      }
      const ctx=choices.context(), item=model(ctx,choices.id);
      if(!item)return false;
      const node=(tag,cls,label)=>{
        const n=document.createElement(tag);
        n.className=cls;
        if(label)n.textContent=label;
        return n;
      };
      const panel=node('aside','eco-guide');
      panel.setAttribute('aria-label','工程变更分步核对');
      const line=node('div','eco-guide-head'),body=node('div','eco-guide-copy'),buttons=node('div','eco-guide-buttons');
      line.append(node('span','eco-guide-stage',item.step?'ECO · '+item.step+'/5':'ECO'),
        node('strong',item.warning?'eco-guide-alert':'',item.label));
      body.append(line,node('p','eco-guide-note',item.note));
      if(step){
        const d=new Date(step.expires*1000);
        line.append(node('span','eco-guide-time','初次采集至 '+d.toLocaleTimeString('zh-CN',{hour12:false})));
      }
      const mark=generation,scope=stamp(ctx);
      const button=(label,fn,clear=false)=>{
        const b=node('button','btn',label);
        if(clear)b.setAttribute('data-eco-clear','true');
        b.type='button';
        b.addEventListener('click',()=>{
          if(!b.isConnected || !host.contains(b))return;
          let active=null;
          try{active=choices.current?.();}catch{}
          if(!active || mark!==generation || stamp(active)!==scope){
            choices.notify?.('输入或活动目标已改变，请刷新后再操作。','error');
            return;
          }
          fn(active);
        });
        buttons.append(b);
      };
      if(typeof choices.open==='function'){
        for(const [label,next] of item.actions)button(label,active=>{
          if(!model(active,choices.id)?.actions.some(([l,d])=>l===label && equal(d,next))){
            choices.notify?.('证据过期或目标已变化，请重新核对。','error');
            return;
          }
          choices.open(next);
        });
      }
      if(step||reason)button('清除分步引导',()=>{
        reset();
        render(host,choices);
      },true);
      panel.append(body,buttons);
      host.append(panel);
      return true;
    }
    return Object.freeze({begin,observe,render,reset,model,reviewAccess});
  }
  if(typeof window!=='undefined')window.ecoWorkflow=session();
  if(typeof module!=='undefined'&&module.exports)module.exports={session};
})();
