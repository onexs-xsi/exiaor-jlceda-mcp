// Shared native PADS decoder. Ambiguous terminal tokens are never split by guesswork.
const parseBoardPads=(raw,stop)=>{
    const bound=(n,max)=>{if(n>max) stop("pcb_observation_size");};
    const text=v=>typeof v==="string" && v.length<=512 && !/[\u0000-\u001f\u007f]/.test(v) && !/^data:/i.test(v)?v:null;
    const format=()=>stop("pcb_netlist_format");
    if (typeof raw!=="string") format();
    bound(raw.length,8*1024*1024);
    const lines=raw.replace(/^\uFEFF/,"").trim().split(/\r\n|\r|\n/);
    bound(lines.length,120000);
    const header=lines.shift()?.trim();
    const power=/^!PADS-POWERPCB-V9\.0-MILS-CP936! Created by EasyEDA Pro V4\.1\.140(?:\.[a-zA-Z0-9]+)?$/.test(header);
    if (!power && !["*PADS-PCB*","*PADS2000*"].includes(header)) format();
    // The native generator puts the export clock in a leading remark even
    // when nothing changed. Preserve every other field in the comparison.
    const identity=[header];
    let section="header",name=null,count=0,signals=0,terminals=0,opaque=0,empty=0;
    const rows=[],names=new Set(),partRefs=[];
    let partTable=false,opaqueParts=0;
    const finish=()=>{if (name!==null && count===0) {empty++;rows.push({kind:"empty_signal",net:name});}};
    for (let line of lines) {
        line=line.trim();
        if (!line) continue;
        if (section==="end") format();
        if (power && section==="header" && /^\*REMARK\*(?:[ \t]+[^\u0000-\u001f\u007f]*)?$/.test(line)) {
            identity.push(line.replace(/ -- \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/,""));
            continue;
        }
        identity.push(line);
        if (section==="header" && (line==="*PART*" || power && /^\*PART\*[ \t]+ITEMS$/.test(line))) {
            section="parts";partTable=true;continue;
        }
        if (line==="*NET*" && ["header","parts"].includes(section)) {section="nets";continue;}
        if (section==="nets" && (line==="*END*" || power && /^\*END\*[ \t]+OF ASCII OUTPUT FILE$/.test(line))) {
            finish();section="end";continue;
        }
        if (section==="parts" && !line.startsWith("*")) {
            const ref=text(/^([^\s"*;]+)\s+.+$/u.exec(line)?.[1]);
            if(ref) partRefs.push(ref);else opaqueParts++;
            bound(partRefs.length+opaqueParts,60000);
            continue;
        }
        if (section!=="nets") format();
        const signal=/^\*SIGNAL\*\s+([^\s*"]+)$/.exec(line);
        if (signal) {
            finish();name=text(signal[1]);count=0;
            if (!name || names.has(name)) format();
            names.add(name);signals++;
            bound(signals+terminals,60000);continue;
        }
        if (name===null || line.startsWith("*") || /[";*]/.test(line)) format();
        for (const token of line.split(/\s+/)) {
            const member=text(token),pieces=member?.split(".");
            if (!member || pieces.length<2 || !pieces[0] || !pieces.at(-1)) format();
            const simple=pieces.length===2;
            rows.push({kind:simple?"terminal":"opaque_terminal",net:name,terminal:member,
                designator:simple?pieces[0]:null,pin_number:simple?pieces[1]:null});
            count++;terminals++;if (!simple) opaque++;
            bound(signals+terminals,60000);
        }
    }
    if (section!=="end") format();
    return {rows,signals,terminals,opaque,empty,partTable,partRefs,opaqueParts,
        revision_input:identity.join("\n")};
};
