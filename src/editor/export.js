return readPage(async () => {
    const factory = eda.sch_ManufactureData;
    let file;
    switch (query.format) {
        case "svg": file = await factory.getSvgFile("drawing"); break;
        case "png": file = await factory.getPngFile("drawing"); break;
        case "csv": file = await factory.getBomFile("materials","csv"); break;
        case "json": file = await factory.getNetlistFile("netlist"); break;
        default: return {issue:"unknown_format"};
    }
    if (!file || !file.size) return {issue:"no_file"};
    if (file.size > query.max_bytes) return {issue:"too_large"};
    const bytes = new Uint8Array(await file.arrayBuffer());
    let raw = "";
    for(let i=0;i<bytes.length;i+=8192)
        raw += String.fromCharCode(...bytes.subarray(i,i+8192));
    return {encoded:btoa(raw),size:file.size};
});
