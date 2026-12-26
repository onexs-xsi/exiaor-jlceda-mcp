// The library declares a reference only. Never fetch it or expose arbitrary
// schemes, credentials, query parameters, fragments or local file paths.
const datasheet=value=>{
    const missing={status:"not_reported",url:null,content_read:false};
    const omitted={...missing,status:"omitted"};
    if(value==null || value==="") return missing;
    if(typeof value!=="string" || value.length>512 ||
        !/^https:\/\/[a-z0-9.-]+\/[^\\\s?#\x00-\x1f\x7f]*$/i.test(value)) return omitted;
    try {
        const host=new URL(value).hostname;
        if(!/(^|\.)(lcsc\.com|szlcsc\.com|lceda\.cn|easyeda\.com)$/i.test(host)) return omitted;
        return {status:"declared_https",url:value,content_read:false};
    }catch{return omitted;}
};

// Search uses approved requested keys. Inspection must also screen names
// supplied by the library itself, before projecting the attribute table.
const publicKey=key=>label(key) && [...key].length<=128 && key===key.trim() &&
    !/(password|secret|token|cookie|authorization|apikey|datasheet|3dmodel|url|密码|密钥|令牌)/i
        .test(key.replace(/[ _-]/g,""));
const publicScalar=value=>typeof value==="boolean" || Number.isFinite(value)?value:label(value);
