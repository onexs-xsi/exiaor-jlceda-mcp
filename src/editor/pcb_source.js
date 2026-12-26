// A round board pad can report only the first ELLIPSE dimension in mm,
// rounded to three decimals. This check corroborates an independent mil
// dimension. Never derive mil geometry from the lossy tuple alone.
const pcbMixedEllipseWidth = (width,mil) => {
    if (![width,mil].every(n=>Number.isFinite(n)&&n>0)) return null;
    const mm=mil*0.0254;
    if (Math.abs(width-mm)<=64*Number.EPSILON*Math.max(width,mm)) return "matching_mixed_ellipse";
    if (width===Math.round(mm*1000)/1000) return "matching_rounded_mixed_ellipse";
    return null;
};

// Separate the record envelope without assuming that a string inside the header cannot contain "||".
const pcbRecord = line => {
    if (!line.endsWith("|")) return null;
    for (let cut=line.indexOf("||");cut!==-1;cut=line.indexOf("||",cut+2)) {
        let header;
        try {header=JSON.parse(line.slice(0,cut));} catch {continue;}
        if (!header || typeof header.type!=="string") return null;
        return {header,raw:line.slice(cut),body:()=>JSON.parse(line.slice(cut+2,-1))};
    }
    return null;
};
// The editor terminates records with a pipe before the next record. It
// can omit that separator at EOF. Accept this only for a complete JSON body.
const pcbRows = source => {
    const rows=source.trimEnd().split("\n"),last=rows.length-1;
    if (!rows[last].endsWith("|")) {
        rows[last]+="|";
        try {
            const item=pcbRecord(rows[last]);
            if (!item) return null;
            item.body();
        } catch {return null;}
    }
    return rows;
};

// The object getter may mix display and API units in one pad shape tuple.
// Report dimensions only for direct, independently identified source pads.
const pcbPadDimensions = (source, candidates) => {
    const found=new Map();
    try {
        const rows=pcbRows(source);
        if (!rows) return null;
        let bound=false;
        for (const raw of rows) {
            if (!raw.trim()) continue;
            const record=pcbRecord(raw.trimEnd());
            if (!record) return null;
            const {header,body}=record;
            if (header.type==="DOCHEAD") {
                if (bound) return null;
                const meta=body();
                if (meta?.docType!=="PCB" || meta.uuid!==pcb.uuid) return null;
                bound=true;
                continue;
            }
            if (!bound) return null;
            if (header.type!=="PAD" || !candidates.has(header.id)) continue;
            if (found.has(header.id)) return null;
            const row=candidates.get(header.id),rawPad=body(),shape=rawPad.defaultPad;
            const usable=!rawPad.parentId && !rawPad.parentComponentId &&
                row.x===rawPad.centerX && row.y===rawPad.centerY && row.layer===rawPad.layerId &&
                row.number===rawPad.num && row.plated===rawPad.plated &&
                ["ELLIPSE","RECT","OBLONG"].includes(shape?.padType) &&
                [shape.width,shape.height].every(v=>Number.isFinite(v) && v>0);
            found.set(header.id,usable ? {type:shape.padType,width:shape.width,height:shape.height}:null);
        }
        return bound?found:null;
    } catch {return null;}
};
