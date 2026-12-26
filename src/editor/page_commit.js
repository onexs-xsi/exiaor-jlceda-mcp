// Guard the interval between observing a change and requesting a page-wide
// save. The editor does not expose a compare-and-save transaction.
const finishPageChange=async({id,verify,matches,save,expected=null})=>{
    const uncertain=(phase,saved=false)=>({id,state:"unknown",verified:false,saved,phase});
    let phase="readback", saved=false;
    try{
        const observe=async()=>{
            if(!await matches(false))return null;
            const source=await eda.sys_FileManager.getDocumentSource();
            if(!source || !await matches(false))return null;
            return {source,header:guardSource(source),body:source.slice(source.indexOf("\n")+1)};
        };
        const first=await observe();
        if(!first)return uncertain(phase);
        if(expected!==null && first.header!==expected)
            return {state:"rejected",applied:false,saved:false,verified:false,phase:"before_save"};
        const unchanged=sample=>sample && sample.header===first.header && sample.body===first.body;
        if(!await verify(first.source))return uncertain(phase);
        phase=save?"before_save":"readback";
        let last=await observe();
        if(!unchanged(last))return uncertain(phase);
        if(save){
            if (typeof query!=="undefined" && query.save_binding!=null &&
                (!unchanged(await observe()) || !await confirmSaveBinding(query.save_binding))) return uncertain(phase);
            phase="save";
            const ack=await eda.sch_Document.save();
            if(typeof ack!=="boolean")return uncertain(phase,null);
            saved=ack;
            if(!saved)return {id,state:"save_failed",saved:false,verified:false,phase};
            phase="after_save";
            if(typeof query!=="undefined" && query.save_binding!=null && !await confirmSaveBinding(query.save_binding)) return uncertain(phase,true);
            if(!await verify(first.source))return uncertain(phase,true);
            last=await observe();
            if(!unchanged(last))return uncertain(phase,true);
        }
        return {id,state:"verified",applied:true,saved,verified:true,phase,source:last.source};
    }catch{
        // A failed observation cannot authorize a second edit or a second save.
        return uncertain(phase,phase==="save"?null:saved);
    }
};
