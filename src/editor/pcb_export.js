return readPcb(async () => {
    const observeOrigin=["pick_place_csv","pick_place_xlsx","gerber_zip"].includes(q.format);
    const snapshot=async(readOrigin=observeOrigin)=>{
        if (!(await sameTab())) return {issue:"pcb_changed"};
        const raw=await eda.sys_FileManager.getDocumentSource();
        if (typeof raw!=="string" || !raw) return null;
        try{
            const guard=guardSource(raw,pcb.uuid,"PCB");
            let origin=null;
            if(readOrigin){
                if(!await sameTab())return {issue:"pcb_changed"};
                try{
                    const value=await eda.pcb_Document?.getCanvasOrigin?.();
                    if(Number.isFinite(value?.offsetX) && Number.isFinite(value.offsetY))
                        origin={offset_x_mil:value.offsetX,offset_y_mil:value.offsetY,manufacturing_origin_verified:false};
                }catch{/* The desktop can omit canvas-origin evidence. */}
                if(!await sameTab())return {issue:"pcb_changed"};
            }
            return {guard,body:raw.slice(raw.indexOf("\n")+1),origin};
        }catch{return null;}
    };
    const before=await snapshot();
    if (!before || before.issue || !(await sameTab())) return {issue:"pcb_changed"};
    const started=new Date().toISOString();
    let blob,bytes,size,content=null;
    switch (q.format) {
    case "viewport_png":
        blob = await eda.dmt_EditorControl.getCurrentRenderedAreaImage(first.tabId);
        break;
    case "bom_csv":
        blob = await eda.pcb_ManufactureData.getBomFile("materials", "csv");
        break;
    case "assembly_step":
        blob = await eda.pcb_ManufactureData.get3DFile("assembly", "step", ["Component Model"], "Outfit", false);
        break;
    case "pick_place_csv":
    case "pick_place_xlsx":
        blob = await eda.pcb_ManufactureData.getPickAndPlaceFile("placement", q.format==="pick_place_xlsx"?"xlsx":"csv", "mm");
        break;
    case "gerber_zip":
        blob = await eda.pcb_ManufactureData.getGerberFile("fabrication", false, "mm", {integerNumber:4, decimalNumber:5},
            {metallicDrillingInformation:true, nonMetallicDrillingInformation:true,
                drillTable:false, flyingProbeTestingFile:false});
        break;
    case "pads_netlist_asc": {
        const capture=await capturePadsExport(q.max_bytes,sameTab);
        if(capture.issue)return capture;
        ({bytes,content}=capture);
        break;
    }
    default:
        return {issue:"unknown_format"};
    }
    if(!bytes){
        if (!blob || !Number.isSafeInteger(blob.size) || blob.size < 1) return {issue:"no_file"};
        if (blob.size > q.max_bytes) return {issue:"too_large"};
        size=blob.size;
        if(size<=5*1024*1024 || ["viewport_png","pick_place_xlsx","gerber_zip"].includes(q.format)){
            bytes=new Uint8Array(await blob.arrayBuffer());
            if(size!==bytes.length)return {issue:"invalid_file"};
        }
    }
    size??=bytes.length;
    if(q.format==="gerber_zip" || q.format==="viewport_png" || q.format==="pick_place_xlsx"){
        try {
            content=q.format==="pick_place_xlsx"?await inspectBomWorkbook(bytes):await inspectExportBytes(bytes,q.format);
        }catch{return {issue:"invalid_file"};}
        if(!content)return {issue:"invalid_file"};
        if(content.issue)return {issue:content.issue};
    }
    let packed=null;
    if(size>5*1024*1024){
        const ready=await snapshot(false);
        if(!ready || ready.issue || !await sameTab())return {issue:"pcb_changed"};
        if(ready.guard!==before.guard || ready.body!==before.body)return {issue:"export_revision_changed"};
        packed=await compressExport(blob,bytes,size);
        if(packed.issue)return packed;
        bytes=null;
    }
    blob=null;
    const after=await snapshot();
    if(after?.issue)return {issue:after.issue};
    if(after && observeOrigin && (before.origin?.offset_x_mil!==after.origin?.offset_x_mil ||
        before.origin?.offset_y_mil!==after.origin?.offset_y_mil))return {issue:"pcb_origin_changed"};
    if (!after || after.guard!==before.guard || after.body!==before.body)return {issue:"export_revision_changed"};
    const stability={body_equal:true,canonical_header_equal:true,body_utf16_units:before.body.length,
        started_at:started,finished_at:new Date().toISOString(),scope:"active PCB document; excludes volatile client, version and updateTime header fields"};
    if(q.format==="pads_netlist_asc")stability.active_tab_id=first.tabId;
    if(observeOrigin)stability.canvas_origin=after.origin;
    if(packed)return {size,encoded:packed.encoded,transfer:packed.transfer,source_stability:stability,content};
    let binary="";
    for(let i=0;i<bytes.length;i+=8192) binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
    return {size,source_stability:stability,content,encoded:btoa(binary)};
});

// Write the first returned string verbatim. Only the second comparison uses
// the shared decoder's normalized representation, which omits the export clock.
async function capturePadsExport(maxBytes,sameTab){
    const stop=issue=>{throw Object.assign(new Error(),{padsIssue:issue});};
    const read=async()=>{
        if(!await sameTab())stop("pcb_changed");
        const raw=await eda.pcb_Net.getNetlist("PADS"),capturedAt=Date.now();
        if(!await sameTab())stop("pcb_changed");
        if(typeof raw!=="string"||!raw.length)stop("no_file");
        if(raw.length>maxBytes||raw.length>8*1024*1024)stop("pads_export_size");
        // TextEncoder replaces an unpaired surrogate. Reject such input so the
        // published UTF-8 preserves the native text, including any leading BOM.
        if(/[\uD800-\uDFFF\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(raw))stop("pcb_netlist_format");
        const p=parseBoardPads(raw,stop);
        return {raw,capturedAt,identity:p.revision_input,counts:{signals:p.signals,
            declared_terminals:p.terminals,opaque_terminals:p.opaque,empty_signals:p.empty,
            part_section_present:p.partTable,recognized_part_rows:p.partRefs.length,opaque_part_rows:p.opaqueParts}};
    };
    try{
        const first=await read();
        const bytes=new TextEncoder().encode(first.raw);
        if(bytes.length>maxBytes)stop("pads_export_size");
        const repeated=await read();
        if(first.identity!==repeated.identity)stop("pads_export_changed");
        const digest=await globalThis.crypto.subtle.digest("SHA-256",bytes);
        const sha256=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
        return {bytes,content:{kind:"native_pads_string",encoding:"UTF-8",captured_at_unix_ms:first.capturedAt,
            utf8_sha256:sha256,declarations_repeat_equal:true,embedded_pcb_id:null,...first.counts}};
    }catch(error){
        const issue=error?.padsIssue;
        if(issue==="pcb_observation_size")return {issue:"pads_export_size"};
        return {issue:issue??"pads_export_unavailable"};
    }
}

// Bounded, read-only platform decoders. No extraction to disk.
async function compressExport(blob,bytes,size){
    const maxPacked=6*1024*1024-65536,block=256*1024,tooLarge=new Error();
    let reader,writer,feeding,draining;
    try{
        const stream=new CompressionStream("deflate");
        reader=stream.readable.getReader();
        writer=stream.writable.getWriter();
        const packed=new Uint8Array(maxPacked),table=exportCrcTable();
        let length=0,crc=0xffffffff;
        // Drain concurrently: write() and close() may wait for readable-side capacity.
        draining=(async()=>{
            for(;;){
                const {value,done}=await reader.read();
                if(done)return;
                if(!ArrayBuffer.isView(value) || value.BYTES_PER_ELEMENT!==1)throw new Error();
                if(value.byteLength>maxPacked-length)throw tooLarge;
                packed.set(value,length);
                length+=value.byteLength;
            }
        })();
        feeding=(async()=>{
            for(let i=0;i<size;i+=block){
                const end=Math.min(size,i+block);
                const part=bytes?bytes.subarray(i,end):new Uint8Array(await blob.slice(i,end).arrayBuffer());
                if(part.length!==end-i)throw new Error();
                crc=exportCrcUpdate(crc,part,table);
                await writer.write(part);
            }
            await writer.close();
        })();
        await Promise.all([feeding,draining]);
        if(!length)throw new Error();
        // Intermediate base64 segments end on complete three-byte groups.
        let encoded="";
        for(let i=0;i<length;i+=6144)
            encoded+=btoa(String.fromCharCode(...packed.subarray(i,Math.min(i+6144,length))));
        return {encoded,transfer:{method:"zlib_base64",crc32:(~crc)>>>0}};
    }catch(error){
        await Promise.allSettled([reader?.cancel(),writer?.abort(),feeding,draining]);
        return {issue:error===tooLarge?"transfer_too_large":"transfer_unavailable"};
    }finally{
        reader?.releaseLock();
        writer?.releaseLock();
    }
}

function exportCrcTable(){
    return Uint32Array.from({length:256},(_,i)=>{
        let p=i;
        for(let bit=0;bit<8;bit++)p=(p>>>1)^((p&1)?0xedb88320:0);
        return p;
    });
}
function exportCrcUpdate(crc,bytes,table){
    for(const b of bytes)crc=(crc>>>8)^table[(crc^b)&255];
    return crc;
}

async function inspectExportBytes(bytes,format) {
    const maxEntry=32*1024*1024,maxDecoded=128*1024*1024;
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const u16=i=>view.getUint16(i,true),u32=i=>view.getUint32(i,true),be=i=>view.getUint32(i);
    const decode=async(parts,mode,size,max)=>{
        if (!Number.isSafeInteger(size) || size<0 || size>max) return null;
        const stream=new Blob(parts).stream().pipeThrough(new DecompressionStream(mode));
        const reader=stream.getReader(),out=new Uint8Array(size);let offset=0;
        while (true) {
            const {done,value}=await reader.read();
            if (done) break;
            if (!value || offset+value.length>size){await reader.cancel();return null;}
            out.set(value,offset);offset+=value.length;
        }
        return offset===size?out:null;
    };
    if (format==="viewport_png") {
        if (bytes.length<45 || be(0)!==0x89504e47 || be(4)!==0x0d0a1a0a || be(8)!==13 || be(12)!==0x49484452) return null;
        const width=be(16),height=be(20),depth=bytes[24],color=bytes[25],interlace=bytes[28];
        const channels=({0:1,2:3,3:1,4:2,6:4})[color];
        if (!width||!height||!channels||![0,1].includes(interlace)) return null;
        const passes=interlace===0?[[0,0,1,1]]:[[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]];
        const spans=[];
        let size=0;
        for (const [sx,sy,dx,dy] of passes) {
            if (sx>=width||sy>=height) continue;
            const pitch=1+Math.ceil(Math.ceil((width-sx)/dx)*depth*channels/8),rows=Math.ceil((height-sy)/dy);
            size+=pitch*rows;spans.push([pitch,rows]);
        }
        if (!Number.isSafeInteger(size)||size>maxDecoded) return null;
        const parts=[];
        for (let start=8;start<bytes.length;) {
            const n=be(start),kind=be(start+4);
            if (start+12+n>bytes.length) return null;
            if (kind===0x49444154) parts.push(bytes.subarray(start+8,start+8+n));
            start+=n+12;
        }
        const raw=await decode(parts,"deflate",size,maxDecoded);
        if (!raw) return null;
        let pos=0;
        for (const [pitch,rows] of spans) {
            for (let y=0;y<rows;y++,pos+=pitch) if (raw[pos]>4) return null;
        }
        return {kind:"png_scanlines",inflated_bytes:size,filter_codes_verified:true};
    }
    // ZIP record relationships are independently validated before publication.
    // Every member must pass CRC, including unrelated auxiliary files.
    let end=bytes.length-22;
    while (end>=Math.max(0,bytes.length-65557) && (u32(end)!==0x06054b50 || end+22+u16(end+20)!==bytes.length)) end--;
    if (end<Math.max(0,bytes.length-65557)) return null;
    const count=u16(end+10);let cursor=u32(end+16),expanded=0;
    if (!count||count>4096) return null;
    const decoder=new TextDecoder("utf-8"),entries=[];
    const table=exportCrcTable();
    for (let index=0;index<count;index++) {
        if (u32(cursor)!==0x02014b50) return null;
        const method=u16(cursor+10),checksum=u32(cursor+16),packed=u32(cursor+20),size=u32(cursor+24);
        const names=u16(cursor+28),extra=u16(cursor+30),comments=u16(cursor+32),local=u32(cursor+42);
        const name=decoder.decode(bytes.subarray(cursor+46,cursor+46+names));
        cursor+=46+names+extra+comments;
        const match=/\.(gbr|gko|gtl|gbl|gbs|gts|gto|gbo|gtp|gbp|gml|gdl|gm\d+|g\d+|drl|xln)$/i.exec(name);

        expanded+=size;
        if ((size===0 && match) || size>maxEntry || expanded>maxDecoded || u32(local)!==0x04034b50) return null;
        const start=local+30+u16(local+26)+u16(local+28);
        if (start+packed>bytes.length) return null;
        const input=bytes.subarray(start,start+packed);
        const raw=method===0?input:method===8?await decode([input],"deflate-raw",size,maxEntry):null;
        if (!raw || raw.length!==size) return null;
        const crc=exportCrcUpdate(0xffffffff,raw,table);
        if (((~crc)>>>0)!==checksum) return null;
        const base={local_offset:local,crc32:checksum,uncompressed_bytes:size};
        let kind=match ? (/^(?:drl|xln)$/i.test(match[1])?"drill":"gerber") : null;
        if (!kind && !name.endsWith("/")) {
            // A drill table can have a .txt suffix and artwork layer names vary.
            // Promote an unfamiliar suffix only on a recognizable opening and terminator.
            const prefix=decoder.decode(raw.subarray(0,160)).trimStart();
            const tail=decoder.decode(raw.subarray(Math.max(0,raw.length-96))).trimEnd();
            if (/^(?:G0?4\b|%(?:FS|MO|TF))/.test(prefix) && tail.endsWith("M02*")) kind="gerber";
            if (/^M48[ \t]*[\r\n]/.test(prefix) && /(?:^|\n)M(?:30|00)$/.test(tail)) kind="drill";
        }
        if (!kind) {entries.push({...base,kind:"auxiliary"});continue;}
        const text=decoder.decode(raw).trim();
        if (/[\x00-\x08\x0b\x0e-\x1f]/.test(text)) return null;
        const observed=kind==="gerber"?readArtworkSettings(text):readDrillSettings(text);
        if (!observed || observed.issue) return observed;
        entries.push({...base,kind,identified_by:match?"extension_and_content":"content",...observed});
    }
    if (!entries.some(e=>e.kind==="gerber")) return null;
    const wrongUnit=entries.some(e=>e.kind!=="auxiliary" && e.unit!=="mm");
    const wrongFormat=entries.some(e=>e.kind==="gerber" && e.coordinate_format!=="X45Y45");
    if (wrongUnit && wrongFormat) return {issue:"gerber_settings_mismatch"};
    if (wrongUnit) return {issue:"gerber_unit_mismatch"};
    if (wrongFormat) return {issue:"gerber_precision_mismatch"};
    return {kind:"manufacturing_signatures",entries};
}

function readArtworkSettings(text) {
    if (!text.endsWith("M02*")) return null;
    let unit=null,format=null,coordinateFormat=null,ended=false;
    // Visit complete commands. Declaration-like text in a G04 comment, an
    // aperture macro or an attribute is not evidence of units or precision.
    for (let pos=0;pos<text.length;) {
        if (/\s/.test(text[pos])) {pos++;continue;}
        if (ended) return null;
        if (text[pos]==="%") {
            const end=text.indexOf("%",pos+1);
            if (end<0) return null;
            const block=text.slice(pos+1,end).trim();
            if (!block.endsWith("*")) return null;
            if (!block.startsWith("AM")) {
                for (const item of block.matchAll(/([^*]+)\*/g)) {
                    const cmd=item[1].trim();
                    if (cmd.startsWith("MO")) {
                        if (cmd!=="MOMM" && cmd!=="MOIN") return {issue:"gerber_declaration_invalid"};
                        const declared=cmd==="MOMM"?"mm":"inch";
                        if (unit && unit!==declared) return {issue:"gerber_declarations_conflict"};
                        unit=declared;
                    } else if (cmd.startsWith("FS")) {
                        const m=/^FS[LT]?[AI](X\d{2}Y\d{2})$/.exec(cmd);
                        if (!m) return {issue:"gerber_declaration_invalid"};
                        if (format && format!==cmd) return {issue:"gerber_declarations_conflict"};
                        format=cmd;coordinateFormat=m[1];
                    }
                }
            }
            pos=end+1;
        } else {
            const end=text.indexOf("*",pos);
            if (end<0) return null;
            const cmd=text.slice(pos,end).trim();
            if (cmd==="M02") ended=true;
            // Legacy unit switches can contradict an extended MO declaration.
            if (cmd==="G70" || cmd==="G71") {
                const declared=cmd==="G71"?"mm":"inch";
                if (unit && unit!==declared) return {issue:"gerber_declarations_conflict"};
                unit=declared;
            }
            pos=end+1;
        }
    }
    if (!ended) return null;
    return unit && coordinateFormat?{unit,coordinate_format:coordinateFormat}:{issue:"gerber_declarations_unknown"};
}

function readDrillSettings(text) {
    if (!/^M48[ \t]*\r?$/m.test(text) || !/(?:^|\n)M(?:30|00)$/.test(text)) return null;
    let unit=null;
    for (const row of text.matchAll(/^[ \t]*(?:(METRIC|INCH)(?=[, \t\r\n]|$)|(M71|M72)[ \t]*\r?$)/gmi)) {
        const declared=["METRIC","M71"].includes((row[1]??row[2]).toUpperCase())?"mm":"inch";
        if (unit && unit!==declared) return {issue:"gerber_declarations_conflict"};
        unit=declared;
    }
    return unit?{unit}:{issue:"gerber_declarations_unknown"};
}
