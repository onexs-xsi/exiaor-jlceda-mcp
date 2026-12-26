// The server compares the full canonical SHA-256 before dispatch. Recheck
// changes during the handoff here using UTF-16 block checksums (not authorization).
const guardSource = (source, documentId=page.uuid, documentType="SCH_PAGE") => {
    const line = source.indexOf("\n");
    const top = source.slice(0,line).trimEnd().slice(0,-1);
    const split = top.indexOf("||");
    const meta = JSON.parse(top.slice(0,split));
    const head = JSON.parse(top.slice(split+2));
    if (line < 0 || meta.type !== "DOCHEAD" || head.uuid !== documentId || head.docType !== documentType)
        throw Error("Document identity changed");
    for(const name of ["client","updateTime","version"]) delete head[name];
    const body = source.slice(line+1);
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
