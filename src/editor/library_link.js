// Reuse only two explicitly selected, existing definitions. All service calls
// use the project worker. Metadata owner IDs never become API selectors.
const created={symbol_id:q.symbol_id,footprint_id:q.footprint_id};
const linkReady=async()=>await anchored(q.tab,q.guard) && Date.now()<q.expires*1000;
const linkMatches=(a,b)=>!a.issue && a.inventory_sha256===b.inventory_sha256 && a.assets_sha256===b.assets_sha256;
const previewLink=async()=>{
    try{
        if(!await inProject() || !projectTeam || typeof api.device?.create!=="function" ||
            typeof api.device?.get!=="function")return {issue:"library_unavailable"};
        const active=await currentDocument();
        if(!validActive(active) || active.documentType!==1 || active.uuid!==q.page_id)return {issue:"library_anchor"};
        q.tab=active.tabId;
        const source=await eda.sys_FileManager.getDocumentSource();
        const guard=guardSource(source,q.page_id,"SCH_PAGE");
        const first=await observeLink();
        if(first.issue)return first;
        if(!linkMatches(await observeLink(),first))return {issue:"link_changed"};
        if(!await anchored(q.tab,guard))return {issue:"library_anchor"};
        return {library_id:library,symbol_id:q.symbol_id,footprint_id:q.footprint_id,
            tab:q.tab,source,guard,inventory_sha256:first.inventory_sha256,
            assets_sha256:first.assets_sha256,mapping:first.mapping};
    }catch{return {issue:"library_anchor"};}
};
