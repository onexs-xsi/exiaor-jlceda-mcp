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
        const text=decoder.decode(raw).trim();
        if(!sheet){parts.set(e.name,text);continue;}
        const xml=text.replace(/<!--[\s\S]*?-->/g,"").trim().replace(/^<\?xml\s[^>]*\?>\s*/,"");
        if(/<!DOCTYPE|<!ENTITY/i.test(xml) ||
            !/^<(?:\w+:)?worksheet(?:\s|>)/.test(xml) || !/<\/(?:\w+:)?worksheet\s*>$/.test(xml) ||
            !/<(?:\w+:)?sheetData(?:\s|\/?>)/.test(xml))return null;
        sheets.add(e.name);
    }
    const worksheets=sheets.size;
    if(parts.size!==core.size || !worksheets || !workbookLinksMatch(parts,sheets))return null;
    return {kind:"xlsx",zip_entries:count,worksheets,uncompressed_bytes:total,crc32:crc(bytes),
        member_checksums_verified:true,workbook_sheet_links_checked:true};
}

// Walk only the four package control documents. Quoted attribute contents,
// CDATA and processing instructions never contribute relationship declarations.
function workbookElements(xml,root,rootUris,visit){
    const name=/[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?/y;
    const attr=/\s+([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
    const end=/\s*(\/?)>/y,stack=[];
    const xmlUri="http://www.w3.org/XML/1998/namespace";
    const initialNamespaces=Object.assign(Object.create(null),{xml:xmlUri});
    let at=0,rootSeen=false;
    while(at<xml.length){
        const start=xml.indexOf("<",at);
        if(!stack.length && xml.slice(at,start<0?xml.length:start).trim())return false;
        if(start<0)break;
        if(xml.startsWith("<!--",start)){
            const finish=xml.indexOf("--",start+4);
            if(finish<0 || xml[finish+2]!==">")return false;
            at=finish+3;continue;
        }
        if(xml.startsWith("<![CDATA[",start) || xml.startsWith("<?",start)){
            const cdata=xml.startsWith("<!",start);
            if(cdata && !stack.length)return false;
            const token=cdata?"]]>":"?>", finish=xml.indexOf(token,start+(cdata?9:2));
            if(finish<0)return false;
            at=finish+token.length;continue;
        }
        const closing=xml[start+1]==="/";
        name.lastIndex=start+(closing?2:1);
        const tag=name.exec(xml)?.[0];
        if(!tag)return false;
        at=name.lastIndex;
        if(closing){
            end.lastIndex=at;
            const finish=end.exec(xml);
            if(!finish || finish[1] || stack.pop()?.tag!==tag)return false;
            at=end.lastIndex;continue;
        }
        const ns=Object.create(stack.at(-1)?.ns??initialNamespaces),attrs=new Map();
        for(;;){
            attr.lastIndex=at;
            const pair=attr.exec(xml);
            if(!pair)break;
            const [,key,dq,sq]=pair,value=dq??sq;
            if(attrs.has(key) || attrs.size>=256 || key==="xmlns:xmlns" ||
                key==="xmlns:xml" && value!==xmlUri)return false;
            attrs.set(key,value);
            if(key==="xmlns")ns[""]=value;
            else if(key.startsWith("xmlns:"))ns[key.slice(6)]=value;
            at=attr.lastIndex;
        }
        end.lastIndex=at;
        const finish=end.exec(xml);
        if(!finish || stack.length>128)return false;
        at=end.lastIndex;
        const colon=tag.indexOf(":"),local=tag.slice(colon+1),uri=ns[colon<0?"":tag.slice(0,colon)];
        if(colon>=0 && !uri)return false;
        const expanded=new Set();
        for(const key of attrs.keys()){
            const i=key.indexOf(":");
            if(i<0 || key.startsWith("xmlns:"))continue;
            const binding=ns[key.slice(0,i)],identity=binding+"\0"+key.slice(i+1);
            if(!binding || expanded.has(identity))return false;
            expanded.add(identity);
        }
        if(!stack.length){
            if(rootSeen || local!==root || !rootUris.includes(uri))return false;
            rootSeen=true;
        }
        if(!visit(local,uri,attrs,ns,stack))return false;
        if(!finish[1])stack.push({tag,local,uri,ns});
    }
    return rootSeen && !stack.length;
}

function workbookLinksMatch(parts,sheets){
    const pkg="http://schemas.openxmlformats.org/package/2006";
    const office=["http://schemas.openxmlformats.org/officeDocument/2006/relationships",
        "http://purl.oclc.org/ooxml/officeDocument/relationships"];
    const main=["http://schemas.openxmlformats.org/spreadsheetml/2006/main","http://purl.oclc.org/ooxml/spreadsheetml/main"];
    const sheetType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml";
    let workbookType=null,defaultXml=null;
    if(!workbookElements(parts.get("[Content_Types].xml"),"Types",[pkg+"/content-types"],(tag,uri,a,_ns,parents)=>{
        if(parents.length!==1 || uri!==parents[0].uri)return true;
        const mime=a.get("ContentType");
        if(tag==="Override" && a.get("PartName")==="/xl/workbook.xml"){
            if(workbookType!==null || !mime)return false;
            workbookType=mime;
        }else if(tag==="Default" && a.get("Extension")?.toLowerCase()==="xml"){
            if(defaultXml!==null || !mime)return false;
            defaultXml=mime;
        }
        return true;
    }) || (workbookType??defaultXml)!==sheetType)return false;

    // Resolve a local ZIP member relative to the owning part, never to the
    // physical relationships file. No URL is opened or resolved externally.
    const localPath=(base,path)=>{
        if(!path || path.startsWith("//") || /[:\\?#%&\s]|(?:^|\/)\.{1,2}$/.test(path))return null;
        const rooted=path.startsWith("/"), segments=rooted?[]:base.slice();
        for(const item of (rooted?path.slice(1):path).split("/")){
            if(!item)return null;
            if(item===".")continue;
            if(item===".."){if(!segments.length)return null;segments.pop();}
            else segments.push(item);
        }
        return segments.join("/");
    };
    const relationships=(file,base,kind)=>{
        const links=new Map(),ids=new Set();
        const ok=workbookElements(parts.get(file),"Relationships",[pkg+"/relationships"],(tag,uri,a,_ns,parents)=>{
            if(parents.length!==1 || uri!==parents[0].uri || tag!=="Relationship")return true;
            const id=a.get("Id"),type=a.get("Type"),target=a.get("Target");
            if(!id || /[&\s]/.test(id) || ids.has(id) || !type || !target)return false;
            ids.add(id);
            if(office.some(ns=>type===ns+"/"+kind)){
                if((a.get("TargetMode")??"Internal")!=="Internal")return false;
                const path=localPath(base,target);
                if(!path)return false;
                links.set(id,path);
            }
            return true;
        });
        return ok?links:null;
    };
    const roots=relationships("_rels/.rels",[],"officeDocument");
    if(roots?.size!==1 || roots.values().next().value!=="xl/workbook.xml")return false;
    const links=relationships("xl/_rels/workbook.xml.rels",["xl"],"worksheet");
    if(!links || links.size!==sheets.size)return false;
    return workbookElements(parts.get("xl/workbook.xml"),"workbook",main,(tag,uri,a,ns,parents)=>{
        if(parents.length!==2 || parents[1].local!=="sheets" || parents[1].uri!==parents[0].uri ||
            tag!=="sheet" || uri!==parents[0].uri)return true;
        const refs=[...a].filter(([key])=>key.endsWith(":id") && office.includes(ns[key.slice(0,-3)]));
        if(refs.length!==1 || !sheets.delete(links.get(refs[0][1])))return false;
        links.delete(refs[0][1]);
        return true;
    }) && !links.size && !sheets.size;
}
