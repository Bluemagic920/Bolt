import test from "node:test";
import assert from "node:assert/strict";
import {auditGeo,robotsDecision,readGeoPage,GEO_SITE,inspectGeoHtml} from "../supabase/functions/bolt-api/growth-geo.mjs";
import {createGrowth} from "../supabase/functions/bolt-api/growth.mjs";
const res=(body,type="text/plain",status=200,xrobots="")=>({body,type,status,xrobots});
const robots=res("User-agent: *\nDisallow: /\n\nUser-agent: OAI-SearchBot\nDisallow: /\nAllow: /$\nAllow: /pricing\n\nUser-agent: GPTBot\nDisallow: /");
test("specific search crawler grants, training block and unknown robots handled independently",()=>{
 assert.equal(robotsDecision(robots,"OAI-SearchBot","/"),"allowed");
 assert.equal(robotsDecision(robots,"OAI-SearchBot","/pricing"),"allowed");
 assert.equal(robotsDecision(robots,"OAI-SearchBot","/private"),"blocked");
 assert.equal(robotsDecision(robots,"GPTBot","/"),"blocked");
 assert.equal(robotsDecision(robots,"Googlebot","/"),"blocked");
 assert.equal(robotsDecision(res("", "text/plain", 404),"Googlebot"),"allowed");
 assert.equal(robotsDecision(res("", "text/html", 200),"Googlebot"),"unknown");
 assert.equal(robotsDecision(res("", "text/plain", 503),"Googlebot"),"unknown");
 assert.equal(robotsDecision(res("User-agent: *\nDisallow: /a*\nAllow: /abc$"),"Bingbot","/abc"),"allowed");
});
const t=value=>({nodeName:"#text",value});
const n=(tagName,attrs={},...childNodes)=>({tagName,attrs:Object.entries(attrs).map(([name,value])=>({name,value})),childNodes});
const json=x=>n("script",{type:"application/ld+json"},t(JSON.stringify(x)));
const tree=({schema=true,canonical=true,noindex=false}={})=>n("html",{},
 n("head",{},n("title",{},t("Zeus One | Bookkeeping")),n("meta",{name:"description",content:"Zeus One makes invoicing easy."}),...(canonical?[n("link",{rel:"canonical",href:GEO_SITE})]:[]),...(noindex?[n("meta",{name:"robots",content:"noindex"})]:[]),
 ...(schema?[json({"@context":"https://schema.org","@graph":[{"@type":"SoftwareApplication",name:"Zeus One"},{"@type":"Organization",name:"ProfitHarbor AI"}]})]:[])),
 n("body",{},n("h1",{},t("Zeus One — bookkeeping for small businesses")),
 n("p",{},t("Zeus One helps small businesses, households and freelancers track expenses and send invoices. Simple pricing starts at $9 per month with a 30-day free trial. Keep track of your bank transactions and see how your business is doing. ".repeat(2))),
 n("h2",{},t("Frequently asked questions")),n("a",{href:"/pricing"},t("Pricing")),n("div",{hidden:""},t("Hidden claim"))));
const publicRead=async path=>path==="/robots.txt"?res("User-agent: *\nAllow: /\nUser-agent: GPTBot\nDisallow: /"):path==="/sitemap.xml"?res("<urlset><url><loc>"+GEO_SITE+"</loc></url></urlset>","application/xml"):res("<html></html>","text/html");
test("readiness reports real evidence; search permission separate from training; no fixes if checks pass",async()=>{
 const r=await auditGeo({read:publicRead,parse:()=>tree()});
 assert.equal(r.state,"complete");assert.equal(r.passed,r.total);assert.equal(r.review,0);
 assert.ok(r.bots.every(x=>x.status==="allowed"));assert.equal(r.training[0].status,"blocked");
 assert.deepEqual(r.fixes,[]);
 assert.ok(!inspectGeoHtml(res("<html>","text/html"),()=>tree()).text.includes("Hidden claim"));
});
test("proposes exact homepage canonical and factual schema only, never training/robots changes",async()=>{
 const r=await auditGeo({read:publicRead,parse:()=>tree({schema:false,canonical:false})});
 assert.equal(r.review,2);assert.deepEqual(r.fixes.map(x=>x.name),["homepage-canonical.html","software-application.html"]);
 assert.ok(r.fixes[1].content.includes("Zeus One"));assert.ok(!r.fixes[1].content.includes("aggregateRating"));
 const restricted=await auditGeo({read:publicRead,parse:()=>tree({schema:false,canonical:false,noindex:true})});
 assert.equal(restricted.checks.find(c=>c.id==="index").status,"review");assert.deepEqual(restricted.fixes,[]);
});
test("unavailable or challenged public page never becomes a false failure or fabricated repair",async()=>{
 let calls=[];
 const r=await auditGeo({read:async path=>{calls.push(path);return res("blocked","text/plain",503)},parse:()=>{assert.fail("must not parse")}});
 assert.deepEqual(calls,["/robots.txt"]);assert.equal(r.state,"unavailable");assert.equal(r.passed,0);assert.equal(r.unknown,r.total);assert.deepEqual(r.fixes,[]);
 const challenge=await auditGeo({read:async path=>path==="/robots.txt"?res("User-agent: *\nAllow: /"):res("<title>Just a moment</title>","text/html"),parse:()=>{assert.fail("must not parse challenge")}});
 assert.equal(challenge.state,"unavailable");assert.equal(challenge.checks.find(c=>c.id==="public").status,"unknown");
});
test("only exact hard-coded GET routes, redirect refusal and bounded read",async()=>{
 const mock=async(url,options)=>{assert.equal(url,GEO_SITE+"robots.txt");assert.equal(options.method,"GET");assert.equal(options.redirect,"error");return new Response("User-agent: *",{headers:{"content-type":"text/plain"}})};
 assert.equal((await readGeoPage("/robots.txt",mock)).body,"User-agent: *");
 await assert.rejects(readGeoPage("//evil.example/",()=>assert.fail("must not fetch")));
 await assert.rejects(readGeoPage("/",async()=>new Response("x".repeat(512001))),/Read limit/);
});
test("owner-only GEO action claims cooldown and preserves independent report keys",async()=>{
 let owner=true,claimed=false,saved=null,attempt=null,audits=0;
 const db=async(strings,...args)=>{
  const q=strings.join("?");
  if(q.includes("select is_owner"))return [{is_owner:owner}];
  if(q.includes("select data from public.bolt_docs"))return [{data:{name:"Zeus One",url:GEO_SITE}}];
  if(q.includes("select * from public.bolt_growth_sites"))return [{website:GEO_SITE}];
  if(q.includes("geoAttempt")&&q.includes("update public.bolt_growth_sites s set")){if(claimed)return [];claimed=true;attempt=args[0].geoAttempt;return [{brand_id:"zeusone"}];}
  if(q.includes("update public.bolt_growth_sites set last_result")){assert.equal(args.at(-1),attempt);saved=args[0].geoReport;return [{brand_id:"zeusone"}];}
  if(q.includes("activity_logs"))return [];
  throw Error("unexpected query "+q);
 };db.json=x=>x;
 const g=createGrowth(db,()=>undefined,{geoAudit:async()=>{audits++;return {state:"complete",passed:19,review:0,unknown:0}}});
 await assert.rejects(g.handle("u",{action:"growth_geo_audit",brandId:"wrong"}),/restricted/);
 owner=false;await assert.rejects(g.handle("u",{action:"growth_geo_audit",brandId:"zeusone"}),/owner-only/);
 owner=true;const r=await g.handle("u",{action:"growth_geo_audit",brandId:"zeusone"});assert.deepEqual(saved,r);assert.equal(audits,1);
 await assert.rejects(g.handle("u",{action:"growth_geo_audit",brandId:"zeusone"}),/Wait ten minutes/);assert.equal(audits,1);
});
