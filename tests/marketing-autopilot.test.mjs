import test from "node:test";
import assert from "node:assert/strict";
import { seedPlan, PRODUCTS } from "../supabase/functions/bolt-api/marketing-research.mjs";
import { dayAZ, dueAt, addDays, makePlan, similarity, destination, verifySetup, canonical, digest, validateMedia, mediaPath, createMarketing } from "../supabase/functions/bolt-api/marketing-autopilot.mjs";
import { createPostTitan } from "../supabase/functions/bolt-api/posttitan.mjs";
const U="11111111-1111-4111-8111-111111111111", A="22222222-2222-4222-8222-222222222222", B="33333333-3333-4333-8333-333333333333", C="44444444-4444-4444-8444-444444444444", P="55555555-5555-4555-8555-555555555555";
const NOW=new Date("2027-01-02T16:00:00Z"), date="2027-01-03";
const setup={me:{program:"bolt",permission:"publish",publishing_on:true},accounts:[{id:A,platform:"facebook",status:"connected"}],brands:[{id:B,website:"https://zeusone.profitharborai.com"}]};
const brand={id:"exact",data:{url:"https://zeusone.profitharborai.com",pt:{brandId:B,acc:{Facebook:A},auto:true}}};
const code=c=>e=>e.code===c;
const jpeg=new Uint8Array([255,216,255,192,0,11,8,4,56,4,56,1,1,17,0,255,217]); // header fixture; full decode is owner's visual review
const file={path:U+"/"+C+".jpg",width:1080,height:1080,seconds:0};
const concat=(...arrays)=>Uint8Array.from(arrays.flatMap(a=>Array.from(a)));
const u32=n=>Uint8Array.from([n>>>24,n>>>16&255,n>>>8&255,n&255]);
const str=s=>new TextEncoder().encode(s);
function box(type,...data){const b=concat(...data);return concat(u32(8+b.length),str(type),b)}
function mp4({seconds=25,audio=true,width=1080,height=1920}={}){
  const mv=box("mvhd",new Uint8Array(12),u32(1000),u32(seconds*1000),new Uint8Array(8));
  const tk=box("tkhd",new Uint8Array(76),u32(width*65536),u32(height*65536));
  const hd=kind=>box("mdia",box("hdlr",new Uint8Array(8),str(kind)));
  return concat(box("ftyp",str("isom"),u32(0)),box("moov",mv,box("trak",tk,hd("vide")),...(audio?[box("trak",hd("soun"))]:[])),box("mdat",new Uint8Array(5)));
}

test("Arizona time is independent of device timezone, including DST months",()=>{
  assert.equal(dayAZ(new Date("2027-07-02T06:59:00Z")),"2027-07-01");
  assert.equal(dayAZ(new Date("2027-07-02T07:00:00Z")),"2027-07-02");
  assert.equal(dueAt("2027-07-01","zeus_one"),"2027-07-01T17:00:00.000Z");
  assert.equal(dueAt("2027-01-01","bolt"),"2027-01-01T19:00:00.000Z");
  assert.equal(dueAt("2027-03-14","providerguard"),"2027-03-14T20:00:00.000Z");
  assert.equal(addDays("2027-01-31",1),"2027-02-01");
  assert.throws(()=>addDays("2027-02-29",1),code("bad_request"));
});
test("all three products generate 30 unique drafts, 10 video scripts and rotated formats",async()=>{
  for(const productId of Object.keys(PRODUCTS)){
    const items=await makePlan({productId,startDate:date,now:NOW});
    assert.equal(items.length,30);assert.equal(new Set(items.map(x=>x.noveltyHash)).size,30);
    assert.equal(items.filter(x=>x.content.format==="image").length,10);
    assert.equal(items.filter(x=>x.content.voiceover).length,10);
    assert.ok(items.every(x=>x.content.caption.includes("https://"+PRODUCTS[productId].host)));
    assert.equal(items.at(-1).day,"2027-02-01");
  }
});
test("rejects unknown products, stale date, truncated/duplicate imports and foreign CTA URLs",async()=>{
  await assert.rejects(makePlan({productId:"__proto__",startDate:date,now:NOW}),code("bad_request"));
  await assert.rejects(makePlan({productId:"zeus_one",startDate:"2027-01-02",now:NOW}),code("bad_request"));
  await assert.rejects(makePlan({productId:"zeus_one",startDate:date,items:[],now:NOW}),code("bad_request"));
  const items=seedPlan("zeus_one");items[3]={...items[0]};
  await assert.rejects(makePlan({productId:"zeus_one",startDate:date,items,now:NOW}),code("duplicate"));
  const changed=seedPlan("zeus_one");changed[0].caption+=" https://elsewhere.example";
  await assert.rejects(makePlan({productId:"zeus_one",startDate:date,items:changed,now:NOW}),code("bad_request"));
  await assert.rejects(makePlan({productId:"zeus_one",startDate:date,now:NOW,previous:[seedPlan("zeus_one")[0].caption]}),code("duplicate"));
});
test("canonical content hashes survive JSONB key ordering; cosmetic hashtags don't change similarity",async()=>{
  assert.equal(await digest(canonical({b:2,a:[{d:4,c:3}]})),await digest(canonical({a:[{c:3,d:4}],b:2})));
  assert.equal(similarity("Review invoices with sample records. https://official.example #A","Review invoices with sample records! #B https://official.example"),1);
});
test("only exact brand host and connected publish-capable Facebook destination pass",()=>{
  assert.deepEqual(destination(brand,"zeus_one"),{accountId:A,brandId:B});
  assert.throws(()=>destination({...brand,data:{...brand.data,url:"https://zeusone.profitharborai.com.evil.test"}},"zeus_one"),code("mapping_required"));
  assert.throws(()=>destination({...brand,data:{...brand.data,pt:{}}},"zeus_one"),code("mapping_required"));
  assert.equal(verifySetup(setup,{accountId:A,brandId:B},"zeus_one"),true);
  assert.throws(()=>verifySetup({...setup,me:{...setup.me,permission:"draft"}},{accountId:A,brandId:B},"zeus_one"),code("publishing_unavailable"));
  assert.throws(()=>verifySetup({...setup,accounts:[{id:A,platform:"facebook",status:"expired"}]},{accountId:A,brandId:B},"zeus_one"),code("permission_missing"));
  assert.throws(()=>verifySetup({...setup,brands:[{id:B,website:"https://other.test"}]},{accountId:A,brandId:B},"zeus_one"),code("mapping_required"));
});
test("media requires owner scope, verified JPEG dimensions and actual MP4 duration/audio headers",async()=>{
  const a=await validateMedia(U,"image",file,jpeg);assert.equal(a.kind,"image/jpeg");assert.equal(a.hash.length,64);
  assert.throws(()=>mediaPath(U,A+"/"+C+".jpg","image"),code("bad_asset"));
  assert.throws(()=>mediaPath(U,U+"/../"+C+".jpg","image"),code("bad_asset"));
  await assert.rejects(validateMedia(U,"image",{...file,width:900},jpeg),code("bad_asset"));
  await assert.rejects(validateMedia(U,"image",file,str("not JPEG")),code("bad_asset"));
  const v={path:U+"/"+C+".mp4",width:1080,height:1920,seconds:25};
  assert.equal((await validateMedia(U,"product_demo",v,mp4())).kind,"video/mp4");
  await assert.rejects(validateMedia(U,"product_demo",v,mp4({audio:false})),code("bad_asset"));
  await assert.rejects(validateMedia(U,"product_demo",v,mp4({seconds:5})),code("bad_asset"));
  await assert.rejects(validateMedia(U,"product_demo",v,mp4({width:720})),code("bad_asset"));
});

async function fixture(opts={}){
  const content=seedPlan("zeus_one")[0], contentHash=await digest(canonical(content));
  const s={id:P,campaign_id:C,user_id:U,product_id:"zeus_one",brand_id:brand.id,day:"2027-01-02",due_at:"2027-01-02T17:00:00Z",content,content_hash:contentHash,state:opts.state||"approved",account_id:A,pt_brand_id:B,asset_path:file.path,asset_hash:await digest(jpeg),asset_width:1080,asset_height:1080,asset_seconds:0,external_id:"marketing:"+P,claim_token:C};
  const calls=[];let active=opts.active!==false, claimed=false, accepted=opts.accepted??null;
  const receipt={id:P,state:"scheduled",accounts:[{id:A,status:"queued"}]};
  const store={
    owner:async uid=>uid===U,brandForProduct:async()=>brand,brand:async()=>opts.changedBrand||brand,
    previousCaptions:async()=>[],createCampaign:async(_u,_p,_b,_d,rows)=>({rows,active:false}),
    slot:async()=>({...s,state:"draft"}),campaign:async()=>({id:C,product_id:"zeus_one",brand_id:brand.id}),
    approve:async(...args)=>{calls.push("approve");return args.at(-1)},activate:async()=>{calls.push("activate");return{active:true}},
    pause:async()=>{active=false;return{active:false}},status:async()=>({active}),
    legacyCollision:async()=>!!opts.collision,isNearDuplicate:async()=>!!opts.duplicate,
    expire:async()=>{},reconcileCandidates:async()=>["unknown","transmitting","queued"].includes(s.state)?[{...s}]:[],
    claim:async()=>{if(claimed||!active||s.state!=="approved")return null;claimed=true;s.state="claimed";return {...s}},
    stillActive:async()=>active,markTransmitting:async()=>{if(!active)return false;s.state="transmitting";calls.push("marker");return true},
    finish:async(_s,state)=>{s.state=state;calls.push("finish:"+state)},fail:async(_s,reason)=>{s.state=s.state==="transmitting"?"unknown":"blocked";calls.push("fail:"+reason)},
    unknown:async()=>{s.state="unknown";calls.push("unknown")},touch:async()=>{calls.push("touch")}
  };
  const publisher={
    handle:async(_u,b)=>{calls.push(b.action);if(b.action==="pt_setup")return opts.setup||setup;if(b.action==="pt_find")return accepted;throw Error("Unexpected provider call")},
    sendPrepared:async(_u,b,m)=>{calls.push("send");assert.equal(b.key,s.external_id);assert.equal(b.at,"2027-01-02T10:00");assert.equal(b.tz,"America/Phoenix");assert.equal(b.now,false);assert.equal(b.draft,false);assert.deepEqual(b.accounts,[A]);assert.equal(m.kind,"image/jpeg");if(opts.lost){accepted=receipt;throw Error("lost");}accepted=receipt;return receipt}
  };
  const m=createMarketing({store,publisher,enabled:()=>opts.enabled!==false,clock:()=>opts.now||NOW,fetchAsset:async()=>{calls.push("asset");if(opts.pauseDuringAsset)active=false;return opts.changedMedia||jpeg}});
  return {m,s,calls};
}
test("non-owner cannot access or activate, no provider work",async()=>{
  const x=await fixture();await assert.rejects(x.m.handle(A,{action:"marketing_status"}),code("forbidden"));assert.deepEqual(x.calls,[]);
});
test("preparing drafts requires no publishing calls or active campaign",async()=>{
  const x=await fixture();const r=await x.m.handle(U,{action:"marketing_prepare",productId:"zeus_one",startDate:date});assert.equal(r.rows.length,30);assert.equal(r.active,false);assert.deepEqual(x.calls,[]);
});
test("missing explicit activation phrase or server gate blocks activation",async()=>{
  const x=await fixture({enabled:false});
  await assert.rejects(x.m.handle(U,{action:"marketing_activate",campaignId:C,confirm:"yes"}),code("bad_request"));
  await assert.rejects(x.m.handle(U,{action:"marketing_activate",campaignId:C,confirm:"ENABLE Zeus One FACEBOOK"}),code("paused"));
  assert.deepEqual(x.calls,[]);
});
test("paused global switch does not touch provider or database work",async()=>{
  const x=await fixture({enabled:false});assert.equal((await x.m.tick()).state,"paused");assert.deepEqual(x.calls,[]);
});
test("inactive product does not dispatch",async()=>{const x=await fixture({active:false});await x.m.tick();assert.deepEqual(x.calls,[])});
test("approved slot sends exact payload once, marker before dispatch, then tracks queue",async()=>{
  const x=await fixture();await x.m.tick();assert.equal(x.s.state,"queued");assert.ok(x.calls.indexOf("marker")<x.calls.indexOf("send"));await x.m.tick();assert.equal(x.calls.filter(c=>c==="send").length,1);
});
test("legacy post collision or near duplicate blocks dispatch",async()=>{
  for(const opts of [{collision:true},{duplicate:true}]){
    const x=await fixture(opts);await x.m.tick();assert.equal(x.s.state,"blocked");assert.ok(!x.calls.includes("send"));
  }
});
test("changed destination, invalid approved asset hash, or pause during preparation blocks handoff",async()=>{
  for(const opts of [{changedBrand:{...brand,data:{...brand.data,pt:{brandId:B,acc:{Facebook:C}}}}},{changedMedia:concat(jpeg.slice(0,-2),new Uint8Array([7]),jpeg.slice(-2))},{pauseDuringAsset:true}]){
    const x=await fixture(opts);await x.m.tick();assert.equal(x.s.state,"blocked");assert.ok(!x.calls.includes("send"));
  }
});
test("expired permission or missed schedule is held, never published immediately",async()=>{
  for(const opts of [{setup:{...setup,me:{...setup.me,publishing_on:false}}},{now:new Date("2027-01-02T16:50:00Z")}]){
    const x=await fixture(opts);await x.m.tick();assert.equal(x.s.state,"blocked");assert.ok(!x.calls.includes("send"));
  }
});
test("lost response is reconciled by stable external ID without retransmitting",async()=>{
  const x=await fixture({lost:true});await x.m.tick();assert.equal(x.s.state,"unknown");await x.m.tick();assert.equal(x.s.state,"queued");assert.equal(x.calls.filter(c=>c==="send").length,1);
});
test("unknown outcome with no remote receipt remains unknown, not a retry",async()=>{
  const x=await fixture({state:"unknown"});await x.m.tick();assert.equal(x.s.state,"unknown");assert.ok(!x.calls.includes("send"));
});
test("existing queued/publication receipt is adopted rather than creating another post",async()=>{
  const x=await fixture({accepted:{id:P,state:"published",accounts:[{id:A,status:"published"}]}});await x.m.tick();assert.equal(x.s.state,"published");assert.ok(!x.calls.includes("send"));
});
test("revision mismatch or no confirmation prevents media lookup and provider calls",async()=>{
  const x=await fixture();await assert.rejects(x.m.handle(U,{action:"marketing_approve",slotId:P,revision:"wrong",confirm:true,asset:file}),code("stale"));assert.deepEqual(x.calls,[]);
});
test("prepared adapter attempts exactly one POST, never PUT existing or fallback",async()=>{
  let post=null,lost=false;const calls=[];
  const pt=createPostTitan({base:"https://pt.test",store:{get:async()=> "pt_"+"k".repeat(43)},wait:100,
    fetch:async(url,o)=>{
      const u=new URL(url),path=u.pathname;calls.push(o.method+" "+path);
      const response=j=>new Response(JSON.stringify(j),{status:200});
      if(o.method==="GET"&&path==="/v1/posts")return response({posts:post?[post]:[]});
      if(o.method==="PUT"&&path==="/v1/media"){assert.ok(o.body instanceof Uint8Array);return response({id:C})}
      if(o.method==="POST"&&path==="/v1/posts"){const b=JSON.parse(o.body);assert.equal(b.timezone,"America/Phoenix");assert.equal(b.publish_now,false);assert.equal(b.draft,false);post={...b,id:P,state:"scheduled",accounts:[{id:A,status:"queued"}]};if(lost)throw Error("timeout");return response(post)}
      throw Error("Unexpected method");
    }});
  const b={key:"marketing:"+P,text:"Reviewed",link:"https://zeusone.profitharborai.com",accounts:[A],brandId:B,at:"2027-01-03T10:00",tz:"America/Phoenix",now:false,draft:false};
  const m={bytes:jpeg,kind:"image/jpeg",width:1080,height:1080};
  lost=true;await assert.rejects(pt.sendPrepared(U,b,m),e=>e.code==="posttitan_unknown");
  const r=await pt.handle(U,{action:"pt_find",key:b.key});assert.equal(r.id,P);
  await pt.sendPrepared(U,b,m);assert.equal(calls.filter(c=>c==="POST /v1/posts").length,1);assert.equal(calls.filter(c=>c==="PUT /v1/media").length,1);
  assert.throws(()=>pt.handle(U,{action:"pt_sendPrepared"}),e=>e.code==="bad_request");
});
