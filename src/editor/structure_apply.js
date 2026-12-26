const rejected={state:"rejected"};
const expired=()=>Date.now()>=q.expires*1000;
if(version!==q.version || expired() ||
    !["add_board","add_schematic","add_pcb","rename_board","rename_schematic","rename_pcb"].includes(q.kind))
    return rejected;
const check=await inspect().catch(()=>({issue:"structure_changed"}));
if(check.issue || check.active.tabId!==q.tab || check.guard!==q.guard ||
    !equal(check.list,q.list)) return rejected;
const before=new Map(check.list.map(row=>[row[1],row]));
let created=null;
const uncertain=()=>created ? {state:"partial",id:created} : {state:"unknown"};

// A board returns its initial name, other creates return a document UUID.
// Before any second mutation require that the only additions form one new
// unit. Never attach a new child to an existing board, or adopt a peer.
const creation=(list,token)=>{
    const added=list.filter(row=>!before.has(row[1]));
    if(!equal(list.filter(row=>before.has(row[1])),check.list) ||
        added.some(row=>row[4])) return null;
    const children=type=>added.filter(row=>row[0]===type);
    const b=children("board"), s=children("schematic"), p=children("pcb");
    if(b.length>1 || s.length>1 || p.length>1 ||
        children("page").some(row=>row[3]!==s[0]?.[1])) return null;
    const target=children(kind)[0];
    if(!target || token!==(kind==="board"?target[2]:target[1])) return null;
    if(kind==="board" && (!s.length || !p.length)) return null;
    if(!b.length && s.length+p.length!==1 ||
        [...s,...p].some(row=>row[3]!== (b[0]?.[1]??null))) return null;
    return target;
};
const matchesFocus=(active,list)=>{
    if(!validActive(active)) return false;
    if(equal(currentKey(active),currentKey(check.active))) return true;
    return adding && active.tabId!==q.tab && !before.has(active.uuid) &&
        byId(list,active.uuid)?.[0]===(active.documentType===1?"page":"pcb");
};
// Native tree refresh is asynchronous. Repeat only observations, never an
// edit. A second inventory must confirm the same IDs, parents and names.
const observe=async match=>{
    if(!await sameProject() || !await ready()) return null;
    for(const delay of [0,80,180,350,700]){
        if(delay) await new Promise(resolve=>setTimeout(resolve,delay));
        if(!await sameProject()) return null;
        const list=await inventory();
        const target=list && match(list);
        if(!target || conflict(list,target[1]) || unsafeReuse(list,target)) continue;
        const active={...await currentDocument()};
        if(!matchesFocus(active,list) || !await sameActive(active)) return null;
        if(!equal(list,await inventory()) || !await sameActive(active)) continue;
        return {list,target,active};
    }
    return null;
};
try {
    let {list,active}=check;
    let target=byId(list,q.target_id);
    if(adding){
        if(!await sameActive(active) || expired()) return rejected;
        const token=kind==="board"?await boards.createBoard():
            kind==="pcb"?await pcbs.createPcb():await schemes.createSchematic();
        if(!usable(token) || kind!=="board" && before.has(token)) return uncertain();
        if(kind!=="board") created=token;
        const found=await observe(rows=>creation(rows,token));
        if(!found) return uncertain();
        ({target,active,list}=found);
        created=target[1];
        if(target[2]!==q.name){
            // Check the new tab (possibly an empty new page), or recheck the
            // original anchor. Never switch tabs to complete the second step.
            const source=await eda.sys_FileManager.getDocumentSource();
            const type=active.documentType===1?"SCH_PAGE":"PCB", fresh=active.uuid!==q.document_id;
            const guard=guardSource(source,active.uuid,type,fresh);
            if(!fresh && guard!==q.guard || !equal(list,await inventory()) || !await sameActive(active) ||
                guardSource(await eda.sys_FileManager.getDocumentSource(),active.uuid,type,fresh)!==guard)
                return uncertain();
        }
    }
    const id=target[1];
    if(target[2]!==q.name){
        if(!await sameActive(active) || expired()) return adding?uncertain():rejected;
        const ok=kind==="board"?await boards.modifyBoardName(target[2],q.name):
            kind==="pcb"?await pcbs.modifyPcbName(id,q.name):await schemes.modifySchematicName(id,q.name);
        if(ok!==true) return uncertain();
    }
    const expected=list.map(row=>row===target?[kind,id,q.name,row[3],false]:row);
    const final=await observe(rows=>equal(rows,expected) && byId(rows,id));
    if(!final) return uncertain();
    return {state:"verified",verified:true,id,list:final.list,
        active_id:final.active.uuid,tab:final.active.tabId};
} catch {
    return uncertain();
}
