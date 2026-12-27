// Keep the payload separate from the JSON envelope and format evidence.
// CompressionStream("deflate") produces exactly one zlib-wrapped stream.
function encodeSmallExport(bytes){
    let encoded="";
    for(let i=0;i<bytes.length;i+=6144)
        encoded+=btoa(String.fromCharCode(...bytes.subarray(i,i+6144)));
    return {encoded};
}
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
        return {...encodeSmallExport(packed.subarray(0,length)),transfer:{method:"zlib_base64",crc32:(~crc)>>>0}};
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
