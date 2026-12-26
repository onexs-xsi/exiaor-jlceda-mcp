const check=await inspect();
if(check.issue) return check;
const {list,active,source,guard}=check;
return {list,tab:active.tabId,source,guard};
