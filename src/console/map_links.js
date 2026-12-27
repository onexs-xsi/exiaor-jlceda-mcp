(() => {
  'use strict';
  const text=t=>typeof t==='string' && !!t.trim() && t===t.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(t);
  // Use only the selected rows of one full, in-memory observation. Never
  // derive IDs from captions or treat a projected segment as verified.
  function endpoint(v,row) {
    if(v?.view!=='canvas'||!row||row.shape!=='point'||!v.items.includes(row)||
        !text(row.id)||!text(row.number)||!Array.isArray(row.data)||row.data.length!==2||
        !Number.isFinite(row.data[0])||!Number.isFinite(row.data[1]))return null;
    const owner=row.owner_id;
    if (owner && (!text(owner) || v.items.filter(p=>p.kind==='component'&&p.id===owner).length!==1))return null;
    if (v.items.filter(p=>p.kind===row.kind && p.owner_id===owner && p.id===row.id).length!==1)return null;
    if(v.document.kind==='page' && row.kind==='pin') {
      if(!owner || row.no_connect!==false || !row.data.every(x=>x>=-2147483648&&x<=2147483647&&Number.isInteger(x*2)) ||
         v.items.filter(p=>p.kind==='pin'&&p.owner_id===owner&&p.number===row.number).length!==1)return null;
      return {component_id:owner,pin_id:row.id,number:row.number};
    }
    if(v.document.kind==='pcb' && row.kind==='pad' && text(row.net) &&
        ([1,2].includes(row.layer) || Number.isInteger(row.layer)&&row.layer>=15&&row.layer<=44) &&
        row.basis===(owner?'native_component_pad_center':'source_matched_board_pad_center')) {
      return {pad_id:row.id,...(owner?{component_id:owner}:{})};
    }
    return null;
  }

  function prepare(v,from,to,options) {
    const page=v.document.kind==='page',a=endpoint(v,from),b=endpoint(v,to);
    const reject=message=>({message,points:[from,to].filter(Boolean).map(r=>r.data)});
    if(!a || !b)return reject('请在同一图面中选择另一个'+(page?'可接线引脚':'同层同网焊盘')+'。');
    const [x,y]=from.data,[u,z]=to.data;
    if(x===u && y===z)return reject('两个端点坐标重合，请重新选择。');
    if(!page && (from.net!==to.net || from.layer!==to.layer))
      return reject('此入口要求两个焊盘同网、同层。含过孔路径可在 PCB 路径清单中指定。');
    const diagonal=x!==u&&y!==z;
    const axis=options.axis;
    if(diagonal&&!['x','y',...(page?[]:['direct'])].includes(axis))
      return reject('请选择两点之间的走线方向。');
    const points=[from.data];
    if(diagonal && axis!=='direct')points.push(axis==='x'?[u,y]:[x,z]);
    points.push(to.data);
    const {project,project_id,window_id}=v.editor;
    const target={project,project_id,window_id};
    if(page) {
      if(!text(options.net))return {points,message:'请填写非空网络名。'};
      const edit={kind:'connect_pins',net:options.net,from:a,to:b,...(diagonal?{first_axis:axis}:{})};
      return {points,next:{id:'schematic.preview',kind:'connect_pins',
        args:{...target,page_id:v.document.id,change:{kind:'drawing',edit},save:false}}};
    }
    const raw=String(options.copper??'').trim();
    const gap=raw===''?undefined:Number(raw);
    if(gap!==undefined && (!Number.isFinite(gap)||gap<0))
      return {points,message:'异网铜最小净距请填写非负数（mil），或留空。'};
    const width=Number(options.width);
    if(!Number.isFinite(width)||width<=0)return {points,message:'请填写正数线宽，单位 mil。'};
    return {points,next:{id:'pcb.route',args:{...target,pcb_id:v.document.id,layer:from.layer,line_width:width,
      net:from.net,start:{x,y},start_pad:a,end_pad:b,...(gap===undefined?{}:{min_foreign_copper_gap_mil:gap}),
      steps:points.slice(1).map(([x,y])=>({kind:'track',to:{x,y}}))}}};
  }
  const api={endpoint,prepare};
  if(typeof window==='undefined')module.exports=api;
  else window.mapLinks=Object.freeze(api);
})();
