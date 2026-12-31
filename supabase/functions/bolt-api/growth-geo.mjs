// Zeus One's public AI-search readiness pilot. No model calls or writes to a website.
export const GEO_SITE = "https://zeusone.profitharborai.com/";
const PATHS = ["/robots.txt", "/sitemap.xml", "/", "/pricing"];
const BOT_NAMES = ["OAI-SearchBot", "Googlebot", "Bingbot", "PerplexityBot"];
const TRAINING = ["GPTBot", "Google-Extended"];
const MAX_BYTES = 512000;
const bounded = (s, n=300) => String(s ?? "").replace(/\s+/g," ").trim().slice(0,n);

export async function readGeoPage(path, fetcher=fetch) {
  // Fixed owner-authorized HTTPS origin AND exact paths. No caller-supplied URL,
  // query, credentials, redirects, cookies, or arbitrary user-agent impersonation.
  if(!PATHS.includes(path)) throw Error("Unsupported GEO path");
  const res=await fetcher(new URL(path,GEO_SITE).href,{
    method:"GET",redirect:"error",signal:AbortSignal.timeout(6500),
    headers:{"User-Agent":"BoltGrowthBot/1.0","Accept":"text/html,text/plain,application/xml,text/xml"}
  });
  const status=res.status, type=(res.headers.get("content-type")||"").toLowerCase();
  if(status!==200){await res.body?.cancel();return {status,type,body:"",xrobots:""};}
  if(Number(res.headers.get("content-length"))>MAX_BYTES){await res.body?.cancel();throw Error("Read limit");}
  const reader=res.body?.getReader();if(!reader)throw Error("Missing response body");
  const decoder=new TextDecoder();let body="", bytes=0;
  try{
    while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;
      if(bytes>MAX_BYTES)throw Error("Read limit");body+=decoder.decode(value,{stream:true});}
    body+=decoder.decode();
  }catch(e){await reader.cancel().catch(()=>{});throw e;}finally{reader.releaseLock();}
  return {status,type,body,xrobots:bounded(res.headers.get("x-robots-tag"),1000)};
}
// RFC 9309 product-token groups; longest matching rule, allow wins a tie.
// Unknown/unavailable policy is distinct from a denial.
export function robotsDecision(response,agent,path="/") {
  if([404,410].includes(response?.status))return "allowed";
  if(response?.status!==200||!response.type?.includes("text/plain"))return "unknown";
  const groups=[];let group={agents:[],rules:[]};
  for(const raw of String(response.body).split(/\r?\n/)){
    const m=/^\s*([^:]+):\s*(.*?)\s*$/.exec(raw.split("#")[0]);if(!m)continue;
    const key=m[1].trim().toLowerCase(),value=m[2];
    if(key==="user-agent"){
      if(group.rules.length){groups.push(group);group={agents:[],rules:[]};}
      if(value)group.agents.push(value.toLowerCase());
    }else if((key==="allow"||key==="disallow")&&group.agents.length){group.rules.push({key,value});}
  }
  groups.push(group);
  const name=agent.toLowerCase();
  const exact=groups.filter(g=>g.agents.includes(name));
  const selected=exact.length?exact:groups.filter(g=>g.agents.includes("*"));
  // Only known ASCII public paths are tested. Non-ASCII/escaped rules
  // are treated as uncertain rather than guessing normalized interpretation.
  let winner=null;
  for(const g of selected)for(const r of g.rules){
    if(!r.value)continue;
    if(/[^\x20-\x7e]|%/.test(r.value))return "unknown";
    // Limit rule size/wildcards to avoid pathological regex from remote input.
    if(r.value.length>500||(r.value.match(/\*/g)||[]).length>10)return "unknown";
    const end=r.value.endsWith("$"), value=end?r.value.slice(0,-1):r.value;
    const pattern=value.split("*").map(s=>s.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")).join(".*");
    if(!new RegExp("^"+pattern+(end?"$":"")).test(path))continue;
    const length=value.replace(/\*/g,"").length;
    if(!winner||length>winner.length||length===winner.length&&r.key==="allow")winner={length,key:r.key};
  }
  return winner?.key==="disallow"?"blocked":"allowed";
}

function attr(node,name){return node.attrs?.find(a=>a.name===name)?.value||"";}
function textContent(node){if(node.nodeName==="#text")return node.value||"";return (node.childNodes||[]).map(textContent).join(" ");}
const omitted=new Set(["script","style","template","noscript","svg","head"]);
function visible(node){if(node.nodeName==="#text")return node.value||"";if(omitted.has(node.tagName)||node.attrs?.some(a=>a.name==="hidden")||attr(node,"aria-hidden")==="true"||/display\s*:\s*none|visibility\s*:\s*hidden/i.test(attr(node,"style")))return "";return (node.childNodes||[]).map(visible).join(" ");}
function walk(node,fn){fn(node);for(const el of node.childNodes||[])walk(el,fn);}
function schemaNodes(x,out,depth=0){
  if(depth>10||out.length>100||!x||typeof x!=="object")return;
  if(Array.isArray(x)){for(const el of x)schemaNodes(el,out,depth+1);return;}
  if(x["@type"])out.push(x);
  if(x["@graph"])schemaNodes(x["@graph"],out,depth+1);
}
function hasType(x,type){return [].concat(x["@type"]||[]).some(t=>t===type||t==="https://schema.org/"+type||t==="http://schema.org/"+type);}
function blockedIndex(value){return /(?:^|[\s,;:])(?:noindex|none)(?=$|[\s,;])/i.test(value||"");}
function snippetRestricted(value){return /(?:^|[\s,;:])(?:nosnippet|none|max-snippet\s*:\s*0)(?=$|[\s,;])/i.test(value||"");}
export function inspectGeoHtml(response,parse){
  if(response?.status!==200||!response.type?.includes("text/html"))return null;
  if(/cf-chl-|<title>\s*(just a moment|attention required|access denied)/i.test(response.body.slice(0,16000)))return null;
  const root=parse(response.body), facts={title:"",description:"",canonical:"",canonicals:0,robots:[],schemas:[],schemaErrors:0,headings:[],links:[]};
  walk(root,n=>{
    if(n.tagName==="title")facts.title=bounded(textContent(n),160);
    if(n.tagName==="meta"){
      const name=attr(n,"name").toLowerCase(),content=attr(n,"content");
      if(name==="description")facts.description=bounded(content,500);
      if(["robots",...BOT_NAMES.map(x=>x.toLowerCase())].includes(name))facts.robots.push(content);
    }
    if(n.tagName==="link"&&attr(n,"rel").toLowerCase().split(/\s+/).includes("canonical")){facts.canonicals++;facts.canonical=bounded(attr(n,"href"),500);}
    if(n.tagName==="script"&&attr(n,"type").toLowerCase()==="application/ld+json"){
      try{schemaNodes(JSON.parse(textContent(n)),facts.schemas);}catch{facts.schemaErrors++;}
    }
    if(/^h[1-3]$/.test(n.tagName||""))facts.headings.push(bounded(visible(n),160));
    if(n.tagName==="a"&&attr(n,"href")){try{const u=new URL(attr(n,"href"),GEO_SITE);if(u.origin===new URL(GEO_SITE).origin)facts.links.push(u.pathname);}catch{}}
  });
  facts.text=bounded(visible(root),400000);
  facts.xrobots=response.xrobots||"";
  return facts;
}
const check=(id,label,status,evidence,fix="")=>({id,label,status,evidence,fix});
const passFail=b=>b?"pass":"review";
function sitemapHas(r){
  if(r?.status!==200||!/(?:xml|text\/plain)/i.test(r.type)||!/<urlset(?:\s|>)/i.test(r.body)||/<!DOCTYPE|<!ENTITY/i.test(r.body))return false;
  return [...r.body.matchAll(/<loc\s*>\s*([^<]+?)\s*<\/loc\s*>/gi)].some(m=>m[1]===GEO_SITE);
}
function reportFrom(robots,sitemap,home,pricing,at){
  const checks=[],fixes=[];
  const both=!!home&&!!pricing;
  checks.push(check("public","Public landing page",home?"pass":"unknown",home?"Complete static HTML returned.":"Homepage unavailable, blocked, redirected, or not HTML.","Check hosting, public access and crawler protections."));
  checks.push(check("pricing_page","Public pricing page",pricing?"pass":"unknown",pricing?"Complete static HTML returned.":"Pricing page unavailable, blocked, redirected, or not HTML.","Check the linked public /pricing page."));
  const bots=BOT_NAMES.map(agent=>{
    const a=robotsDecision(robots,agent,"/"),b=robotsDecision(robots,agent,"/pricing");
    return {agent,status:a==="blocked"||b==="blocked"?"blocked":a==="unknown"||b==="unknown"?"unknown":"allowed"};
  });
  for(const bot of bots)checks.push(check("bot_"+bot.agent,bot.agent+" robots policy",bot.status==="allowed"?"pass":bot.status==="blocked"?"review":"unknown",bot.status==="allowed"?"robots.txt permits the home and pricing paths.":bot.status==="blocked"?"At least one public path is disallowed.":"Policy could not be confirmed.","Review search-crawler policy with the website owner; never change AI-training rules automatically."));
  const training=TRAINING.map(agent=>({agent,status:robotsDecision(robots,agent,"/")}));
  checks.push(check("sitemap","Sitemap includes the homepage",sitemapHas(sitemap)?"pass":[200,404,410].includes(sitemap?.status)?"review":"unknown",sitemapHas(sitemap)?"Public XML sitemap contains the exact homepage URL.":"A valid sitemap containing the homepage was not confirmed.","Review sitemap.xml and submit it in Search Console."));
  if(home){
    const directives=[...home.robots,home.xrobots,...(pricing?[...pricing.robots,pricing.xrobots]:[])];
    // Targeted headers also matter; conservative warning, not a claim of universal blocking.
    const idx=directives.some(blockedIndex),snippet=directives.some(snippetRestricted)||directives.some(x=>/max-snippet\s*:\s*0\b/i.test(x));
    checks.push(check("index","Indexing & snippet directives",idx||snippet?"review":both?"pass":"unknown",idx||snippet?"A sampled page advertises an index/snippet restriction.":both?"No noindex, none or zero-snippet directive found in sampled metadata/headers.":"Only one page could be checked.","Review intentional restrictions individually. Bolt never removes them."));
    const canonical=home.canonicals===1&&home.canonical===GEO_SITE;
    checks.push(check("canonical","Homepage canonical URL",passFail(canonical),canonical?"Canonical matches the homepage.":"Missing, multiple, or different canonical targets.","Confirm the preferred public URL before editing existing canonical tags."));
    if(home.canonicals===0&&!idx&&robotsDecision(robots,"Googlebot","/")==="allowed")fixes.push({name:"homepage-canonical.html",description:"Add inside the public homepage <head> after confirming this is the preferred URL.",content:'<link rel="canonical" href="'+GEO_SITE+'">\n'});
    const identity=/\bzeus\s+one\b/i.test(home.title+" "+home.text)&&/bookkeep|invoic|accounting/i.test(home.text)&&home.text.length>=250;
    checks.push(check("identity","Readable product identity",passFail(identity),identity?"Product name and bookkeeping/accounting terms occur in static page content.":"Clear product name and substantial relevant static text were not both found.","Add plain-language product identity and description to visible HTML."));
    checks.push(check("description","Search description",passFail(!!home.title&&!!home.description),home.title&&home.description?"Title and meta description present.":"One or both are missing.","Add a truthful page-specific title and description."));
    const content=home.text+" "+(pricing?.text||"");
    const audience=/small business|freelanc|household|families/i.test(home.text),features=/invoic/i.test(home.text)&&/expense|transaction|bank|bookkeep/i.test(home.text),prices=/\$\s*\d|\bUSD\b/i.test(content)&&/pricing|month|plan/i.test(content),trial=/free trial|trial|no credit card/i.test(content);
    for(const [id,label,ok,fix] of [["audience","Who it is for",audience,"Explain the intended customers in visible text."],["features","Product features",features,"Describe real invoicing and bookkeeping features in visible text."],["pricing","Price information",prices,"Publish accurate current prices and billing periods."],["trial","Trial information",trial,"Describe the current trial terms if available."]]){
      checks.push(check(id,label,ok?"pass":both||id==="audience"||id==="features"?"review":"unknown",ok?"Recognizable information found in static text.":"Expected information not identified in sampled static text.",fix));
    }
    const faq=home.headings.some(x=>/frequently asked|\bfaq\b/i.test(x));
    checks.push(check("faq","Question-and-answer content",passFail(faq),faq?"FAQ heading found in public HTML.":"No identifiable FAQ heading.","Add useful, truthful customer questions and answers."));
    const app=home.schemas.some(x=>hasType(x,"SoftwareApplication")&&String(x.name||"").toLowerCase()==="zeus one");
    const org=home.schemas.some(x=>hasType(x,"Organization")&&typeof x.name==="string"&&x.name.trim());
    checks.push(check("schema","Software and organization structured data",passFail(app&&org&&!home.schemaErrors),app&&org&&!home.schemaErrors?"Parseable SoftwareApplication and Organization records found.":"One or both records missing/incomplete, or JSON-LD did not parse.","Review JSON-LD against the visible page; do not invent offers, ratings or reviews."));
    if(!idx&&!home.schemaErrors&&!home.schemas.some(x=>hasType(x,"SoftwareApplication"))&&identity&&home.description&&/zeus\s+one/i.test(home.text)){
      const snippet=JSON.stringify({"@context":"https://schema.org","@type":"SoftwareApplication",name:"Zeus One",url:GEO_SITE,description:home.description},null,2).replace(/</g,"\\u003c");
      fixes.push({name:"software-application.html",description:"Review the existing page description and add only if this product schema is absent. This is not a rich-result guarantee.",content:'<script type="application/ld+json">\n'+snippet+'\n</script>\n'});
    }
    checks.push(check("links","Discoverable product pages",passFail(home.links.some(p=>["/pricing","/pricing.html"].includes(p))),home.links.some(p=>["/pricing","/pricing.html"].includes(p))?"Homepage links to pricing.":"No internal pricing link found.","Link to useful public product, pricing and help pages."));
  }else{
    for(const [id,label] of [["index","Indexing & snippet directives"],["canonical","Homepage canonical URL"],["identity","Readable product identity"],["description","Search description"],["audience","Who it is for"],["features","Product features"],["pricing","Price information"],["trial","Trial information"],["faq","Question-and-answer content"],["schema","Software and organization structured data"],["links","Discoverable product pages"]])checks.push(check(id,label,"unknown","Homepage unavailable."));
  }
  // Missing sitemap only: propose a small file with ONLY successfully read public routes.
  if([404,410].includes(sitemap?.status)&&home&&home.canonicals===1&&home.canonical===GEO_SITE&&!home.robots.concat(home.xrobots).some(blockedIndex)&&robotsDecision(robots,"Googlebot","/")==="allowed"){
    fixes.push({name:"sitemap.xml",description:"Review before publishing as a new sitemap; include all other actual public canonical pages too.",content:'<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>'+GEO_SITE+'</loc></url>\n</urlset>\n'});
  }
  const passed=checks.filter(x=>x.status==="pass").length,review=checks.filter(x=>x.status==="review").length,unknown=checks.length-passed-review;
  return {version:1,website:GEO_SITE,at,passed,review,unknown,total:checks.length,state:!home?"unavailable":unknown?"partial":"complete",checks,bots,training,fixes};
}
export async function auditGeo({read=readGeoPage,parse=null,now=()=>new Date().toISOString()}={}){
  const safe=async path=>{try{return await read(path);}catch{return null;}};
  const robots=await safe("/robots.txt");
  // Respect our own crawler's declared access. Fetch sitemap only if policy permits it.
  const allowed=path=>robotsDecision(robots,"BoltGrowthBot",path)==="allowed";
  const [sitemap,home,pricing]=await Promise.all([allowed("/sitemap.xml")?safe("/sitemap.xml"):null,allowed("/")?safe("/"):null,allowed("/pricing")?safe("/pricing"):null]);
  let h=null,p=null;
  try{if(home||pricing){const parser=parse||(await import("npm:parse5@7.3.0")).parse;h=inspectGeoHtml(home,parser);p=inspectGeoHtml(pricing,parser);}}catch{}
  return reportFrom(robots,sitemap,h,p,now());
}
