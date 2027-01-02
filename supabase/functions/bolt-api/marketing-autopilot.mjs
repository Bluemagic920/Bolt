// Owner-only cloud marketing orchestration. No AI, image-generation or paid calls.
// All content and media are approved as a revision before a server-side handoff.
import { PRODUCTS, seedPlan } from "./marketing-research.mjs";
export const ZONE = "America/Phoenix";
const FORMATS = new Set(["image","narrated_video","product_demo","feature_highlight","educational"]);
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const SHA = /^[a-f0-9]{64}$/;
export const failure = (code, message) => Object.assign(new Error(message), {code});
export function product(id) {
  if (typeof id !== "string" || !Object.hasOwn(PRODUCTS,id)) throw failure("bad_request","Choose one of the three approved-scope products.");
  return PRODUCTS[id];
}
export function dayAZ(now = new Date()) {
  return new Date(+now-7*3600000).toISOString().slice(0,10);
}
export function addDays(day, offset) {
  const d = new Date(day+"T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(+d) || d.toISOString().slice(0,10)!==day) throw failure("bad_request","Use a valid YYYY-MM-DD date.");
  return new Date(+d+offset*86400000).toISOString().slice(0,10);
}
export const dueAt = (day,p) => new Date(day+"T"+product(p).time+":00-07:00").toISOString();
const text = (v,max) => typeof v === "string" ? v.trim().slice(0,max) : "";
const comparable = s => String(s).normalize("NFKC").toLowerCase().replace(/https?:\/\/\S+|#[\p{L}\p{N}_]+/gu," ").replace(/[^\p{L}\p{N}]+/gu," ").trim();
const tokens = s => new Set(comparable(s).split(/\s+/).filter(v => v.length>2 && !["the","and","your","for","with","that","this","can","you","are","explore"].includes(v)));
export function similarity(a,b) {
  const x=tokens(a),y=tokens(b),shared=[...x].filter(t=>y.has(t)).length;
  return shared/(x.size+y.size-shared || 1);
}
export function canonical(value) {
  if(Array.isArray(value)) return "["+value.map(canonical).join(",")+"]";
  if(value && typeof value==="object") return "{"+Object.keys(value).sort().map(k=>JSON.stringify(k)+":"+canonical(value[k])).join(",")+"}";
  return JSON.stringify(value);
}
export async function digest(value) {
  const raw = typeof value==="string" ? new TextEncoder().encode(value) : value;
  const out = await crypto.subtle.digest("SHA-256",raw);
  return [...new Uint8Array(out)].map(v=>v.toString(16).padStart(2,"0")).join("");
}
export function host(url) {
  try { return new URL(/^https?:\/\//i.test(String(url)) ? String(url) : "https://"+url).hostname.toLowerCase().replace(/^www\./,""); }
  catch { return ""; }
}
export function validateItem(item, productId, slot) {
  const p=product(productId), v=item||{};
  const format=text(v.format,40), topic=text(v.topic,160), caption=text(v.caption,1500), visual=text(v.visual,1200);
  const voiceover=text(v.voiceover,700), video=format==="narrated_video"||format==="product_demo";
  const sources=Array.isArray(v.sources)?v.sources.slice(0,10).map(s=>text(s,500)):[];
  const scenes=Array.isArray(v.scenes)?v.scenes.slice(0,8).map(s=>text(s,600)).filter(Boolean):[];
  const captions=Array.isArray(v.captions)?v.captions.slice(0,8).map(s=>text(s,220)).filter(Boolean):[];
  if(!FORMATS.has(format)||!topic||caption.length<30||!visual||!sources.length||sources.some(s=>!/^https:\/\//i.test(s))) throw failure("bad_request","Every slot needs a topic, format, caption, visual direction and source links.");
  const links=caption.match(/https?:\/\/[^\s<>"']+/g)||[];
  if(links.some(u=>{try{let parsed=new URL(u);return parsed.protocol!=="https:"||parsed.hostname!==p.host||parsed.username||parsed.password||parsed.port;}catch{return true;}})||!links.length) throw failure("bad_request","Use only the selected product's official HTTPS website in captions.");
  if(video && (voiceover.split(/\s+/).filter(Boolean).length<25 || voiceover.split(/\s+/).length>85 || scenes.length<3 || captions.length<2)) throw failure("bad_request","Videos need a 15–30 second script draft, at least three scene directions and captions.");
  return {slot,format,topic,caption,visual,voiceover,scenes,captions,sources,approvalNote:"Owner must verify the current release, sources, copy, asset, rights and destination. No automatic fact verification."};
}
export async function makePlan({productId,startDate,items,previous=[],now=new Date()}) {
  product(productId);
  if(addDays(startDate,0)<=dayAZ(now)||startDate>addDays(dayAZ(now),90)) throw failure("bad_request","Start tomorrow or within the next 90 Arizona days.");
  const input=items===undefined?seedPlan(productId):items;
  if(!Array.isArray(input)||input.length!==30) throw failure("bad_request","Import exactly 30 slots for the selected product.");
  const seen=[...previous], out=[];
  for(let i=0;i<input.length;i++){
    const content=validateItem(input[i],productId,i+1);
    if(seen.some(c=>similarity(c,content.caption)>=0.82 || comparable(c)===comparable(content.caption))) throw failure("duplicate","The plan repeats an existing or very similar caption. Import fresh content.");
    seen.push(content.caption);
    const day=addDays(startDate,i);
    out.push({day,dueAt:dueAt(day,productId),content,contentHash:await digest(canonical(content)),noveltyHash:await digest(comparable(content.caption))});
  }
  const counts=Object.fromEntries([...FORMATS].map(f=>[f,out.filter(x=>x.content.format===f).length]));
  if(counts.image!==10||Object.entries(counts).some(([f,n])=>f!=="image"&&n!==5)) throw failure("bad_request","Rotate 10 images and five of each other format.");
  return out;
}
export function destination(brand,pid) {
  const p=product(pid), d=brand?.data||{};
  if(host(d.url)!==p.host) throw failure("mapping_required","The chosen Bolt brand does not match the product's official domain.");
  const accountId=d.pt?.acc?.Facebook, brandId=d.pt?.brandId;
  if(!UUID.test(accountId||"")||!UUID.test(brandId||"")) throw failure("mapping_required","Map the Facebook Page and brand in Brands → PostTitan.");
  return {accountId,brandId};
}
export function verifySetup(setup,dest,pid) {
  const p=product(pid), me=setup?.me, acct=setup?.accounts?.find(x=>x.id===dest.accountId);
  const b=setup?.brands?.find(x=>x.id===dest.brandId);
  if(me?.program!=="bolt"||me.permission!=="publish"||me.publishing_on!==true) throw failure("publishing_unavailable","PostTitan needs a Bolt publish key and publishing enabled.");
  if(!acct||acct.platform!=="facebook"||acct.status!=="connected") throw failure("permission_missing","The approved Facebook account is not connected in PostTitan.");
  if(!b||host(b.website)!==p.host) throw failure("mapping_required","The PostTitan brand website does not match the selected product.");
  return true;
}
export function mediaPath(uid,path,format) {
  const ext=["narrated_video","product_demo"].includes(format)?"mp4":"jpg";
  if(typeof path!=="string"||!path.startsWith(uid+"/")||!UUID.test(path.slice(uid.length+1,-(ext.length+1)))||!path.endsWith("."+ext)) throw failure("bad_asset","Upload an owner-scoped "+ext.toUpperCase()+" file for this format.");
  return ext;
}
function jpegSize(bytes) {
  if(bytes.length<10 || bytes[0]!==255 || bytes[1]!==216 || bytes.at(-2)!==255 || bytes.at(-1)!==217) return null;
  let i=2;
  while(i+3<bytes.length && bytes[i]===255){
    while(bytes[i]===255)i++;
    const m=bytes[i++];
    if(m===0xd9||m===0xda)break;
    const len=(bytes[i]<<8)|bytes[i+1];
    if(len<2||i+len>bytes.length)break;
    if([0xc0,0xc1,0xc2].includes(m)&&len>=8)return {height:(bytes[i+3]<<8)|bytes[i+4],width:(bytes[i+5]<<8)|bytes[i+6]};
    i+=len;
  }
  return null;
}
// Parse the relevant ISO BMFF headers without decoding or trusting file names.
function mp4Info(bytes) {
  try {
    const dv=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const tag=i=>String.fromCharCode(...bytes.subarray(i,i+4));
    const boxes=(start,end)=>{
      const result=[];
      for(let i=start;i+8<=end;){
        let len=dv.getUint32(i),head=8; const type=tag(i+4);
        if(len===1){if(i+16>end)return [];const big=dv.getBigUint64(i+8);if(big>BigInt(end-i))return [];len=Number(big);head=16;}
        if(len===0)len=end-i;
        if(len<head||i+len>end)return [];
        result.push({type,start:i+head,end:i+len});
        if(result.length>5000)return [];
        i+=len;
      }
      return result;
    };
    const top=boxes(0,bytes.length);
    if(top[0]?.type!=="ftyp")return null;
    const moov=top.find(b=>b.type==="moov");
    if(!moov)return null;
    const mo=boxes(moov.start,moov.end), mv=mo.find(b=>b.type==="mvhd");
    if(!mv||mv.end-mv.start<20)return null;
    const version=bytes[mv.start]; let scale,dur;
    if(version===0){scale=dv.getUint32(mv.start+12);dur=dv.getUint32(mv.start+16);}
    else if(version===1&&mv.end-mv.start>=32){scale=dv.getUint32(mv.start+20);dur=Number(dv.getBigUint64(mv.start+24));}
    else return null;
    if(!scale||!dur)return null;
    let width=0,height=0,audio=false;
    for(const tr of mo.filter(b=>b.type==="trak")){
      const tc=boxes(tr.start,tr.end),tk=tc.find(b=>b.type==="tkhd"),md=tc.find(b=>b.type==="mdia");
      if(!md)continue;
      const hd=boxes(md.start,md.end).find(b=>b.type==="hdlr");
      if(!hd||hd.end-hd.start<12)continue;
      const h=tag(hd.start+8);
      if(h==="soun")audio=true;
      if(h==="vide"&&tk&&tk.end-tk.start>=84){width=dv.getUint32(tk.end-8)/65536;height=dv.getUint32(tk.end-4)/65536;}
    }
    return {seconds:dur/scale,width,height,audio};
  }catch{return null;}
}
export async function validateMedia(uid,format,asset,bytes) {
  const ext=mediaPath(uid,asset?.path,format), width=Number(asset?.width),height=Number(asset?.height),seconds=Number(asset?.seconds||0);
  if(!(bytes instanceof Uint8Array)||bytes.length===0||bytes.length>(ext==="jpg"?4:25)*1024*1024||!Number.isInteger(width)||!Number.isInteger(height)||width<360||height<360||width>2160||height>2160) throw failure("bad_asset","Media exceeds the size or dimension limits.");
  if(ext==="jpg"){
    const size=jpegSize(bytes);
    if(!size||size.width!==width||size.height!==height)throw failure("bad_asset","Upload a valid JPEG with matching dimensions.");
  }else{
    const info=mp4Info(bytes);
    if(!info||!info.audio||info.width!==width||info.height!==height||info.seconds<15||info.seconds>30.5||!Number.isFinite(seconds)||Math.abs(info.seconds-seconds)>1)throw failure("bad_asset","Use a 15–30-second MP4 with an audio track and matching dimensions/duration.");
    // An audio track is not proof of audible narration: owner reviews playback and subtitles.
  }
  return {path:asset.path,width,height,seconds:ext==="mp4"?seconds:0,kind:ext==="mp4"?"video/mp4":"image/jpeg",hash:await digest(bytes)};
}
const readyReceipt = (r,accountId) => {
  const a=r?.accounts?.find(x=>x.id===accountId);
  if(!r?.id||!a) return "unknown";
  if(a.status==="published") return "published";
  if(["queued","scheduled","checking","confirming"].includes(a.status))return "queued";
  if(["failed","missed","removed","your_turn"].includes(a.status))return "blocked";
  return "unknown";
};
const safeReason=e=>["mapping_required","permission_missing","publishing_unavailable","posttitan_key","posttitan_missing","posttitan_down","posttitan_unknown","bad_asset","collision","duplicate","paused","stale"].includes(e?.code)?e.code:"unavailable";
export function createMarketing({store,publisher,fetchAsset,enabled,clock=()=>new Date()}) {
  const lookup = (uid,slot) => publisher.handle(uid,{action:"pt_find",key:slot.external_id});
  async function prepare(uid,b) {
    const pid=b.productId; const p=product(pid);
    const brand=await store.brandForProduct(uid,p.host);
    if(!brand) throw failure("mapping_required","Create exactly one Bolt brand for this official website first.");
    const prev=await store.previousCaptions(uid);
    const rows=await makePlan({productId:pid,startDate:b.startDate,items:b.items,previous:prev,now:clock()});
    return store.createCampaign(uid,pid,brand.id,b.startDate,rows);
  }
  async function approve(uid,b) {
    const s=await store.slot(uid,b.slotId);
    if(!s||!["draft","approved"].includes(s.state)||s.content_hash!==b.revision||b.confirm!==true) throw failure("stale","Review and explicitly approve the current revision.");
    if(new Date(s.due_at)<=clock()) throw failure("stale","That Arizona posting time has passed.");
    const brand=await store.brand(uid,s.brand_id), dest=destination(brand,s.product_id);
    await verifySetup(await publisher.handle(uid,{action:"pt_setup"}),dest,s.product_id);
    mediaPath(uid,b.asset?.path,s.content.format);
    const media=await validateMedia(uid,s.content.format,b.asset,await fetchAsset(uid,b.asset.path));
    if(await store.legacyCollision(uid,s,dest.accountId))throw failure("collision","A legacy Facebook post already occupies that date. Review the existing queue.");
    if(await store.isNearDuplicate(uid,s.id,s.content.caption))throw failure("duplicate","A similar caption already exists in the marketing or legacy calendar.");
    return store.approve(uid,s,b.revision,media,dest);
  }
  async function activate(uid,b) {
    const c=await store.campaign(uid,b.campaignId); if(!c)throw failure("bad_request","Campaign not found.");
    const p=product(c.product_id);
    if(b.confirm!==("ENABLE "+p.name+" FACEBOOK"))throw failure("bad_request","Confirm the exact product and Facebook scope.");
    if(!enabled())throw failure("paused","The cloud marketing scheduler is not enabled on the server.");
    const dest=destination(await store.brand(uid,c.brand_id),c.product_id);
    verifySetup(await publisher.handle(uid,{action:"pt_setup"}),dest,c.product_id);
    return store.activate(uid,c.id,dest,clock());
  }
  async function dispatch(s) {
    const uid=s.user_id;
    try{
      if(!enabled()||!await store.stillActive(s))throw failure("paused","Campaign stopped.");
      if(new Date(s.due_at)-clock()<15*60000)throw failure("stale","Too close to or past posting time.");
      if(!SHA.test(s.content_hash)||await digest(canonical(s.content))!==s.content_hash)throw failure("stale","Content changed.");
      const dest=destination(await store.brand(uid,s.brand_id),s.product_id);
      if(dest.accountId!==s.account_id||dest.brandId!==s.pt_brand_id)throw failure("mapping_required","Destination changed since review.");
      if(await store.legacyCollision(uid,s,dest.accountId))throw failure("collision","Existing legacy post.");
      if(await store.isNearDuplicate(uid,s.id,s.content.caption))throw failure("duplicate","Existing similar post.");
      verifySetup(await publisher.handle(uid,{action:"pt_setup"}),dest,s.product_id);
      const old=await lookup(uid,s);
      if(old){await store.finish(s,readyReceipt(old,s.account_id),old,"reconciled");return;}
      mediaPath(uid,s.asset_path,s.content.format);
      const bytes=await fetchAsset(uid,s.asset_path);
      const a=await validateMedia(uid,s.content.format,{path:s.asset_path,width:s.asset_width,height:s.asset_height,seconds:s.asset_seconds},bytes);
      if(a.hash!==s.asset_hash)throw failure("bad_asset","Approved media changed.");
      if(!enabled()||!await store.stillActive(s)||new Date(s.due_at)-clock()<15*60000)throw failure("paused","Stopped or too late before sending.");
      const finalDest=destination(await store.brand(uid,s.brand_id),s.product_id);
      if(finalDest.accountId!==s.account_id||finalDest.brandId!==s.pt_brand_id)throw failure("mapping_required","Destination changed during preparation.");
      if(await store.legacyCollision(uid,s,s.account_id))throw failure("collision","A legacy post was added during preparation.");
      // Final durable send marker: only this worker can set it. A crash after this
      // point is reconciled by external ID, never by Buffer or a new POST attempt.
      if(!await store.markTransmitting(s))return;
      const r=await publisher.sendPrepared(uid,{key:s.external_id,text:s.content.caption,link:"https://"+product(s.product_id).host,accounts:[s.account_id],brandId:s.pt_brand_id,at:s.day+"T"+product(s.product_id).time,tz:ZONE,now:false,draft:false},{bytes,kind:a.kind,width:a.width,height:a.height,seconds:a.seconds,alt:s.content.topic});
      await store.finish(s,readyReceipt(r,s.account_id),r,"handoff");
    }catch(e){
      // On ANY error after transmission starts (including DB errors), leave it
      // unknown. A subsequent worker only performs a read-only lookup.
      await store.fail(s,safeReason(e));
    }
  }
  async function tick() {
    if(!enabled())return {state:"paused",sent:0};
    const now=clock();
    await store.expire(now);
    let reconciled=0,processed=0;
    for(const s of await store.reconcileCandidates(now)){
      try{const r=await lookup(s.user_id,s);if(r){await store.finish(s,readyReceipt(r,s.account_id),r,"reconciled");reconciled++;}else {await store.unknown(s,"receipt_missing");}}catch{await store.touch(s);/* preserve uncertain/queued states; never resubmit */}
    }
    // Bounded work: one future handoff per invocation; no external paid API calls.
    const s=await store.claim(now);
    if(s){await dispatch(s);processed++;}
    return {state:"complete",processed,reconciled};
  }
  return {
    tick,
    async handle(uid,b) {
      if(!await store.owner(uid))throw failure("forbidden","Owner access required.");
      switch(b.action){
        case "marketing_status":return store.status(uid,enabled());
        case "marketing_prepare":return prepare(uid,b);
        case "marketing_approve":return approve(uid,b);
        case "marketing_revoke":
          if(b.confirm!==true)throw failure("bad_request","Confirm returning this post to draft.");
          return store.revoke(uid,b.slotId,b.revision);
        case "marketing_activate":return activate(uid,b);
        case "marketing_pause":return store.pause(uid,b.campaignId);
        default:throw failure("bad_request","Unknown marketing operation.");
      }
    }
  };
}
