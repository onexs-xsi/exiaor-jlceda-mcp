const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const js=name=>readFileSync(join(__dirname,"../../editor",name+".js"),"utf8");
const logic=["source_guard","pcb_source","pcb_change","pcb_route_guard","pcb_placement","pcb_arrange_layout"].map(js).join("\n");
const layout=new Function(logic+"\nreturn pcbArrangeLayout;")();
const at=(x,y)=>({x,y});
const rect=(x,y,u,v)=>({min:at(x,y),max:at(u,v)});
const part=(id,x,y,r=0)=>({s:{id,at:at(x,y),designator:id,layer:1,rotation:r},pose_agrees:true,
    box:{min_x:x-1,min_y:y-1,max_x:x+1,max_y:y+1}});
const scene=(...parts)=>({parts:new Map(parts.map(p=>[p.s.id,p])),complete:true,outline:{rect:rect(0,0,100,100)}});
const base={fixed_ids:[],forbidden_rects:[],min_component_gap_mil:2,min_outline_gap_mil:2};

test("alignment preserves the other coordinate and rotation; distribution follows input order",()=>{
    const a=part("A",10,20,90),b=part("B",40,40),c=part("C",70,70,270),s=scene(a,b,c);
    const r=layout({...base,layout:{kind:"align",axis:"y",coordinate_mil:15}},s,[b.s,a.s,c.s]);
    assert.equal(r.state,"candidate");
    assert.deepEqual(r.moves.map(m=>[m.id,m.to.at,m.to.rotation]),[["B",at(40,15),0],["A",at(10,15),90],["C",at(70,15),270]]);
    const dist=layout({...base,layout:{kind:"distribute",axis:"x",start_mil:80,end_mil:20}},s,[a.s,b.s,c.s]);
    assert.deepEqual(dist.moves.map(m=>m.to.at),[at(80,20),at(50,40),at(20,70)]);
});
test("matrix avoids fixed, user-forbidden, or occupied-by-later slots without moving another device",()=>{
    const a=part("A",70,10),b=part("B",30,10),f=part("F",10,10);
    const q={...base,fixed_ids:["F"],forbidden_rects:[rect(19,9,21,11)],layout:{kind:"grid",origin:at(10,10),columns:6,rows:1,pitch_x_mil:10,pitch_y_mil:10}};
    const r=layout(q,scene(a,b,f),[a.s,b.s]);
    assert.deepEqual(r.moves.map(m=>m.to.at),[at(40,10),at(50,10)]);
    assert.deepEqual(r.fixed,[{id:"F",at:at(10,10),layer:1,rotation:0}]);
    assert.equal(r.stats.slots_examined,5);
    assert.equal(layout({...q,layout:{...q.layout,columns:3}},scene(a,b,f),[a.s,b.s]).moves,null);
});
test("missing envelope, missing edge, boundary contact and overlap do not yield partial handoffs",()=>{
    const a=part("A",5,30),b=part("B",50,30),L={kind:"align",axis:"x",coordinate_mil:50};
    const q={...base,layout:L};
    assert.equal(layout(q,scene(a,b),[a.s]).reason,"component_gap");
    assert.equal(layout({...q,layout:{...L,coordinate_mil:2}},scene(a,b),[a.s]).reason,"outline_margin");
    assert.equal(layout({...q,layout:{...L,coordinate_mil:19},forbidden_rects:[rect(20,30,23,32)]},scene(a,b),[a.s]).reason,"forbidden_rectangle");
    assert.equal(layout(q,{...scene(a),outline:null},[a.s]).reason,"rectangular_outline_unverified");
    b.box=null;
    assert.equal(layout(q,scene(a,b),[a.s]).reason,"component_envelope_unverified");
});

test("shared per-move clearance re-reads fixed poses and exclusions for both ordinary workflow and single edits",async()=>{
    const a=part("A",5,5),f=part("F",60,60),choices=[a,f];
    const getter=k=>Object.fromEntries(Object.entries(k).map(([name,v])=>["getState_"+name,()=>v]));
    const component=p=>getter({PrimitiveType:"Component",PrimitiveId:p.s.id,PrimitiveLock:false,Layer:1,
        X:p.s.at.x,Y:p.s.at.y,Rotation:0,Designator:p.s.id,Footprint:{uuid:"foot"}});
    const path=[0,0,"L",100,0,100,100,0,100,0,0];
    const row=(type,id,d)=>JSON.stringify({type,id})+"||"+JSON.stringify(d)+"|";
    const source=()=>[row("DOCHEAD","head",{uuid:"b",docType:"PCB"}),row("POLY","edge",{polyType:"NORMAL",
        netName:"",layerId:11,width:1,path}),...choices.flatMap(({s})=>[
        row("COMPONENT",s.id,{layerId:1,angle:0,positionX:s.at.x,positionY:s.at.y,locked:false,groupId:0}),
        row("ATTR",s.id+"-D",{parentId:s.id,key:"Designator",value:s.id})])].join("\n");
    const doc={documentType:3,uuid:"b",parentProjectUuid:"p",tabId:"tab"};
    const eda={dmt_SelectControl:{getCurrentDocumentInfo:async()=>doc},dmt_Pcb:{getCurrentPcbInfo:async()=>doc},
        sys_FileManager:{getDocumentSource:async()=>source()},pcb_PrimitiveComponent:{getAll:async()=>choices.map(component),
            get:async id=>component(choices.find(p=>p.s.id===id))},pcb_Primitive:{findPrimitives:async()=>({total:2,hasMore:false,
            items:choices.map(({s,box:b})=>({primitiveId:s.id,type:"Component",layerId:1,bbox:{left:b.min_x,right:b.max_x,top:b.max_y,bottom:b.min_y}}))}),
        getPrimitivesBBox:async([id])=>{const b=choices.find(c=>c.s.id===id).box;return {minX:b.min_x,minY:b.min_y,maxX:b.max_x,maxY:b.max_y};}},
        pcb_PrimitiveLine:{getAll:async()=>[]},pcb_PrimitiveArc:{getAll:async()=>[]},pcb_PrimitivePolyline:{
            getAll:async()=>[getter({PrimitiveType:"Polyline",PrimitiveId:"edge",Layer:11,Net:"",LineWidth:1,Polygon:{getSource:()=>path}})]}};
    const {assess,snap}=new Function("eda","sameTab","pcb",logic+"\nreturn {assess:pcbPlacementAssess,snap:pcbSnapshot};")(eda,async()=>true,doc);
    const run=()=>assess(source(),[move],[snap("component",component(a))]);
    const move={id:"A",at:at(15,15),rotation:0,placement_limits:{fixed_components:[{id:"F",at:at(60,60),layer:1,rotation:0}],
        forbidden_rects:[rect(20,20,25,25)]}};
    const host=new (Object.getPrototypeOf(async()=>{}).constructor)("req","uuid","eda",[js("pcb_guard"),logic,js("pcb_arrange")].join("\n"));
    const initial=await host({input:{pcb_id:"b",...base,fixed_ids:["F"],component_ids:["A"],layout:{kind:"align",axis:"x",coordinate_mil:15}}},"p",eda);
    assert.equal(initial.state,"candidate");assert.equal(initial.moves[0].to.at.x,15);assert.equal(initial.fixed[0].id,"F");
    let [r]=await run();
    assert.equal(r.blocks_preview,false);assert.equal(r.fixed_components.result,"fixed_poses_agree");
    assert.equal(r.forbidden_rects.result,"outside_all");
    f.s.at=at(61,60);
    [r]=await run();
    assert.equal(r.blocks_preview,true);assert.equal(r.fixed_components.matched,0);
    move.at=at(19,19);
    [r]=await run();
    assert.equal(r.forbidden_rects.result,"violated");assert.equal(r.forbidden_rects.intersections,1);
});
