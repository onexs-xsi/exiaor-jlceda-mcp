// A metadata string may contain the record separator. Only an unquoted
// double pipe separates the two JSON values.
const sourceFields = line => {
    let quoted=false;
    for(let i=0;i<line.length-1;i++){
        if(quoted && line[i]==="\\") i++;
        else if(line[i]==='"') quoted=!quoted;
        else if(!quoted && line.startsWith("||",i)) return [line.slice(0,i),line.slice(i+2)];
    }
    throw Error("Missing record separator");
};

const sourceHeaderObject = raw => {
    const value=JSON.parse(raw,(_,v)=>{
        if(typeof v==="number" && !Number.isFinite(v) || typeof v==="string" && /[\ud800-\udfff]/u.test(v))
            throw Error("Invalid document header value");
        return v;
    });
    if(!value || typeof value!=="object" || Array.isArray(value)) throw Error("Invalid document header");
    // JSON.parse keeps only the last repeated key. Check the original keys,
    // including escaped spellings, before trusting an ID or ignoring metadata.
    const stack=[];
    for(const [token] of raw.matchAll(/"(?:\\.|[^"\\])*"[ \t\r]*:?|[{}]/g)){
        if(token==="{") stack.push(new Set());
        else if(token==="}") stack.pop();
        else if(token.endsWith(":")){
            const key=JSON.parse(token.slice(0,-1)), names=stack[stack.length-1];
            if(names.has(key)) throw Error("Duplicate document header field");
            names.add(key);
        }
    }
    return value;
};

const sourceDocument = (source, documentId, documentType, allowEmpty=false) => {
    if(typeof source!=="string" || typeof documentId!=="string" || !documentId.trim())
        throw Error("Document identity unavailable");
    const line=source.indexOf("\n");
    let end=line;
    while(end>0 && " \t\r".includes(source[end-1])) end--;
    if(end<1 || source[end-1]!=="|") throw Error("Missing document header terminator");
    const [outer,inner]=sourceFields(source.slice(0,end-1));
    const meta=sourceHeaderObject(outer), head=sourceHeaderObject(inner);
    if(meta.type!=="DOCHEAD" || head.uuid!==documentId || head.docType!==documentType)
        throw Error("Document identity changed");
    const body=source.slice(line+1);
    if(!allowEmpty && !body.trim()) throw Error("Document body unavailable");
    return {meta,head,body};
};

// A fresh native serialization can update the client stamp, timestamp and
// version even when the page has not been edited. Match the exact body and
// every remaining header field, including identifiers and unknown fields.
const sameNativeSource=(a,b,id,type)=>{
    if(!a || !b) return false;
    const read=s=>{
        const {meta,head,body}=sourceDocument(s,id,type);
        for(const k of ["client","updateTime","version"]) delete head[k];
        return {header:JSON.stringify([meta,head]),body};
    };
    try{
        const left=read(a),right=read(b);
        return left.header===right.header && left.body===right.body;
    }catch{return false;}
};

const samePageSource=(a,b)=>sameNativeSource(a,b,page.uuid,"SCH_PAGE");

// Revision-bearing reads sample on both sides of the getter. The server
// consumes the source locally and returns only its document revision.
const readWithRevision=async(read,id,type)=>{
    const fetch=async()=>{
        try{return await eda.sys_FileManager.getDocumentSource();}
        catch{return null;}
    };
    const before=await fetch();
    if(!before) return {issue:"revision_unavailable"};
    const value=await read();
    if(value.issue) return value;
    const after=await fetch();
    if(!after) return {issue:"revision_unavailable"};
    if(!sameNativeSource(before,after,id,type)) return {issue:"revision_changed"};
    return {...value,revision_source:after};
};

// The server compares the full canonical SHA-256 before dispatch. Recheck
// changes during the handoff here using UTF-16 block checksums (not authorization).
const guardSource = (source, documentId=page.uuid, documentType="SCH_PAGE", allowEmpty=false) => {
    const {meta,head,body}=sourceDocument(source,documentId,documentType,allowEmpty);
    for(const name of ["client","updateTime","version"]) delete head[name];
    const table = new Uint32Array(256);
    for (let i=0; i<256; i++){
        let r=i;
        for (let j=0;j<8;j++) r=(r>>>1)^((r&1)?0xedb88320:0);
        table[i]=r;
    }
    const blocks=[];
    for(let start=0;start<body.length;start+=16384){
        let crc=-1;
        const end=Math.min(start+16384,body.length);
        for(let i=start;i<end;i++){
            const c=body.charCodeAt(i);
            crc=(crc>>>8)^table[(crc^c)&255];
            crc=(crc>>>8)^table[(crc^(c>>>8))&255];
        }
        blocks.push((~crc)>>>0);
    }
    return JSON.stringify([meta,head,body.length,blocks]);
};
