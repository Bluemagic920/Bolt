// Explicitly enrolled backlink pages only. No auth/cookies, no redirects, no arbitrary
// ports. Resolve IPv4, reject reserved ranges, pin the connection to that exact IP,
// and validate TLS against the ORIGINAL hostname. A blocked/incomplete page is unknown.
import { resolve4 } from "node:dns/promises";
import { request } from "node:https";
import { Buffer } from "node:buffer";
import { checkServerIdentity } from "node:tls";
import { publicHttps, publicIPv4, findBacklink, externalSite, parseRelAttributes } from "./growth-core.mjs";
const USER_AGENT="BoltGrowthBot/1.0";
function deadline(p,ms) {
  let timer;
  return Promise.race([p,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error("Timed out")),ms);})]).finally(()=>clearTimeout(timer));
}
export async function pinnedRead(value,{resolve=resolve4,https=request}={}) {
  const safe=publicHttps(value); if(!safe) throw new Error("Unsupported URL.");
  const u=new URL(safe), ips=await deadline(resolve(u.hostname),3000);
  if(!Array.isArray(ips)||!ips.length||ips.some(ip=>!publicIPv4(ip))) throw new Error("Non-public or unresolved address.");
  const ip=ips[0];
  return await new Promise((ok,fail)=>{
    let finished=false, timer;
    const done=(err,result)=>{if(finished)return;finished=true;clearTimeout(timer);err?fail(err):ok(result);};
    const req=https({hostname:ip,port:443,servername:u.hostname,method:"GET",path:u.pathname+u.search,
      agent:false,rejectUnauthorized:true,checkServerIdentity:(_h,cert)=>checkServerIdentity(u.hostname,cert),
      headers:{Host:u.hostname,"User-Agent":USER_AGENT,Accept:"text/html,text/plain;q=0.8","Accept-Encoding":"identity",Connection:"close"}},res=>{
      const status=res.statusCode||0, type=String(res.headers["content-type"]||"").toLowerCase();
      if(status!==200){res.destroy();done(null,{status,type,body:""});return;}
      if(res.headers["content-encoding"] && res.headers["content-encoding"]!=="identity"){res.destroy();done(new Error("Compressed response declined."));return;}
      const chunks=[];let size=0;
      res.on("data",chunk=>{size+=chunk.length;if(size>512000){res.destroy();req.destroy();done(new Error("Page exceeds read limit."));}else chunks.push(chunk);});
      res.once("aborted",()=>done(new Error("Incomplete response.")));
      res.once("error",e=>done(e));
      res.once("end",()=>{if(!res.complete)return done(new Error("Incomplete response."));done(null,{status,type,body:Buffer.concat(chunks).toString("utf8")});});
    });
    req.once("error",e=>done(e));
    timer=setTimeout(()=>{req.destroy();done(new Error("Page request timed out."));},6000);
    req.end();
  });
}
// Conservative robots check: if any relevant rules apply to the path, decline
// verification rather than guessing precedence. Unknown robots response also declines.
export function robotsAllows(text,path) {
  let agents=[],rules=[],groups=[];
  for(const line0 of String(text).split(/\r?\n/)){
    const line=line0.split("#")[0].trim(), match=/^([^:]+):\s*(.*)$/.exec(line);
    if(!match)continue;
    const key=match[1].trim().toLowerCase(),value=match[2].trim();
    if(key==="user-agent"){if(rules.length){groups.push({agents,rules});agents=[];rules=[];}agents.push(value.toLowerCase());}
    if((key==="disallow"||key==="allow")&&agents.length)rules.push({key,value});
  }
  groups.push({agents,rules});
  return !groups.some(g=>g.agents.some(a=>a==="*"||"boltgrowthbot".startsWith(a)) && g.rules.some(r=>{
    if(r.key!=="disallow"||!r.value)return false;
    const pattern=r.value.replace(/[.+?^{}()|[\]\\]/g,"\\$&").replace(/\*/g,".*");
    try{return new RegExp("^"+pattern).test(path);}catch{return true;}
  }));
}
export async function verifyBacklink(page,website,{read=pinnedRead,parse=null}={}) {
  const safe=publicHttps(page);
  if(!safe || !externalSite(website,safe))return {status:"unknown",evidence:{reason:"External HTTPS page required."}};
  try{
    const u=new URL(safe); const robots=await read(u.origin+"/robots.txt");
    if(!(robots.status===404||robots.status===410||robots.status===200&&robots.type.includes("text/plain")&&robotsAllows(robots.body,u.pathname+u.search)))return {status:"unknown",evidence:{reason:"Robots policy or availability prevents checking."}};
    const r=await read(safe);
    if(r.status!==200 || !r.type.includes("text/html"))return {status:"unknown",evidence:{httpStatus:r.status,reason:"Page unavailable, redirected, or not HTML ("+r.status+")."}};
    if(/cf-chl-|captcha|verify you are human|attention required/i.test(r.body.slice(0,15000)))return {status:"unknown",evidence:{httpStatus:r.status,reason:"Possible challenge page; no loss inferred."}};
    const parser=parse || (await import("npm:parse5@7.3.0")).parse;
    const evidence=findBacklink(parser(r.body),safe,website);
    return evidence
      ? {status:"verified",evidence:{...evidence,httpStatus:r.status,relAttributes:parseRelAttributes(evidence.rel)}}
      : {status:"not_found",evidence:{httpStatus:r.status,reason:"No matching anchor on the complete static HTML response."}};
  }catch{return {status:"unknown",evidence:{reason:"Page could not be safely read or parsed. No loss inferred."}};}
}
