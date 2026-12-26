// Only report page and PCB tabs whose identity follows from this project's
// document inventory or the native active document. A title is never an ID.
const desk = eda.dmt_EditorControl;
const currentDocument = () => eda.dmt_SelectControl.getCurrentDocumentInfo();
const nonblank = v => typeof v === "string" && v.trim().length > 0;
const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const sameProject = async () => {
    const p=await eda.dmt_Project.getCurrentProjectInfo();
    return p?.uuid === uuid && p.friendlyName === friendlyName;
};
const currentKey = d => d?.tabId!=null || d?.uuid!=null ? [d.documentType,d.parentProjectUuid,d.uuid,d.tabId] : null;
// Verify the active document last. A project query can yield control to
// the UI and the active tab can change while that request is pending.
const sameActive = async d => {
    const expected=currentKey(d);
    return await sameProject() && equal(expected,currentKey(await currentDocument()));
};
const validActive = d => d?.parentProjectUuid === uuid && nonblank(d.uuid) && nonblank(d.tabId)
    && (d.documentType === 1 || d.documentType === 3);
