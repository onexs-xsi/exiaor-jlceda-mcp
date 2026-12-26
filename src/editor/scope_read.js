const scene=await saveScene(req.input.document_id);
if (!scene || !await confirmSaveBinding(scene.binding,true)) return {issue:"save_scope_changed"};
return scene;
