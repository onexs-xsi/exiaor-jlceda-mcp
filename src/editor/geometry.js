// Render only data captured from this document. All drawing is local to an
// offscreen canvas: it cannot scroll or resize the user's editor.
// Count projected geometry, excluding labels, marker sizes and line widths.
// Bounding boxes alone can match the empty interior of a bend or a ring.
const intersectsCrop=(r,area)=>{
    const [left,bottom,right,top]=area,[x,y,u,v]=r.bounds,d=r.data;
    if(x>right || u<left || y>top || v<bottom)return false;
    switch(r.shape){
        case "point":return true;
        case "box":
            // Only component boxes have a filled interior.
            return r.kind==="component" || x>=left || u<=right || y>=bottom || v<=top;
        case "endpoints":
            // No chord or curve is drawn for a native arc.
            return [0,2].some(i=>d[i]>=left && d[i]<=right && d[i+1]>=bottom && d[i+1]<=top);
        case "circle":{
            const near=Math.hypot(Math.max(left-d[0],0,d[0]-right),Math.max(bottom-d[1],0,d[1]-top));
            const far=Math.hypot(Math.max(d[0]-left,right-d[0]),Math.max(d[1]-bottom,top-d[1]));
            return near<=r.radius && r.radius<=far;
        }
        case "segments":
        case "path":
            // Clip each segment's parameter interval to both axes. Separate
            // segments are not implicitly joined, even on a single wire.
            for(let i=0;i+3<d.length;i+=r.shape==="segments"?4:2){
                let start=0,end=1;
                for(let axis=0;axis<2;axis++){
                    const a=d[i+axis],delta=d[i+axis+2]-a;
                    if(delta===0){
                        if(a<area[axis]||a>area[axis+2])end=-1;
                    }else{
                        const t=(area[axis]-a)/delta,s=(area[axis+2]-a)/delta;
                        start=Math.max(start,Math.min(t,s));
                        end=Math.min(end,Math.max(t,s));
                    }
                }
                if(start<=end)return true;
            }
            return false;
        default:return false;
    }
};
const renderGeometry=async()=>{
    if(schematic && q.layer!=null)return {issue:"geometry_filter"};
    const observation=await captureMap();
    if(observation.issue)return observation;
    const {items,coverage,units}=observation;
    const includes=r=>q.layer==null||r.layer===q.layer;
    const selected=items.filter(includes);
    const area=q.bounds??selected.reduce((e,r)=>[
        Math.min(e[0],r.bounds[0]),Math.min(e[1],r.bounds[1]),
        Math.max(e[2],r.bounds[2]),Math.max(e[3],r.bounds[3])
    ],[Infinity,Infinity,-Infinity,-Infinity]);
    const rows=q.bounds?selected.filter(r=>intersectsCrop(r,area)):selected;
    if(!rows.length)return {issue:"geometry_empty"};
    const highlight=q.highlight_net!=null;
    const focused=r=>highlight && r.net===q.highlight_net;
    const highlights=rows.filter(focused).length;
    if(highlight && !highlights)return {issue:"geometry_no_net"};
    const partial=coverage.filter(g=>g.state!=="observed").map(g=>g.family);
    const W=1600,H=1060,pane=[72,103,W-42,H-85];
    const canvas=new OffscreenCanvas(W,H),ctx=canvas.getContext("2d",{alpha:false});
    const bg="#0b141e",graph="#101e2d",base="#7892aa",ink="#dbe9f5",accent="#59d8c6",warn="#ffd58a";
    const palette={component:accent,marker:"#f7c877",pin:"#ace8dd",wire:"#80bff6",
        text:"#c7d4e4",graphic:"#8595b6",outline:"#edf7cd",track:"#6cb8ef",via:"#c9b5fc",arc:"#f8a2d7",pad:"#ffc477"};
    const midX=(area[0]+area[2])/2,midY=(area[1]+area[3])/2;
    const w=pane[2]-pane[0],h=pane[3]-pane[1],cx=pane[0]+w/2,cy=pane[1]+h/2;
    const axisX=area[2]-area[0],axisY=area[3]-area[1];
    const scale=Math.min((w-72)/Math.max(axisX,q.bounds?1e-6:12),(h-72)/Math.max(axisY,q.bounds?1e-6:12));
    const X=x=>cx+(x-midX)*scale,Y=y=>cy-(y-midY)*scale;
    const num=n=>String(+n.toFixed(5));
    const font=(size,bold=false)=>{ctx.font=(bold?"600 ":"")+size+'px "Segoe UI", "Microsoft YaHei UI", sans-serif';};
    const write=(label,x,y,color,size=16,bold=false,max)=>{
        font(size,bold);ctx.fillStyle=color;
        if(max==null)ctx.fillText(label,x,y);else ctx.fillText(label,x,y,max);
    };
    const format=s=>String(s).replace(/[\x00-\x1f\x7f-\x9f]/g," ").slice(0,96);
    const line=(x,y,u,v)=>{ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(u,v);ctx.stroke();};
    const disc=(x,y,r,fill)=>{ctx.beginPath();ctx.arc(x,y,r,0,2*Math.PI);fill?ctx.fill():ctx.stroke();};
    ctx.fillStyle=bg;ctx.fillRect(0,0,W,H);ctx.fillStyle=graph;ctx.fillRect(pane[0],pane[1],w,h);
    ctx.textBaseline="middle";ctx.textAlign="left";
    ctx.fillStyle=accent;ctx.fillRect(36,30,4,40);
    write(schematic?"SCH  /  GEOMETRY":"PCB  /  GEOMETRY",57,36,accent,15,true);
    write(format(meta.document.name),56,63,ink,24,true,700);
    ctx.textAlign="right";
    write(highlight?"NET   "+format(q.highlight_net):q.layer!=null?"LAYER   "+q.layer:schematic?"ACTIVE PAGE":"ALL OBSERVED LAYERS",pane[2],36,highlight?warn:ink,18,true,650);
    write(rows.length+" objects"+(highlight?"   /   "+highlights+" highlighted":"")+
        (q.layer!=null&&highlight?"   /   L"+q.layer:"")+"   /   "+units,pane[2],65,base,16);
    const nominal=105/scale,unit=Math.pow(10,Math.floor(Math.log10(nominal)));
    const step=unit*([1,2,5,10].find(m=>m*unit>=nominal)??10);
    ctx.lineWidth=1;
    for(const horizontal of [true,false]){
        const mid=horizontal?midX:midY,span=(horizontal?w:h)/scale/2;
        // Integer indices ensure a bounded loop at a large coordinate offset.
        const start=Math.ceil((mid-span)/step);
        ctx.textAlign=horizontal?"center":"right";
        for(let i=0;i<22;i++){
            const v=(start+i)*step;
            if(v>mid+span)break;
            const u=horizontal?X(v):Y(v);
            ctx.strokeStyle=v===0?"#35526a":"#1a2e40";
            if(horizontal){
                line(u,pane[1],u,pane[3]);write(num(v),u,pane[3]+17,base,12,false,80);
            }else{
                line(pane[0],u,pane[2],u);write(num(v),pane[0]-9,u,base,12,false,55);
            }
        }
    }
    ctx.save();ctx.beginPath();
    if(q.bounds)ctx.rect(X(area[0]),Y(area[3]),axisX*scale,axisY*scale);
    else ctx.rect(pane[0],pane[1],w,h);
    ctx.clip();ctx.lineCap="round";ctx.lineJoin="round";
    const order={graphic:0,outline:1,component:2,wire:3,track:3,arc:4,pin:5,pad:5,via:6,marker:7,text:8};
    rows.sort((a,b)=>Number(focused(a))-Number(focused(b))||order[a.kind]-order[b.kind]);
    for(const r of rows){
        const d=r.data,x=X(d[0]),y=Y(d[1]),selected=focused(r);
        const color=selected?"#ffce53":r.kind==="track"&&r.layer===2?"#dd8eaa":palette[r.kind]??base;
        ctx.globalAlpha=selected?1:highlight ? .25 : .95;ctx.fillStyle=ctx.strokeStyle=color;
        ctx.lineWidth=selected?3.5:r.kind==="track"?Math.min(8,Math.max(1.5,(r.width??0)*scale)):1.7;
        switch(r.shape){
            case "box":{
                const u=X(d[2]),v=Y(d[3]);
                ctx.strokeRect(x,v,u-x,y-v);
                if(r.kind==="component"){ctx.globalAlpha*=.08;ctx.fillRect(x,v,u-x,y-v);}
                break;
            }
            case "segments":
                ctx.beginPath();
                for(let i=0;i<d.length;i+=4){ctx.moveTo(X(d[i]),Y(d[i+1]));ctx.lineTo(X(d[i+2]),Y(d[i+3]));}
                ctx.stroke();break;
            case "path":
                ctx.beginPath();ctx.moveTo(x,y);
                for(let i=2;i<d.length;i+=2)ctx.lineTo(X(d[i]),Y(d[i+1]));
                ctx.stroke();break;
            case "circle":disc(x,y,Math.max(2.5,r.radius*scale),false);break;
            case "endpoints":disc(x,y,3,false);disc(X(d[2]),Y(d[3]),3,false);break;
            default:
                if(r.kind==="marker"||r.kind==="component"){
                    line(x-5,y,x+5,y);line(x,y-5,x,y+5);
                }else if(r.no_connect===true){line(x-3,y-3,x+3,y+3);line(x-3,y+3,x+3,y-3);}
                else disc(x,y,selected?4.5:r.kind==="text"?1.75:3,true);
        }
    }
    ctx.globalAlpha=1;
    const labels=[],occupied=new Set();
    if(q.labels!==false){
        const hasRoom=(x,y,width)=>{
            const cells=[];
            for(let i=Math.floor(x/16);i<=Math.floor((x+width)/16);i++)
                for(let j=Math.floor(y/12);j<=Math.floor((y+21)/12);j++){
                    const k=i+200*j;if(occupied.has(k))return false;cells.push(k);
                }
            cells.forEach(k=>occupied.add(k));return true;
        };
        const shown=r=>r.kind==="component" || r.kind==="marker" ||
            (rows.length<=140 && ["pin","pad","text"].includes(r.kind));
        const clip=q.bounds?[X(area[0]),Y(area[3]),X(area[2]),Y(area[1])]:pane;
        for(const r of rows.filter(shown).sort((a,b)=>Number(b.kind==="component")-Number(a.kind==="component"))){
            if(!r.label || labels.length>=260)continue;
            const title=format(r.label).slice(0,32);
            font(15,true);
            const width=Math.min(215,Math.ceil(ctx.measureText(title).width)+10);
            const x=X((r.bounds[0]+r.bounds[2])/2),y=Y((r.bounds[1]+r.bounds[3])/2);
            const direct=r.shape==="box" && (r.bounds[2]-r.bounds[0])*scale>=width;
            for(const [i,j] of [[direct?x-width/2:x+6,y-11],[x-width-7,y-10],[x-width/2,y+8],[x-width/2,y-30]]){
                if(i<clip[0]||i+width>clip[2]||j<clip[1]||j+21>clip[3]||!hasRoom(i,j,width))continue;
                labels.push({i,j,title,width});break;
            }
        }
        ctx.textAlign="left";
        for(const {i,j,title,width} of labels){
            ctx.fillStyle="#0c1622ee";ctx.fillRect(i,j,width,21);
            write(title,i+5,j+10.5,ink,15,true,width-10);
        }
    }
    ctx.restore();ctx.textAlign="left";
    let left=pane[0];
    const present=new Set(rows.map(r=>r.kind));
    const keys=[["component","Body / anchor"],["pin","Pin"],["wire","Wire"],["track","Track"],["pad","Pad center"],["via","Via"],["outline","Outline"],["arc","Arc ends"]];
    for(const [kind,title] of keys)if(present.has(kind)){
        ctx.fillStyle=palette[kind];ctx.fillRect(left,H-39,10,10);
        write(title,left+17,H-34,ink,14);left+=Math.ceil(ctx.measureText(title).width)+47;
    }
    ctx.textAlign="right";
    write(partial.length?"Partial coverage   /   "+partial.join(", "):"Geometry only   /   native coordinates",
        pane[2],H-34,partial.length?warn:base,14,false,Math.max(220,pane[2]-left-18));
    const blob=await canvas.convertToBlob({type:"image/png"});
    return {blob,geometry:{units,extent:area,layer:q.layer??null,highlight_net:q.highlight_net??null,
        objects:rows.length,highlighted:highlights,labels:labels.length,incomplete:partial,
        origin_px:[cx,cy],center:[midX,midY],pixels_per_unit:scale,y_axis:"up"}};
};
