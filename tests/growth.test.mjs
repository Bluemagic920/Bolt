import test from "node:test";
import assert from "node:assert/strict";
import { publicHttps,publicIPv4,externalSite,sameSite,makeQueries,normalizeSearch,opportunityRows,brandMention,visibilitySample,visibilityScore,markBacklink,findBacklink,canReserve } from "../supabase/functions/bolt-api/growth-core.mjs";
import {createProviders} from "../supabase/functions/bolt-api/growth-providers.mjs";
import {robotsAllows,pinnedRead,verifyBacklink} from "../supabase/functions/bolt-api/growth-verify.mjs";
import {createGrowth} from "../supabase/functions/bolt-api/growth.mjs";
const site={website:"https://zeusone.profitharborai.com/",topic:"small business bookkeeping software",competitor:"QuickBooks"},name="Zeus One";
const source={url:"https://editor.com/articles/one",title:"Accounting tools",snippet:"Real source evidence",query:"",kind:"editorial"};
test("rejects non-public, credential, IP, custom port, file and deceptive URLs",()=>{
  for(const u of ["http://editor.com","https://127.0.0.1/","https://[::1]/","https://2130706433","https://user:pass@editor.com","https://editor.com:444","https://site.internal","https://foo.supabase.co","javascript:alert(1)","https://foo.nip.io"])assert.equal(publicHttps(u),null,u);
  assert.equal(publicHttps("https://editor.com/article?utm_campaign=x&ref=good#fragment"),"https://editor.com/article?ref=good");
  for(const ip of ["127.0.0.1","10.0.0.1","169.254.169.254","192.168.1.2","172.16.0.1","100.64.0.1","192.0.2.1","198.51.100.1","203.0.113.1","224.0.0.1","240.0.0.1","999.1.1.1","::1"])assert.equal(publicIPv4(ip),false,ip);
  assert.equal(publicIPv4("8.8.8.8"),true);
  assert.equal(externalSite(site.website,"https://bolt.profitharborai.com/"),false);
  assert.equal(sameSite(site.website,"https://zeusone.profitharborai.com.fake.com/"),false);
});
test("queries are intentionally unbranded for visibility and separated from discovery",()=>{
  const q=makeQueries(site,name);assert.equal(q.length,5);
  assert.equal(q.at(-1).kind,"visibility");assert.ok(!q.at(-1).q.includes(name));
  assert.ok(q.some(x=>x.kind==="mention"&&x.q.includes(name)));
  assert.throws(()=>makeQueries({...site,topic:"Zeus One bookkeeping"},name));
  assert.throws(()=>makeQueries({...site,competitor:"someone@example.com"},name));
});
test("provider discovery deduplicates canonical URLs, rejects unsafe/self sources",()=>{
  const list=normalizeSearch({type:"search",web:{results:[source,{...source,url:source.url+"?utm_source=x"},{...source,url:site.website},{...source,url:"javascript:alert(1)"}]}},{kind:"editorial",q:"query"});
  assert.equal(list.length,2);assert.equal(opportunityRows(list,site.website).length,1);
  assert.throws(()=>normalizeSearch({error:"bad"},{kind:"editorial",q:"q"}));
  assert.deepEqual(normalizeSearch({type:"search"},{kind:"editorial",q:"q"}),[]);
});
test("AI visibility counts only measured grounded responses, exact mentions and source numbers",()=>{
  const own={...source,url:site.website},sources=[source,own];
  assert.equal(brandMention(name,"The Zeus One product"),true);
  assert.equal(brandMention(name,"Zeus Oneness"),false);
  assert.equal(visibilitySample("Zeus One",sources,site.website,name,"q").status,"unavailable");
  assert.equal(visibilitySample("Not a result [99]",sources,site.website,name,"q").status,"unavailable");
  assert.equal(visibilitySample("Other providers [1]",sources,site.website,name,"q").mentioned,false);
  assert.equal(visibilitySample("other-zeusone.profitharborai.com [1]",sources,site.website,name,"q").mentioned,false);
  const c=visibilitySample("Zeus One [2]",sources,site.website,name,"q");
  assert.equal(c.cited,true);assert.equal(c.mentioned,true);
  assert.equal(visibilityScore([c,{status:"unavailable"}]).score,100);
  assert.equal(visibilityScore([{status:"unavailable"}]).score,null);
  assert.equal(visibilityScore([visibilitySample("Other [1]",sources,site.website,name,"q")]).score,0);
});
test("link evidence uses actual HTML anchors and ignores inert content and deceiving hosts",()=>{
  const anchor=(href,rel="")=>({tagName:"a",attrs:[{name:"href",value:href},{name:"rel",value:rel}],childNodes:[{nodeName:"#text",value:"Zeus"}]});
  const tree={childNodes:[{tagName:"script",childNodes:[anchor(site.website)]},anchor("https://zeusone.profitharborai.com.fake.com")]};
  assert.equal(findBacklink(tree,source.url,site.website),null);
  tree.childNodes.push(anchor(site.website,"nofollow"));assert.deepEqual(findBacklink(tree,source.url,site.website),{target:site.website,rel:"nofollow",anchor:"Zeus"});
  assert.equal(markBacklink(true,{status:"unknown"},"verified").status,"unknown");
  assert.equal(markBacklink(true,{status:"not_found"},"verified").status,"not_found");
  assert.equal(markBacklink(true,{status:"not_found"},"not_found").status,"lost");
  assert.equal(markBacklink(false,{status:"not_found"},"not_found").status,"not_found");
});
test("robots rules and incomplete fetches never imply loss",async()=>{
  assert.equal(robotsAllows("User-agent: *\nDisallow: /private","/private/doc"),false);
  assert.equal(robotsAllows("User-agent: OtherBot\nDisallow: /","/article"),true);
  assert.equal(robotsAllows("User-agent: *\nDisallow: /*?secret","/a?secret=x"),false);
  assert.equal((await verifyBacklink(source.url,site.website,{read:async()=>({status:403,type:"text/plain",body:""})})).status,"unknown");
  const read=async u=>u.endsWith("/robots.txt")?{status:404,type:"text/plain",body:""}:{status:200,type:"text/html",body:"<html></html>"};
  assert.equal((await verifyBacklink(source.url,site.website,{read,parse:()=>({childNodes:[]})})).status,"not_found");
  const verified=await verifyBacklink(source.url,site.website,{read,parse:()=>({childNodes:[{tagName:"a",attrs:[{name:"href",value:site.website}]}]})});
  assert.equal(verified.status,"verified");
  assert.equal((await verifyBacklink(source.url,site.website,{read:async u=>u.endsWith("/robots.txt")?{status:404,type:"text/plain",body:""}:{status:200,type:"text/html",body:"Verify you are human"},parse:()=>({childNodes:[]})})).status,"unknown");
});
test("DNS-rebinding guard does not connect to private/mixed DNS addresses",async()=>{
  let connected=0;
  for(const ips of [["127.0.0.1"],["8.8.8.8","169.254.169.254"],[]])await assert.rejects(pinnedRead(source.url,{resolve:async()=>ips,https:()=>{connected++;throw Error("must not connect")}}));
  assert.equal(connected,0);
});
test("provider calls use fixed endpoints and models; no paid requests while disabled",async()=>{
  const calls=[];let enabled=false;
  const env=k=>({BRAVE_SEARCH_API_KEY:"test-search",ANTHROPIC_API_KEY:"test-ai",BOLT_GROWTH_PAID_ENABLED:enabled?"true":"false"}[k]);
  const p=createProviders(env,async(url,opts)=>{
    calls.push({url:String(url),opts});
    if(String(url).includes("api.search.brave.com"))return Response.json({type:"search",web:{results:[source]}});
    return Response.json({stop_reason:"end_turn",content:[{type:"text",text:"Some other options [1]"}]});
  });
  await assert.rejects(p.search({q:"safe",kind:"editorial"}));assert.equal(calls.length,0);
  enabled=true;const results=await p.search({q:"safe",kind:"visibility"});
  const vis=await p.visibility(site,name,"generic question",results);assert.equal(vis.mentioned,false);
  assert.equal(calls.length,2);assert.equal(calls[0].opts.redirect,"error");
  const sent=JSON.parse(calls[1].opts.body);assert.equal(sent.model,"claude-haiku-5-5");assert.equal(sent.max_tokens,900);
  assert.ok(!calls[1].opts.body.includes(name));assert.equal(sent.tools,undefined);
});
test("cost math rejects overspend, unknown buckets, caller-controlled estimates",()=>{
  assert.equal(canReserve({search:2995,draft:4000,visibility:3000},"search",5,10000),true);
  assert.equal(canReserve({search:3000},"search",5),false);
  assert.equal(canReserve({search:5},"search",5,5),false);
  assert.equal(canReserve({},"visibility",1),false);
  assert.equal(canReserve({},"arbitrary",0),false);
});
// Model the transactional DB contract: serialize transaction callbacks and use the
// actual reservation function. This tests orchestration, not a live PostgreSQL lock.
function fakeDb({isOwner=true,enabled=true,cap=30,scheduled=true}={}){
  let pending=Promise.resolve();const meter={search_mills:0,draft_mills:0,visibility_mills:0};const statements=[];
  const sql=async (parts,...v)=>{
    const q=parts.join("?").replace(/\s+/g," ").trim();statements.push(q);
    if(q.startsWith("select is_owner"))return [{is_owner:isOwner}];
    if(q.startsWith("select enabled,mode,monthly_mills"))return [{enabled,mode:"autonomous",monthly_mills:cap}];
    if(q.startsWith("select 1 from public.bolt_growth_sites"))return scheduled?[{yes:1}]:[];
    if(q.startsWith("insert into public.bolt_growth_meter"))return [];
    if(q.startsWith("select search_mills"))return [{...meter}];
    if(q.startsWith("update public.bolt_growth_meter")){meter.search_mills+=v[0];meter.draft_mills+=v[1];meter.visibility_mills+=v[2];return []}
    throw new Error("Unexpected SQL: "+q);
  };
  sql.begin=fn=>{const p=pending.then(()=>fn(sql));pending=p.catch(()=>{});return p};
  return {sql,meter,statements};
}
test("concurrent growth reservations share one owner cap across brands (mock transactional contract)",async()=>{
  const {sql,meter,statements}=fakeDb({cap:30});const g=createGrowth(sql,()=>"",{providers:{enabled:()=>true,searchConfigured:true,aiConfigured:true}});
  const work=await Promise.allSettled(Array.from({length:12},(_,i)=>g.reserve("owner","search","brand"+i)));
  assert.equal(work.filter(x=>x.status==="fulfilled").length,6);assert.equal(meter.search_mills,30);
  assert.ok(statements.some(x=>x.includes("for update")));
});
test("owner, global disabled, account disabled and site opt-out refuse reservation without charge",async()=>{
  for(const config of [{isOwner:false},{enabled:false},{scheduled:false}]){
    const {sql,meter}=fakeDb(config);const g=createGrowth(sql,()=>"",{providers:{enabled:()=>true,searchConfigured:true,aiConfigured:true}});
    await assert.rejects(g.reserve("owner","search","b",true));assert.equal(meter.search_mills,0);
  }
  const {sql,statements}=fakeDb();const g=createGrowth(sql,()=>"",{providers:{enabled:()=>false,searchConfigured:true,aiConfigured:true}});
  await assert.rejects(g.reserve("owner","search","b"));assert.equal(statements.length,0);
});

test("end-to-end discovery run persists only external opportunities, score and completed run (mock DB/provider)",async()=>{
 const uid="owner",id="zeusone",meter={search_mills:0,draft_mills:0,visibility_mills:0};
 const stored={...site,brand_id:id,scheduled:true,run_id:null,run_until:null,last_attempt:null};
 const cfg={enabled:true,mode:"autonomous",monthly_mills:10000};let result=null,state=null,runId=null;
 let searchCalls=0,aiCalls=0;const saved=[];
 const query=async(parts,...v)=>{
   const q=parts.join("?").replace(/\s+/g," ").trim();
   if(q.startsWith("select is_owner"))return [{is_owner:true}];
   if(q.startsWith("select data from public.bolt_docs"))return [{data:{name,url:site.website,summary:"Bookkeeping"}}];
   if(q.startsWith("select enabled,mode"))return [cfg];
   if(q.startsWith("select * from public.bolt_growth_sites"))return [{...stored}];
   if(q.startsWith("update public.bolt_growth_sites set run_id=")){if(stored.last_attempt)return [];runId=v[0];stored.run_id=runId;stored.last_attempt=new Date();return [{brand_id:id}]}
   if(q.startsWith("update public.bolt_growth_runs set state='unavailable'"))return [];
   if(q.startsWith("insert into public.bolt_growth_runs"))return [];
   if(q.startsWith("insert into public.bolt_growth_meter"))return [];
   if(q.startsWith("select search_mills"))return [{...meter}];
   if(q.startsWith("update public.bolt_growth_meter")){meter.search_mills+=v[0];meter.draft_mills+=v[1];meter.visibility_mills+=v[2];return []}
   if(q.startsWith("select run_id,website"))return [{run_id:runId,website:site.website}];
   if(q.startsWith("insert into public.bolt_growth_opportunities")){saved.push(v[2]);return []}
   if(q.startsWith("update public.bolt_growth_runs set state=")){state=v[0];result=v[1];return []}
   if(q.startsWith("update public.bolt_growth_sites set last_scan=")){stored.last_result=v[0];return []}
   throw Error("Unexpected query: "+q);
 };
 query.begin=fn=>fn(query);query.json=v=>v;
 const providers={enabled:()=>true,searchConfigured:true,aiConfigured:true,
   search:async q=>{searchCalls++;return q.kind==="visibility"?[{...source,kind:q.kind},{...source,url:site.website,kind:q.kind}]:[{...source,kind:q.kind},{...source,url:site.website,kind:q.kind}]},
   visibility:async(s,n,q,results)=>{aiCalls++;return visibilitySample("Zeus One [2]",results,s.website,n,q)}
 };
 const g=createGrowth(query,()=>"",{providers});
 const r=await g.handle(uid,{action:"growth_scan",brandId:id});
 assert.equal(r.state,"complete");assert.equal(state,"complete");
 assert.deepEqual(saved,[source.url]);assert.equal(result.visibility.score,100);
 assert.equal(searchCalls,5);assert.equal(aiCalls,1);assert.equal(meter.search_mills,25);assert.equal(meter.visibility_mills,20);
 await assert.rejects(g.handle(uid,{action:"growth_scan",brandId:id}),/last six hours/);
 assert.equal(searchCalls,5);
});
