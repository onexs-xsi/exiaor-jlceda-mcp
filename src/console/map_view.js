(() => {
  'use strict';
  const {names,palette,label,observe,extent,fit,matches,native,pixel,zoom,hit,action,sameTarget}=window.nativeMap;
  const node=(tag,cls,txt)=>{
    const e=document.createElement(tag);
    if(cls)e.className=cls;
    if(txt!=null)e.textContent=String(txt);
    return e;
  };
  const button=(text,fn,cls='')=>{
    const b=node('button','btn '+cls,text);
    b.type='button';b.addEventListener('click',fn);return b;
  };
  function selector(title,pairs) {
    const s=node('select','input');
    s.setAttribute('aria-label',title);
    for(const [v,n] of [['',title],...pairs])s.add(new Option(n,v));
    return s;
  }
  const number=n=>Number(n.toFixed(3)).toString();
  const xy=coords=>coords.map(number).join(', ');
  function grid(c,a,units) {
    const target=74/a.z;
    const exp=10**Math.floor(Math.log10(target));
    const spacing=[1,2,5,10].find(k=>k*exp>=target)*exp;
    const step=spacing*a.z;
    const [ox,oy]=pixel(a,0,0);
    c.fillStyle='#101f28';c.fillRect(0,0,a.w,a.h);
    if(!Number.isFinite(step)||step<1)return;
    const gx=((ox%step)+step)%step,gy=((oy%step)+step)%step;
    c.lineWidth=1;c.strokeStyle='#20333d';c.beginPath();
    for(let x=gx;x<a.w;x+=step){c.moveTo(Math.floor(x)+.5,0);c.lineTo(Math.floor(x)+.5,a.h);}
    for(let y=gy;y<a.h;y+=step){c.moveTo(0,Math.floor(y)+.5);c.lineTo(a.w,Math.floor(y)+.5);}
    c.stroke();c.strokeStyle='#39505c';c.beginPath();
    if(ox>=0 && ox<=a.w){c.moveTo(ox,0);c.lineTo(ox,a.h);}
    if(oy>=0 && oy<=a.h){c.moveTo(0,oy);c.lineTo(a.w,oy);}
    c.stroke();
    c.fillStyle='#98b8c3';c.font='11px Consolas,monospace';
    const unit=spacing>=.001?number(spacing):spacing.toExponential(1);
    c.fillText('Δ '+unit+' × '+units,14,a.h-14);
  }

  function paint(c,a,r,emphasis) {
    const ink=emphasis?'#fff19d':palette[r.kind],line=r.data;
    const [x,y]=pixel(a,line[0],line[1]);
    c.strokeStyle=ink;c.fillStyle=ink;
    c.lineWidth=emphasis?3:Math.max(1.25,Math.min(5,(r.width||0)*a.z));
    c.beginPath();
    if (r.shape==='point') {
      const radius=emphasis?5:r.kind==='component'?4:r.kind==='pin'?2:3;
      if(['pad','component','text'].includes(r.kind)) c.rect(x-radius,y-radius,radius*2,radius*2);
      else c.arc(x,y,radius,0,2*Math.PI);
      c.fill();
    } else if (r.shape==='circle') {
      c.arc(x,y,Math.max(2,r.radius*a.z),0,Math.PI*2);c.stroke();
    } else if(r.shape==='box') {
      const [u,v]=pixel(a,line[2],line[3]);
      c.rect(x,y,Math.max(1,u-x),Math.min(-1,v-y));
      if (r.kind==='component') {
        c.fillStyle=emphasis?'#fff19d26':'#52d0bd16';c.fill();
      }
      c.stroke();
    } else {
      for(let i=0;i<line.length;i+=2) {
        const [u,v]=pixel(a,line[i],line[i+1]);
        if(r.shape==='endpoints'){c.moveTo(u+2,v);c.arc(u,v,2,0,2*Math.PI);}
        else if(i===0 || r.shape==='segments' && i%4===0)c.moveTo(u,v);
        else c.lineTo(u,v);
      }
      c.stroke();
    }
    if(emphasis) {
      const [x1,y1]=pixel(a,r.bounds[0],r.bounds[3]);
      const [x2,y2]=pixel(a,r.bounds[2],r.bounds[1]);
      c.setLineDash([4,4]);c.lineWidth=1.4;
      c.strokeRect(x1-7,y1-7,x2-x1+14,y2-y1+14);
      c.setLineDash([]);
    }
  }
  function draw(canvas,a,rows,selected,units,labels,links) {
    const c=canvas.getContext('2d');
    if(!c)return;
    c.setTransform(canvas.width/a.w,0,0,canvas.height/a.h,0,0);
    grid(c,a,units);
    c.lineJoin='round';c.lineCap='round';
    const [left,top]=native(a,0,0),[right,bottom]=native(a,a.w,a.h);
    const captions=[];
    for(const r of rows) {
      const [x,y,u,v]=r.bounds;
      if(x>right || y>top || u<left || v<bottom)continue;
      if(selected!==r)paint(c,a,r,false);
      if(labels && r.label && ['component','text','marker'].includes(r.kind))captions.push(r);
    }
    if(selected)paint(c,a,selected,true);
    links.draw(c,a);
    c.font='12px "Segoe UI","Microsoft YaHei UI",sans-serif';
    const occupied=[];
    for(const r of (selected?[selected,...captions]:captions)) {
      if(occupied.length>140)break;
      const [x,y]=pixel(a,r.bounds[0],r.bounds[3]);
      const s=label(r).slice(0,36),w=c.measureText(s).width+8;
      const u=Math.max(0,Math.min(x-2,a.w-w)),v=Math.max(0,Math.min(y-22,a.h-19));
      if(x<0||x>a.w || y<0 || y>a.h || occupied.some(([a,b,c])=>a<u+w && u<c && Math.abs(v-b)<20))continue;
      c.fillStyle=r===selected?'#fff19d':'#101f28ed';c.fillRect(u,v,w,18);
      c.fillStyle=r===selected?'#142625':palette[r.kind];c.fillText(s,u+4,v+13);
      occupied.push([u,v,u+w]);
    }
  }

  function connectionBar(root,v,ui,update,details) {
    const page=v.document.kind==='page';
    const bar=node('div','map-connect');
    bar.hidden=true;
    const line=node('div','map-connect-line'),summary=node('strong','map-terminals');
    const axis=selector('选择走向',[['x','先横后竖'],['y','先竖后横'],...(page?[]:[
      ['direct','两点直连'],['diagonal_first','先走 45° 再沿长轴'],['diagonal_last','先沿长轴再走 45°'],
      ['avoid','同层正交避障'],['avoid_45','同层避障 · 45° 削角'],['avoid_layers','多层避障草稿']])]);
    const input=node('input','input');
    input.placeholder=page?'网络名':'线宽 (mil)';
    input.setAttribute('aria-label',input.placeholder);
    input.type=page?'text':'number';
    const copper=node('input','input');
    if(!page){
      input.step='any';input.min='0';
      copper.placeholder='异网净距 (mil，可选)';
      copper.setAttribute('aria-label','异网铜最小净距（mil，可选）');
      copper.title='避障必须填写异网铜净距。走线核对所在层，贯穿孔核对跨层铜。';
      copper.inputMode='decimal';
      copper.addEventListener('input',refresh);
    }
    const note=node('div','muted map-connect-note');
    note.setAttribute('aria-live','polite');
    const caption=r=>{
      if (!r)return '等待选择';
      if(page)return label(r);
      const owner=r.owner_id && v.items.find(t=>t.id===r.owner_id&&t.kind==='component');
      return (owner?label(owner)+' · ':'')+'焊盘 '+r.number+' · '+r.net+' ('+r.layer+')';
    };
    let from=null,to=null,points=[];
    const read=()=>window.mapLinks.prepare(v,from,to,{axis:axis.value,net:input.value,width:input.value,copper:copper.value});
    const open=button(page?'准备接线':'准备路径',()=>{
      const ctx=ui.context();
      const {next}=read();
      if(!next || !ctx || ['project','project_id','window_id'].some(k=>ctx[k]!==v.editor[k]) || ctx.document_id!==v.document.id)
        return ui.notify('端点或文档已经改变，请重新读取。','error');
      ui.go('tools',window.pcbSteps?.padRouteFromMap(next,axis.value)??next);
    },'primary');
    const clear=button('清除端点',()=>{
      from=to=null;points=[];input.value=copper.value=axis.value='';
      bar.hidden=true;details();update();
    });
    line.append(summary,axis,input);
    if(!page)line.append(copper);
    line.append(open,clear);bar.append(line,note);root.append(bar);
    function refresh(){
      if(!from)return;
      bar.hidden=false;
      summary.textContent=caption(from)+' → '+caption(to);
      summary.title=summary.textContent;
      const diagonal=!!to&&from.data[0]!==to.data[0]&&from.data[1]!==to.data[1];
      axis.hidden=page?!diagonal:!to;
      const draft=read();
      const path=!['avoid','avoid_45','avoid_layers'].includes(axis.value)&&(!!draft.next || diagonal && axis.value && draft.points.length>2);
      points=draft.points.map((p,i)=>({p,draw:i>0&&path}));
      open.disabled=!draft.next;
      note.textContent=draft.message || '虚线只表示所选路径。下一步核对目标与参数，预览时会重新读取现场并检查连接。';
      update();
    }
    input.addEventListener('input',refresh);axis.addEventListener('change',refresh);
    return {
      draw(c,view){
        if(!points.length)return;
        c.save();c.strokeStyle='#ffd880';c.fillStyle='#173742';c.lineWidth=2.5;
        const dots=points.map(({p})=>pixel(view,...p));
        c.setLineDash([7,5]);c.beginPath();
        dots.forEach(([x,y],i)=>{if(points[i].draw)c.lineTo(x,y);else c.moveTo(x,y);});
        c.stroke();c.setLineDash([]);
        for(const [x,y] of [dots[0],...dots.length>1?[dots.at(-1)]:[]]){
          c.beginPath();c.arc(x,y,6,0,Math.PI*2);c.fill();c.stroke();
        }
        c.restore();
      },
      attach(actions,row){
        if(!window.mapLinks.endpoint(v,row))return;
        if(row!==from)actions.append(button('设为起点',()=>{
          from=row;to=null;input.value=copper.value=axis.value='';refresh();details();
        }));
        if(from && from!==row && row!==to)actions.append(button('设为终点',()=>{
          to=row;axis.value='';refresh();details();
        },'primary'));
      }
    };
  }

  function viewer(host,ui,v,evidence) {
    const target=evidence.target;
    const root=node('div','map-view'),bar=node('div','map-bar');
    const query=node('input','input map-query');
    query.type='search';query.placeholder='查位号、网络、文字或 ID';query.setAttribute('aria-label','搜索图面对象');
    const kind=selector('全部类型',Object.keys(v.counts).map(k=>[k,names[k]+' · '+v.counts[k]]));
    const layers=[...new Set(v.items.map(i=>i.layer).filter(Number.isSafeInteger))].sort((a,b)=>a-b);
    const layer=selector('全部图层',layers.map(k=>[String(k),'层 '+k]));
    const labels=node('input');labels.type='checkbox';labels.checked=true;
    const control=node('label','map-labels');control.append(labels,'标注');
    const counter=node('span','map-count');counter.setAttribute('aria-live','polite');
    bar.append(query,kind);if(layers.length)bar.append(layer);bar.append(control,counter);
    const field=node('div','map-space'),frame=node('div','map-canvas'),canvas=node('canvas');
    canvas.tabIndex=0;canvas.setAttribute('aria-label','图面视图。方向键平移，加减号缩放，按 0 恢复。对象列表支持键盘选择。');
    const footer=node('div','map-coords'),toolbar=node('div','map-toolbar');
    const panel=node('div','map-right'),info=node('div','map-info'),list=node('div','map-list');
    frame.append(canvas,toolbar,footer);panel.append(info,list);field.append(frame,panel);
    const legend=node('div','map-legend');
    for (const [k,n] of Object.entries(v.counts)) {
      const badge=node('span','map-key'),dot=node('i');
      dot.style.background=palette[k];badge.append(dot,names[k]+' '+n);legend.append(badge);
    }
    root.append(bar);
    const links=connectionBar(root,v,ui,update,details);
    root.append(field,legend);
    if(evidence.issues.length)root.append(node('p','map-warning','部分对象没有坐标或无法读取 · '+evidence.issues.join(' / ')));
    const status=node('div','map-line');status.append(node('span','muted','拖动平移，滚轮缩放。仅显示当前快照。器件显示包围框或锚点，焊盘显示中心，弧只标端点。'),
      node('code','mono','快照 '+v.snapshot_id.slice(0,12)));
    root.append(status);
    const more=node('details','map-proof'),proof=node('div','map-proof-data');
    more.append(node('summary','','范围与读取依据'),proof);
    proof.append(node('div','mono',v.document.id+' · '+v.snapshot_id));
    for(const c of v.coverage)proof.append(node('div','',c.family+' · '+(c.state==='unavailable'?'未取得':c.mapped+' / '+c.observed)+
      (c.instances_without_pin_data?' · 未取得 '+c.instances_without_pin_data+' 个器件的引脚':'')));
    root.append(more);
    host.replaceChildren(root);
    let rows=v.items,selected=null,start=0,scheduled=false,defaults=true,drag=null;
    const a={x:0,y:0,z:1,w:10,h:10};
    function update() {
      if(scheduled)return;
      scheduled=true;
      requestAnimationFrame(()=>{
        scheduled=false;
        if(canvas.isConnected)draw(canvas,a,rows,selected,v.units,labels.checked,links);
      });
    }
    function reset() {
      defaults=true;
      Object.assign(a,fit(extent(rows),a.w,a.h));
      update();
    }
    function enlarge(amount,x=a.w/2,y=a.h/2) {
      defaults=false;zoom(a,x,y,amount);update();
    }
    function resize() {
      a.w=Math.max(1,frame.clientWidth);a.h=Math.max(1,frame.clientHeight);
      const dpi=Math.min(2,window.devicePixelRatio||1);
      canvas.width=Math.round(a.w*dpi);canvas.height=Math.round(a.h*dpi);
      if(defaults)reset();else update();
    }
    const watcher=new ResizeObserver(resize);watcher.observe(frame);
    const removal=new MutationObserver(()=>{
      if(!frame.isConnected){watcher.disconnect();removal.disconnect();}
    });
    removal.observe(document.body,{childList:true,subtree:true});
    toolbar.append(button('－',()=>enlarge(.75)),button('＋',()=>enlarge(4/3)),button('适应范围',reset));
    toolbar.children[0].setAttribute('aria-label','缩小');toolbar.children[1].setAttribute('aria-label','放大');
    function details() {
      if(!selected){
        info.replaceChildren(node('strong','','对象信息'),node('p','muted',rows.length?'在图中点选或从列表选取。选中后可准备定位操作。':'当前条件下没有可显示的图元。'));
        return;
      }
      const r=selected;
      info.replaceChildren(node('strong','',label(r)),node('span','mono',r.id));
      const labelLine=[names[r.kind],r.layer!=null?'层 '+r.layer:null,r.net?'网络 '+r.net:null].filter(Boolean).join(' · ');
      info.append(node('p','muted',labelLine));
      const lo=xy(r.bounds.slice(0,2)),hi=xy(r.bounds.slice(2));
      info.append(node('div','map-bounds mono',(lo===hi?lo:lo+' → '+hi)+' · '+v.units));
      if(r.owner_id)info.append(node('div','mono','所属 '+r.owner_id));
      const actions=node('div','map-item-actions');
      actions.append(button('对焦',()=>{
        defaults=false;Object.assign(a,fit(r.bounds,a.w,a.h));update();
      }));
      const targetAction=action(r,v);
      if(targetAction)actions.append(button('准备定位',()=>{
        if(!sameTarget(target,ui.context()))return ui.notify('工程目标已改变，请重新读取。','error');
        ui.go('tools',targetAction);
      },'primary'));
      info.append(actions);
      if(targetAction)actions.lastChild.title=targetAction.title+'，在下一页确认后才会更改 EDA 选择';
      else info.append(node('small','muted','标识归属不明确，仅支持在此视图中对焦。'));
      links.attach(actions,r);
      if(r.kind==='pin' && r.no_connect)info.append(node('small','muted','该引脚已标记禁连。'));
    }
    function showList(){
      list.replaceChildren();
      const n=rows.length;
      if(!n)return;
      const count=40,part=rows.slice(start,start+count);
      const nav=node('div','map-list-nav');
      const back=button('上一页',()=>{start=Math.max(0,start-count);showList();});
      const next=button('下一页',()=>{start+=count;showList();});
      back.disabled=start===0;next.disabled=start+count>=n;
      nav.append(back,node('span','muted',(start+1)+'–'+(start+part.length)),next);
      if(n>count)list.append(nav);
      const body=node('div','map-list-body');
      for(const r of part) {
        const b=button('',()=>choose(r,true),'map-row');
        b.setAttribute('aria-pressed',String(r===selected));b.title=r.id;
        b.append(node('span','',label(r)),node('small','muted',names[r.kind]));
        body.append(b);
      }
      list.append(body);
      const active=body.querySelector('[aria-pressed=true]');
      if(active)body.scrollTop=Math.max(0,active.offsetTop-body.offsetTop-body.clientHeight/2);
    }
    function choose(r,center) {
      selected=r;
      if(r) {
        start=Math.floor(rows.indexOf(r)/40)*40;
        if(center) {
          const [x,y,u,v]=r.bounds;
          a.x=(x+u)/2;a.y=(y+v)/2;defaults=false;
        }
      }
      details();showList();update();
    }
    function filter() {
      rows=matches(v.items,query.value,kind.value,layer.value);
      counter.textContent=rows.length+' / '+v.total+' 个对象';start=0;choose(null,false);reset();
    }
    query.addEventListener('input',filter);kind.onchange=filter;layer.onchange=filter;labels.onchange=update;
    const coord=e=>{const b=canvas.getBoundingClientRect();return [e.clientX-b.left,e.clientY-b.top];};
    canvas.addEventListener('wheel',e=>{e.preventDefault();enlarge(e.deltaY>0?.84:1/.84,...coord(e));},{passive:false});
    canvas.onpointerdown=e=>{
      if(e.button!==0||drag)return;
      const [x,y]=coord(e);drag={x,y,ox:a.x,oy:a.y,id:e.pointerId};canvas.setPointerCapture(e.pointerId);
    };
    canvas.onpointermove=e=>{
      const [x,y]=coord(e);
      if(drag?.id===e.pointerId) {
        a.x=drag.ox-(x-drag.x)/a.z;a.y=drag.oy+(y-drag.y)/a.z;defaults=false;update();
      }
      footer.textContent=xy(native(a,x,y))+' · '+v.units;
    };
    canvas.onpointerup=e=>{
      if(drag?.id!==e.pointerId)return;
      const [x,y]=coord(e);
      if(Math.hypot(x-drag.x,y-drag.y)<4)choose(hit(rows,a,x,y),false);
      drag=null;
    };
    canvas.onlostpointercapture=canvas.onpointercancel=()=>{drag=null;};
    canvas.onkeydown=e=>{
      if(e.ctrlKey||e.altKey||e.metaKey)return;
      const {key:k}=e;
      if(k==='0')reset();
      else if(k==='+'||k==='=')enlarge(4/3);
      else if(k==='-')enlarge(.75);
      else if(k==='Escape')choose(null,false);
      else if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(k)) {
        defaults=false;
        if(k==='ArrowLeft')a.x-=40/a.z;
        if(k==='ArrowRight')a.x+=40/a.z;
        if(k==='ArrowDown')a.y-=40/a.z;
        if(k==='ArrowUp')a.y+=40/a.z;
        update();
      }else return;
      e.preventDefault();
    };
    filter();resize();
  }

  function showViewport(host,observed) {
    const {info:v,url}=observed;
    const settings=node('div','map-line');
    const size=v.width_px+' × '+v.height_px+' px';
    const time=new Date(v.captured_at).toLocaleString('zh-CN',{hour12:false});
    const box=node('div','viewport-box');
    box.setAttribute('tabindex','0');
    const geo=v.mode==='geometry'?v.geometry:null;
    const caption=geo?'原生坐标几何预览':'EDA 当前可见画布';
    box.setAttribute('aria-label',caption);
    const image=node('img');
    image.alt=v.document.name+' · '+caption;
    const toggle=button('原始尺寸',()=>{
      const full=box.classList.toggle('actual-size');
      toggle.textContent=full?'适应窗口':'原始尺寸';
    });
    const note=node('div','map-line muted',geo?
      '几何预览 · '+geo.objects+' 个对象'+(geo.highlighted?' · 高亮 '+geo.highlighted+' 个':'')+
      (geo.incomplete.length?' · 部分对象缺少数据 '+geo.incomplete.join(' / '):'')+
      '。焊盘显示中心，圆弧仅显示端点。请在 EDA 中检查实际图形。':
      '当前缩放下的可见画布，画面可能滞后。图像仅在本机展示，未另存文件。');
    settings.append(node('strong','',v.document.name+' · '+size),node('span','muted',time),toggle);
    const proof=node('details','map-proof');
    proof.append(node('summary','','核对图像信息'),node('div','map-proof-data mono',v.bytes+' 字节 · SHA-256 '+v.sha256),
      node('div','map-proof-data mono','文档 '+v.document.id+' · 标签 '+v.document.tab_id));
    function invalid() {
      toggle.disabled=true;
      box.replaceChildren(node('div','map-warning','图像解码失败或尺寸不符。请重新读取画面。'));
    }
    image.addEventListener('error',invalid,{once:true});
    image.addEventListener('load',()=>{
      if (image.naturalWidth!==v.width_px || image.naturalHeight!==v.height_px) invalid();
    },{once:true});
    box.append(image);
    host.replaceChildren(settings,box,note,proof);
    image.src=url;
  }
  window.showViewport=showViewport;

  window.renderMap=(host,ui,initial={})=>{
    const c=ui.context(),data=ui.documents(),d=data?.active;
    const head=node('div','page-title'),lead=node('div');
    const title=node('h1','','图面查看'),caption=node('p','','仅读取桌面 EDA 的活动文档。平移和缩放只作用于此窗口。');
    lead.append(title,caption);
    const actions=node('div','map-head-actions'),area=node('div','panel map-panel');
    head.append(lead,actions);host.append(head,area);
    actions.append(button('桌面工程',()=>ui.go('project')));
    const blank=txt=>area.replaceChildren(node('div','empty',txt));
    if(!d || !c.project_id || !c.project || !c.window_id || c.document_id!==d.id) {
      blank('请先在桌面工程页核对当前工程和活动文档。');
      return;
    }
    const args={project:c.project,project_id:c.project_id,window_id:c.window_id,document_id:d.id,view:'canvas'};
    caption.textContent=c.project+' · '+d.name+' · '+(d.kind==='page'?'原理图页':'PCB');
    const read=button('几何视图',async()=>{
      if(read.disabled||!host.isConnected)return;
      if(!sameTarget(args,ui.context())){blank('目标已改变，请返回桌面工程重新核对。');return;}
      read.disabled=true;blank('正在核对文档并读取原生坐标…');
      try{
        const value=await ui.call('read',{id:'editor.map',args});
        if(!host.isConnected)return;
        const evidence=observe(value,args);
        if(!evidence || value.document.kind!==d.kind || !sameTarget(args,ui.context()))throw Error('图面与所选文档不一致，请重新核对。');
        viewer(area,ui,value,evidence);
        read.textContent='刷新几何';
        capture.textContent='原生画面';
      }catch(e) {
        if(host.isConnected)blank(({map_changed:'活动文档或读取期间的内容已变化，请刷新工程目录。',
          map_too_large:'该文档超过图面查看上限。可从工具目录分页读取原语。',
          map_unavailable:'无法取得该图面。请核对 EDA 活动文档和窗口。'})[e?.code]??e?.message??'没有读到图面。');
      }finally{read.disabled=false;}
    },'primary');
    const capture=button('原生画面',async()=>{
      if(read.disabled || capture.disabled || !host.isConnected)return;
      const target={project:c.project,project_id:c.project_id,window_id:c.window_id,document_id:d.id};
      if(!sameTarget(target,ui.context())){blank('目标已改变，请返回桌面工程重新核对。');return;}
      capture.disabled=read.disabled=true;
      blank('正在读取 EDA 当前缩放下的画布…');
      try {
        const value=await ui.call('read',{id:'editor.viewport',args:target});
        if(!host.isConnected)return;
        const observed=window.nativeMap.viewport(value,target);
        if(!observed || value.document.kind!==d.kind || !sameTarget(target,ui.context()))
          throw Error('当前视口与所选文档不一致，请重新核对。');
        showViewport(area,observed);
        read.textContent='几何视图';
        capture.textContent='刷新画面';
      } catch(e) {
        if(host.isConnected)blank(({viewport_changed:'当前文档或标签已变更，请核对后重读。',
          viewport_too_large:'画面或来源过大。可尝试读取几何索引。',
          viewport_unavailable:'暂未获取到原生画面。请等 EDA 画布加载完成后重读。'})[e?.code]??e?.message??'无法读取画面。');
      } finally {capture.disabled=read.disabled=false;}
    });
    capture.title='按当前缩放读取 EDA 可见画布 PNG，不调整 EDA 视图。';
    const render=button('区域预览',()=>{
      if(read.disabled||capture.disabled||!host.isConnected)return;
      if(!sameTarget(args,ui.context())){blank('目标已改变，请返回桌面工程重新核对。');return;}
      ui.go('tools',{id:'editor.viewport',args:{project:c.project,project_id:c.project_id,
        window_id:c.window_id,document_id:d.id,mode:'geometry'}});
    });
    render.title='在工具页设置可选的查看区域、PCB 图层或高亮网络，读取一张独立几何图。';
    actions.append(capture,read,render);
    blank('读取后可按位号、网络、图层或对象标识筛选。局部查看不会切换 EDA 标签或保存文档。');
    if(initial.read===true)read.click();
  };
})();
