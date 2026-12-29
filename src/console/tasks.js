(() => {
  'use strict';
  const phases={submitted:'已提交',queued:'排队中',processing:'处理中',returned:'已返回',
    failed:'失败',unsent:'未发送',review:'待核对'};
  const receipts=new Set(['editor.save','editor.save_pages','project.page_apply','project.structure_apply',
    'schematic.apply','pcb.apply','parts.create_apply','board.import_apply','board.eco_apply','parts.place_apply','parts.link_apply','operation.cancel']);
  const canLookup=(op,id,plan)=>op==='write' && receipts.has(id) && typeof plan==='string' &&
    /^(?:0|[1-9][0-9]{0,19})-[0-9a-f]{64}$/.test(plan);
  const finished=t=>t.ended!==null;
  // Record progress only for tool calls originating in this window. Arguments,
  // support traffic and unbounded viewport payloads are never kept here.
  function ledger(now=()=>Date.now(),cap=32,one=1024*1024,budget=4*1024*1024) {
    const active=new Map(), done=[], results=new Map();
    let bytes=0;
    const drop=id=>{
      bytes-=results.get(id)?.size??0;
      results.delete(id);
    };
    function start(seq,op,args) {
      if (!['read','write'].includes(op) || !Number.isSafeInteger(seq) || seq<1 ||
          typeof args?.id!=='string' || !/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/.test(args.id) ||
          active.has(seq) || done.some(r=>r.seq===seq))return false;
      const plan=args.args?.plan_id;
      active.set(seq,{seq,op,id:args.id,phase:'submitted',started:now(),dispatched:null,ended:null,
        plan:canLookup(op,args.id,plan)?plan:null});
      return true;
    }
    function progress(seq,phase) {
      const row=active.get(seq);
      if (!row || !['queued','processing'].includes(phase) || row.phase==='processing' || row.phase===phase)return false;
      row.phase=phase;
      if(phase==='processing')row.dispatched=now();
      return true;
    }
    function finish(msg) {
      const row=active.get(msg?.seq);
      if (!row) return false;
      active.delete(row.seq);
      row.ended=now();
      if (msg.ok!==true) {
        row.phase=msg.error?.not_sent===true?'unsent':row.op==='write'?'review':'failed';
        row.code=/^[a-z0-9_]{1,64}$/.test(msg.error?.code)?msg.error.code:null;
        if(row.phase==='unsent')row.plan=null;
      } else {
        const r=msg.data;
        row.phase=row.op==='write' && (msg.exact_json!=null || r?.verified===false ||
          ['unknown','rejected','save_failed','partial'].includes(r?.state) || r?.ok===false || r?.error ||
          row.plan && r?.plan_id!==row.plan)?'review':'returned';
        // Live query output must disappear on disconnect. Keep no second copy
        // in the task history or in an expanded task dialog.
        if (row.id!=='editor.viewport' && !row.id.startsWith('plugin.')) {
          const raw=typeof msg.exact_json==='string'?msg.exact_json:JSON.stringify(r);
          if(row.op==='read' && Array.isArray(r?.items) && Number.isSafeInteger(r.total) && r.total>=r.items.length)
            row.observations='本次 '+r.items.length+' 项，共 '+r.total+' 项';
          const n=typeof raw==='string' && raw.length<=one?new TextEncoder().encode(raw).length:Infinity;
          if(n<=one && n<=budget) {
            while (bytes+n>budget && results.size)drop(results.keys().next().value);
            bytes+=n;
            results.set(row.seq,{raw,size:n,exact:msg.exact_json!=null});
          }
        }
      }
      done.unshift(row);
      while(done.length>cap)drop(done.pop().seq);
      return true;
    }
    function invalidateDesktop() {
      for(const row of done) if(!row.id.startsWith('file.'))drop(row.seq);
      return true;
    }
    return {start,progress,finish,invalidateDesktop,
      list:()=>[...active.values(),...done].map(r=>({...r,hasResult:results.has(r.seq)})),
      result:seq=>results.get(seq)?.raw??null,
      display:seq=>{
        const record=results.get(seq);
        if(!record)return '';
        if(record.exact || record.size>128*1024)return record.raw;
        return JSON.stringify(JSON.parse(record.raw),null,2);
      },
      clear:()=>{done.length=0;bytes=0;results.clear();}};
  }
  if(typeof window==='undefined'){module.exports={ledger};return;}

  window.createConsoleTasks=({go,copyText,glyph,title})=>{
    const byId=id=>document.getElementById(id),store=ledger(),dialog=byId('task-window');
    const toggle=byId('task-toggle'),badge=byId('task-count'),host=byId('task-rows'),clear=byId('task-clear');
    const node=(tag,cls='',value='')=>{
      const n=document.createElement(tag);
      if(cls)n.className=cls;
      if(value!=='')n.textContent=value;
      return n;
    };
    const action=(label,click)=>{
      const b=node('button','btn ghost',label);b.type='button';b.onclick=click;return b;
    };
    const seconds=n=>Math.max(0,n/1000).toFixed(1)+' 秒';
    const cards=new Map();
    let timer;
    function elapsed(row,now) {
      const end=row.ended??now;
      return (row.dispatched===null?'用时 '+seconds(end-row.started):
        '等待 '+seconds(row.dispatched-row.started)+' · 处理 '+seconds(end-row.dispatched));
    }
    function tick(){
      const now=Date.now();
      for (const card of cards.values()) if (!finished(card.row)) card.duration.textContent=elapsed(card.row,now);
    }
    function make(row) {
      const item=node('article','task-card');
      const head=node('div','task-head'),body=node('div','task-description');
      const info=node('div','task-facts'),duration=node('span');
      const caption=node('span','task-phase is-'+row.phase,phases[row.phase]);
      const local=new Date(row.started).toLocaleTimeString('zh-CN',{hour12:false});
      const label=title?.(row.id)??row.id;
      body.append(node('strong','',label),node('span','mono',row.id));
      info.append(node('span','',local+' · #'+row.seq+' · '+(row.op==='read'?'读取':'写入')),duration);
      head.append(body,caption);
      item.append(head,info);
      duration.textContent=elapsed(row,Date.now());
      if(row.observations)item.append(node('p','task-observations',row.observations));
      if(row.phase==='review')item.append(node('p','task-caution','请核对回执和目标，再决定如何处理。勿自动重试写入。'));
      if(row.code)item.append(node('code','task-code',row.code));
      if(row.phase==='processing' && row.op==='write')item.append(node('p','task-caution','本机正在处理，请等待回执。'));
      if(row.hasResult || row.plan && finished(row)){
        const commands=node('div','task-actions');
        if (row.hasResult) {
          const raw=node('pre','task-json');raw.tabIndex=0;raw.hidden=true;
          const copy=action('复制结果',()=>copyText(raw.textContent,raw,'任务结果',()=>{copy.textContent='已复制';}));
          copy.hidden=true;
          const open=action('查看结果',()=>{
            const display=raw.hidden;
            raw.textContent=display?store.display(row.seq):'';
            open.textContent=display?'收起结果':'查看结果';
            open.setAttribute('aria-expanded',String(display));
            raw.hidden=copy.hidden=!display;
            copy.textContent='复制结果';
          });
          open.setAttribute('aria-expanded','false');
          copy.title='可能包含本机路径、工程信息或计划标识，请核对后复制。';
          commands.append(open,copy);
          item.append(commands,raw);
        } else item.append(commands);
        if (row.plan && finished(row))commands.append(action('查看操作回执',()=>{
          dialog.close();go('records',{plan_id:row.plan});
        }));
      }
      if (!row.hasResult && row.phase==='returned')
        item.append(node('p','muted','此结果未暂存或已从内存移除。'));
      return {row,item,duration};
    }
    function refresh(){
      const rows=store.list(),active=rows.filter(r=>!finished(r)).length;
      badge.hidden=!active;badge.textContent=String(active);
      toggle.setAttribute('aria-label','本次任务，'+active+' 项进行中');
      if (!dialog.open)return;
      const n=rows.length-active;
      byId('task-summary').textContent=active+' 项进行中，'+n+' 项已结束';
      clear.disabled=n===0;
      for (const [id,card] of cards) {
        if (!rows.some(r=>r.seq===id && r.phase===card.row.phase && r.hasResult===card.row.hasResult)){
          card.item.remove();cards.delete(id);
        }
      }
      if (!rows.length) host.replaceChildren(node('p','task-empty','还没有工具任务。在中控台发起读取或写入后，可在这里查看进度。'));
      else {
        host.querySelector('.task-empty')?.remove();
        rows.forEach((row,i)=>{
          let card=cards.get(row.seq);
          if(!card){card=make(row);cards.set(row.seq,card);}
          if(host.children[i]!==card.item)host.insertBefore(card.item,host.children[i]??null);
        });
      }
      if (active && timer===undefined)timer=setInterval(tick,500);
      if (!active){clearInterval(timer);timer=undefined;}
    }
    toggle.prepend(glyph('activity'));
    toggle.onclick=()=>{if(!dialog.open){dialog.showModal();refresh();}};
    byId('task-close').onclick=()=>dialog.close();
    clear.onclick=()=>{store.clear();refresh();};
    dialog.addEventListener('close',()=>{
      clearInterval(timer);timer=undefined;
      cards.clear();host.replaceChildren();
    });
    const track=method=>(...args)=>{
      // Cosmetic progress must not interrupt request completion.
      try { if(store[method](...args))refresh(); }
      catch { toggle.title='进度显示不可用，请查看工具原始结果。'; }
    };
    return {start:track('start'),progress:track('progress'),finish:track('finish'),
      invalidateDesktop:track('invalidateDesktop')};
  };
})();
