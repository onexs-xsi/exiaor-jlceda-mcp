const sheets = eda.dmt_Schematic;
// Native operations can resolve before the project tree catches up.
const sheetReady = async () => typeof eda.dmt_Project.waitForReady!=="function" ||
    await eda.dmt_Project.waitForReady(uuid,1500)===true;
const sheetKey = name => name.normalize("NFKC").trim().toUpperCase();
const inventory = async () => {
    const [parents,pages] = await Promise.all([
        sheets.getAllSchematicsInfo(),sheets.getAllSchematicPagesInfo()
    ]);
    if(!Array.isArray(parents) || !Array.isArray(pages) ||
        parents.some(p=>p.parentProjectUuid!==uuid)) return null;
    const seen = new Set();
    const rows = [];
    const append = (type,doc,parent)=>{
        if(typeof doc.uuid!=="string" || !doc.uuid.trim() || seen.has(doc.uuid) ||
            typeof doc.name!=="string" || !doc.name.trim()) return false;
        seen.add(doc.uuid);
        rows.push([type,doc.uuid,doc.name,parent]);
        return true;
    };
    for(const p of parents) if(!append("schematic",p,p.parentBoardName??null)) return null;
    const ids=new Set(seen);
    for(const p of pages){
        if(!ids.has(p.parentSchematicUuid) || !append("page",p,p.parentSchematicUuid)) return null;
    }
    return rows.sort((a,b)=>a[1]<b[1]?-1:a[1]>b[1]?1:0);
};
const sheetRow = (list,id) => list?.find(r=>r[0]==="page" && r[1]===id);
const nameTaken = (list,except) => list.some(([kind,id,name,parent])=>
    kind==="page" && parent===query.schematic_id && id!==except &&
    sheetKey(name)===sheetKey(query.name));
const sheetIdentity = async (id,tab,name) => {
    const who=await eda.dmt_Project.getCurrentProjectInfo();
    const selected=await sheets.getCurrentSchematicPageInfo();
    const doc=await active();
    return who?.uuid===uuid && who.friendlyName===friendlyName &&
        selected?.uuid===id && selected.name===name && selected.parentSchematicUuid===query.schematic_id &&
        doc?.parentProjectUuid===uuid && doc.documentType===1 && doc.uuid===id &&
        !!doc.tabId && doc.tabId===tab;
};
