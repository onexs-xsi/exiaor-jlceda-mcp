const [left,right]=await Promise.all([read(q.left),read(q.right)]);
if(left.issue) return left;
if(right.issue) return right;
if(await system()!==library) return {issue:"system_library_unavailable"};
return {library_id:library,left,right,observed_at:new Date().toISOString()};
