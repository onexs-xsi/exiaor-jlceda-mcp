// Inspect only the in-memory native package. No extraction, link traversal or
// worksheet evaluation. Require the ordinary OOXML workbook and sheet layout.
async function inspectBomWorkbook(bytes) {
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const u16=i=>view.getUint16(i,true),u32=i=>view.getUint32(i,true);
    const table=Uint32Array.from({length:256},(_,i)=>{
        for(let j=0;j<8;j++) i=(i>>>1)^((i&1)?0xedb88320:0);
        return i;
    });
    const crc=data=>{
        let c=0xffffffff;
        for(const b of data) c=(c>>>8)^table[(c^b)&255];
        return (~c)>>>0;
    };
    const inflate=async(input,length)=>{
        const reader=new Blob([input]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
        const out=new Uint8Array(length);
        let at=0;
        while(true){
            const {done,value}=await reader.read();
            if(done) break;
            if(at+value.length>length){await reader.cancel();return null;}
            out.set(value,at);
            at+=value.length;
        }
        return at===length?out:null;
    };
    const decoder=new TextDecoder("utf-8",{fatal:true});
    if(bytes.length<22 || u32(0)!==0x04034b50) return null;
    let end=bytes.length-22;
    const min=Math.max(0,end-65535);
    while(end>=min && (u32(end)!==0x06054b50 || end+22+u16(end+20)!==bytes.length)) end--;
    if(end<min || u32(end+4)!==0) return null;
    const count=u16(end+10),directory=u32(end+16);
    if(!count || count>512 || count!==u16(end+8) || directory+u32(end+12)!==end) return null;
    const entries=[],names=new Set();
    let at=directory,total=0;
    for(let index=0;index<count;index++){
        if(u32(at)!==0x02014b50 || u16(at+34)!==0) return null;
        const flags=u16(at+8),method=u16(at+10),sum=u32(at+16),packed=u32(at+20),size=u32(at+24);
        const local=u32(at+42),length=u16(at+28);
        if(flags&~0x080e || ![0,8].includes(method) || !length || length>1024 ||
            (method===0 && packed!==size) || size>32*1024*1024 || (total+=size)>96*1024*1024) return null;
        const name=decoder.decode(bytes.subarray(at+46,at+46+length));
        if(!name || names.has(name) || /[\\:\x00-\x1f]|^\/|(?:^|\/)\.{1,2}(?:\/|$)/.test(name) ||
            /(?:^|\/)vbaProject\.bin$/i.test(name)) return null;
        names.add(name);
        if(u32(local)!==0x04034b50 || u16(local+6)!==flags || u16(local+8)!==method ||
            u16(local+26)!==length || !bytes.subarray(at+46,at+46+length).every((b,i)=>b===bytes[local+30+i]))
            return null;
        const start=local+30+length+u16(local+28);
        let finish=start+packed;
        if(finish>directory) return null;
        const descriptor=flags&8 ? finish+(u32(finish)===0x08074b50?4:0) : local+14;
        if(u32(descriptor)!==sum || u32(descriptor+4)!==packed || u32(descriptor+8)!==size) return null;
        if(flags&8) finish=descriptor+12;
        if(finish>directory) return null;
        entries.push({local,start,finish,name,method,packed,size,sum});
        at+=46+length+u16(at+30)+u16(at+32);
    }
    entries.sort((a,b)=>a.local-b.local);
    if(at!==end || entries.some((e,i)=>e.local!==(i?entries[i-1].finish:0)) ||
        entries[entries.length-1].finish!==directory) return null;
    const core=new Map([
        ["[Content_Types].xml","Types"],["_rels/.rels","Relationships"],
        ["xl/workbook.xml","workbook"],["xl/_rels/workbook.xml.rels","Relationships"]
    ]);
    const parts=new Map(),sheets=new Set();
    for(const e of entries){
        const input=bytes.subarray(e.start,e.start+e.packed);
        const raw=e.method===0?input:await inflate(input,e.size);
        if(!raw || crc(raw)!==e.sum) return null;
        const sheet=/^xl\/worksheets\/sheet[0-9]+\.xml$/.test(e.name);
        const tag=sheet?"worksheet":core.get(e.name);
        if(!tag) continue;
        const xml=decoder.decode(raw).replace(/<!--[\s\S]*?-->/g,"").trim()
            .replace(/^<\?xml\s[^>]*\?>\s*/,"");
        if(/<!DOCTYPE|<!ENTITY/i.test(xml) ||
            !new RegExp("^<(?:\\w+:)?"+tag+"(?:\\s|>)").test(xml) ||
            !new RegExp("</(?:\\w+:)?"+tag+"\\s*>$").test(xml)) return null;
        if(sheet){
            if(!/<(?:\w+:)?sheetData(?:\s|\/?>)/.test(xml)) return null;
            sheets.add(e.name);
        }else parts.set(e.name,xml);
    }
    if(parts.size!==core.size || !sheets.size ||
        !parts.get("[Content_Types].xml").includes("spreadsheetml.sheet.main+xml") ||
        !/\sTarget=["']\/?xl\/workbook\.xml["']/.test(parts.get("_rels/.rels"))) return null;
    const links=new Map();
    for(const [tag] of parts.get("xl/_rels/workbook.xml.rels").matchAll(/<(?:\w+:)?Relationship\s[^<>]*>/g)){
        const id=/\sId=["']([^"']+)["']/.exec(tag)?.[1];
        const path=/\sTarget=["']([^"']+)["']/.exec(tag)?.[1];
        if(!id || !path || links.has(id)) return null;
        if(/\/worksheet["']/.test(tag)) links.set(id,path.startsWith("/")?path.slice(1):"xl/"+path);
    }
    const worksheets=sheets.size;
    for(const [tag] of parts.get("xl/workbook.xml").matchAll(/<(?:\w+:)?sheet\s[^<>]*>/g)){
        const id=/\s\w+:id=["']([^"']+)["']/.exec(tag)?.[1];
        if(!id || !sheets.delete(links.get(id))) return null;
        links.delete(id);
    }
    if(sheets.size || links.size) return null;
    return {kind:"xlsx",zip_entries:count,worksheets,uncompressed_bytes:total,crc32:crc(bytes),
        member_checksums_verified:true,workbook_sheet_links_checked:true};
}
