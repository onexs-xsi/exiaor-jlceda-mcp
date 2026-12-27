const items=[];
for(const candidate of q.candidates) items.push(await read(candidate));
if(await system()!==library) return {issue:"system_library_unavailable"};
return {library_id:library,items,observed_at:new Date().toISOString()};
