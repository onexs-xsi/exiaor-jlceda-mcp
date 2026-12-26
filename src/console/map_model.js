(() => {
  'use strict';
  const names={component:'器件',marker:'网络标记',pin:'引脚',wire:'导线',text:'文字',graphic:'图形',
    pad:'焊盘',via:'过孔',track:'直线轨迹',outline:'板框层图形',arc:'圆弧端点'};
  const palette={component:'#52d0bd',marker:'#e5b369',pin:'#afede3',wire:'#81c9fd',text:'#c9d8db',
    graphic:'#90a7bb',pad:'#f3bd6a',via:'#b7b4ff',track:'#7bbff2',outline:'#d7e1a1',arc:'#e99dd6'};
  const text=v=>typeof v==='string' && v.trim().length>0;
  const hash=s=>typeof s==='string' && /^[a-f0-9]{64}$/.test(s);
  const number=n=>Number.isFinite(n) && Math.abs(n)<=1e10;
  const bounds=b=>Array.isArray(b) && b.length===4 && b.every(number) && b[0]<=b[2] && b[1]<=b[3];
  const project=(e,d)=>({project:e.project,project_id:e.project_id,window_id:e.window_id,document_id:d.id,tab_id:d.tab_id});
  const sameTarget=(target,c)=>c && ['project','project_id','window_id','document_id','tab_id'].every(k=>!c[k]||c[k]===target[k]);
  const label=r=>r.label||r.net||r.id;
  function validRow(r) {
    if (!r || !text(r.id) || !Object.hasOwn(names,r.kind) || !bounds(r.bounds) || typeof r.unique_id!=='boolean' ||
        !Array.isArray(r.data) || r.data.length>8192 || !r.data.every(number) || r.data.length%2 ||
        r.net!=null && typeof r.net!=='string' || r.label!=null && typeof r.label!=='string' ||
        r.owner_id!=null && !text(r.owner_id) || r.layer!=null && !Number.isSafeInteger(r.layer))return false;
    switch(r.shape) {
      case 'point':return r.data.length===2;
      case 'circle':return r.data.length===2 && number(r.radius) && r.radius>0;
      case 'segments':return r.data.length>=4 && r.data.length%4===0;
      case 'endpoints':return r.data.length===4;
      case 'box':return bounds(r.data);
      case 'path':return r.data.length>=4;
      default:return false;
    }
  }

  function observe(v,args) {
    const d=v?.document,e=v?.editor;
    if (!args || !text(e?.project) || !text(e.project_id) || !hash(e.window_id) ||
        !text(d?.id) || !text(d.name) || !text(d.tab_id) || !['page','pcb'].includes(d.kind) ||
        e.project!==args.project || e.project_id!==args.project_id || args.document_id!==d.id ||
        !sameTarget(project(e,d),args) || v.units!==(d.kind==='page'?'10 mil':'mil') ||
        v.source_stable!==true || !hash(v.snapshot_id) || (args.expected_snapshot!=null && v.snapshot_id!==args.expected_snapshot) ||
        v.view!==(args.view??'summary') || v.error || v.code || v.issue ||
        !Array.isArray(v.items) || v.items.length>32000 || !v.items.every(validRow) ||
        !Number.isSafeInteger(v.total) || v.total<0 || v.total>32000 || v.total<v.items.length ||
        !v.counts || Object.keys(v.counts).some(k=>!Object.hasOwn(names,k) || !Number.isSafeInteger(v.counts[k]) || v.counts[k]<0) ||
        Object.values(v.counts).reduce((a,b)=>a+b,0)!==v.total || !Array.isArray(v.coverage) ||
        v.coverage.some(c=>!text(c?.family) || !['unavailable','partial','observed'].includes(c.state)) ||
        (v.total?!bounds(v.extent):v.extent!==null)) return null;
    for(const k of ['layer','net','family','bounds','query']) {
      if(JSON.stringify(v.filters?.[k]??null)!==JSON.stringify(args[k]??null))return null;
    }
    if(v.view==='summary'?v.items.length!==0:v.view==='canvas'?v.items.length!==v.total:
       v.view!=='objects'||v.offset!==(args.offset??0)||v.items.length!==Math.max(0,Math.min(args.limit??20,v.total-v.offset)))return null;
    const issues=v.coverage.filter(c=>c.state!=='observed').map(c=>c.family);
    const warnings=issues.length?['数据不完整 · '+issues.join(' / ')]:[];
    const notes=['抽象几何视图。器件可能仅有锚点，焊盘为中心点，弧仅列端点。未绘制实际符号和覆铜。'];
    const base={title:d.kind==='page'?'原理图几何索引':'PCB 几何索引',subject:e.project+' · '+d.name,
      range:v.total+' 个对象 · '+v.units,facts:Object.entries(v.counts).map(([k,n])=>[names[k],n]),notes,warnings};
    const rows=v.items.slice(0,60).map(r=>[[names[r.kind],...(r.layer!=null?['层 '+r.layer]:[])],
      [label(r),...(label(r)===r.id?[]:[r.id])],[r.bounds.slice(0,2).join(', ')+' → '+r.bounds.slice(2).join(', ')]]);
    if (v.items.length>rows.length) notes.push('表格仅列出本次返回的前 60 行。');
    return {model:{...base,headers:['类别','对象','范围 · '+v.units],rows},target:project(e,d),issues};
  }

  function matches(rows,q,kind,layer) {
    const needle=q.trim().toLowerCase();
    return rows.filter(r=>(!kind||r.kind===kind) && (!layer||String(r.layer)===layer) &&
      (!needle || [r.id,r.label,r.owner_id,r.net].some(x=>typeof x==='string' && x.toLowerCase().includes(needle))));
  }
  function extent(rows) {
    if (!rows.length)return null;
    const b=[...rows[0].bounds];
    for(const r of rows)for(let i=0;i<4;i++)b[i]=(i<2?Math.min:Math.max)(b[i],r.bounds[i]);
    return b;
  }
  const clamp=n=>Math.min(1e5,Math.max(1e-9,n));
  function fit(b,w,h) {
    if (!bounds(b)||!(w>0&&h>0))return {x:0,y:0,z:1};
    return {x:(b[0]+b[2])/2,y:(b[1]+b[3])/2,z:clamp(.84*Math.min(w/Math.max(20,b[2]-b[0]),h/Math.max(20,b[3]-b[1])))};
  }
  const native=(a,X,Y)=>[a.x+(X-a.w/2)/a.z,a.y-(Y-a.h/2)/a.z];
  const pixel=(a,x,y)=>[(x-a.x)*a.z+a.w/2,(a.y-y)*a.z+a.h/2];
  function zoom(a,X,Y,factor) {
    const [x,y]=native(a,X,Y);
    a.z=clamp(a.z*factor);
    a.x=x-(X-a.w/2)/a.z;a.y=y+(Y-a.h/2)/a.z;
  }
  function distance(row,x,y) {
    const data=row.data;
    const [a,b,c,d]=row.bounds;
    if (row.shape==='box' && row.kind==='component' && x>=a && x<=c && y>=b && y<=d)return 0;
    if (row.shape==='box')return x>=a && x<=c && y>=b && y<=d?Math.min(x-a,c-x,y-b,d-y):
      Math.hypot(Math.max(a-x,0,x-c),Math.max(b-y,0,y-d));
    if (row.shape==='circle') {
      const gap=Math.hypot(x-data[0],y-data[1])-row.radius;
      return row.kind==='via'?Math.max(0,gap):Math.abs(gap);
    }
    if (row.shape==='point')return Math.hypot(x-a,y-b);
    let best=Infinity;
    for(let i=0;i+3<data.length;i+=row.shape==='path'?2:4) {
      const sx=data[i],sy=data[i+1],dx=data[i+2]-sx,dy=data[i+3]-sy;
      if(row.shape==='endpoints')return Math.min(Math.hypot(x-sx,y-sy),Math.hypot(x-sx-dx,y-sy-dy));
      const f=Math.max(0,Math.min(1,((x-sx)*dx+(y-sy)*dy)/(dx*dx+dy*dy||1)));
      best=Math.min(best,Math.hypot(x-sx-dx*f,y-sy-dy*f));
    }
    return best;
  }
  function hit(rows,view,X,Y) {
    const [x,y]=native(view,X,Y);
    let best=Infinity,object=null;
    for(const row of rows) {
      const [a,b,c,d]=row.bounds,pad=7/view.z;
      if(x<a-pad||x>c+pad||y<b-pad||y>d+pad)continue;
      const delta=distance(row,x,y)*view.z;
      const cost=delta+(row.kind==='component'&&row.shape==='box'?5:row.shape==='point'?0:1);
      if(delta<=7 && cost<best){best=cost;object=row;}
    }
    return object;
  }
  function action(r,v) {
    if(!validRow(r) || !v.items.includes(r))return null;
    const target=project(v.editor,v.document);
    let id=r.id;
    if (r.owner_id) {
      const parents=v.items.filter(p=>p.id===r.owner_id && p.kind==='component' && p.unique_id);
      if(parents.length!==1)return null;
      id=parents[0].id;
    } else if (!r.unique_id || r.kind==='pin')return null;
    return {id:'editor.view',kind:'set_selection',args:{...target,change:{kind:'set_selection',ids:[id],zoom:true}},
      title:r.owner_id?'在 EDA 定位所属器件':'在 EDA 定位此对象'};
  }
  function viewport(v,args) {
    const d=v?.document,e=v?.editor,mode=args?.mode??'native',g=v?.geometry;
    if(!['native','geometry'].includes(mode)||(v?.mode??'native')!==mode)return null;
    if(mode==='geometry' && (!g || !bounds(g.extent) || g.y_axis!=='up' ||
        g.layer!==(args.layer??null) || g.highlight_net!==(args.highlight_net??null) ||
        !Array.isArray(g.incomplete) || !Number.isSafeInteger(g.objects) || g.objects<=0 ||
        !Number.isSafeInteger(g.highlighted) || g.highlighted<0 || g.highlighted>g.objects ||
        (g.highlight_net!=null)!==(g.highlighted>0) ||
        g.units!==(d?.kind==='page'?'10 mil':'mil') ||
        v.width_px!==1600 || v.height_px!==1060))return null;
    if (!args || !text(e?.project) || !text(e.project_id) || !hash(e.window_id) ||
        !text(d?.id) || !text(d.name) || !text(d.tab_id) || !['page','pcb'].includes(d.kind) ||
        e.project!==args.project || e.project_id!==args.project_id || args.document_id!==d.id ||
        !sameTarget(project(e,d),args) || v.source_stable!==true || v.rendered_geometry_verified!==false ||
        v.mime_type!=='image/png' || !Number.isFinite(Date.parse(v.captured_at)) || !hash(v.sha256) ||
        ![v.width_px,v.height_px].every(n=>Number.isSafeInteger(n)&&n>0&&n<=16384) ||
        v.width_px*v.height_px>32000000 || !Number.isSafeInteger(v.bytes) || v.bytes<45 || v.bytes>8388608 ||
        typeof v.png_base64!=='string' || v.png_base64.length!==Math.ceil(v.bytes/3)*4 ||
        !v.png_base64.startsWith('iVBORw0KGgo') || /[^0-9A-Za-z+/=]/.test(v.png_base64))return null;
    const {png_base64,...info}=v;
    return {info,url:'data:image/png;base64,'+png_base64};
  }
  const api={viewport,names,palette,label,observe,extent,fit,matches,native,pixel,zoom,hit,action,sameTarget};
  if(typeof window==='undefined')module.exports=api;
  else window.nativeMap=Object.freeze(api);
})();
