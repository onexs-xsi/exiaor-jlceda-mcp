const scene=await tabInventory();
if (!scene) return {issue:"tabs_changed"};
const q=req.input;
const doc=q.document_id?scene.docs.get(q.document_id):null;
if (q.document_id && !doc) return {issue:"document_missing"};
return {...tabSummary(scene),requested:doc??null,binding:tabKey(scene)};
