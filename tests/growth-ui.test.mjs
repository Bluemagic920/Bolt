import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync} from "node:fs";
const code=readFileSync(new URL("../tools/growth.js",import.meta.url),"utf8");
function fixture(){
 const data={brand:{name:"Zeus One",website:"https://zeusone.profitharborai.com/"},site:{topic:"small business bookkeeping",competitor:"QuickBooks",scheduled:false},siteChanged:false,settings:{enabled:false,mode:"manual",monthly_mills:10000},meter:{search_mills:0,draft_mills:0,visibility_mills:0},limits:{search:3000,draft:4000,visibility:3000,total:10000},providers:{enabled:false,search:false,ai:true,verification:false},opportunities:[],links:[],drafts:[],runs:[]};
 return data;
}
// Minimal DOM interface exercises the actual HTML and bindings with mocked API data.
// This is not a full browser rendering test.
function appMock(){
 let html="";const nodes=new Map();
 return {
  set innerHTML(v){html=v;nodes.clear();
   for(const m of v.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g)){
     const tag=m[0],value=/\bvalue="([^"]*)"/.exec(tag)?.[1]||"";
     nodes.set("#"+m[1],{disabled:/\bdisabled\b/.test(tag),checked:/\bchecked\b/.test(tag),value,textContent:"",onclick:null});
   }
  },get innerHTML(){return html},
  querySelector(s){return nodes.get(s)||null},querySelectorAll(){return []}
 };
}
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function harness({owner=true,data=fixture(),brandId="zeusone"}={}){
 const app=appMock(),actions=[],messages=[],brand={id:brandId,name:"Zeus One",keywords:["bookkeeping software"]};
 const context=vm.createContext({URL,Date,Number,Math,Array,Object,String,JSON,console,esc,S:{view:"growth"},brand:()=>brand,isWeb:()=>true,
  BOLT:{me:()=>({owner}),api:async p=>{actions.push(p);if(p.action==="growth_list")return data;if(p.action==="growth_geo_audit"){const report={version:1,at:"2026-12-31T00:00:00.000Z",state:"partial",passed:1,review:1,unknown:1,total:3,checks:[{label:"Crawler <script>bad()</script>",status:"review",evidence:"Needs review",fix:"Check robots policy"}],training:[{agent:"GPTBot",status:"blocked"}],fixes:[]};data.site.last_result={geoReport:report};return report}if(p.action==="growth_settings"){data.settings={enabled:p.enabled,mode:p.mode,monthly_mills:p.monthlyMills};return data.settings}throw Error("unexpected API action")}},
  mascot:()=>"",toast:m=>messages.push(m),copy:()=>{},slug:s=>s,go:()=>{},window:{confirm:()=>true}
 });
 vm.runInContext(code+"\nthis.show=viewGrowth;",context);
 return {app,actions,messages,data,render:()=>context.show(app)};
}
test("actual Growth view renders disabled program, account budget and settings; save is wired",async()=>{
 const h=harness();await h.render();assert.match(h.app.innerHTML,/Growth Center/);assert.match(h.app.innerHTML,/Paused · no paid calls/);assert.equal(h.app.querySelector("#growthScan").disabled,true);
 const save=h.app.querySelector("#growthSaveSettings");h.app.querySelector("#growthCap").value="8";h.app.querySelector("#growthMode").value="manual";save.onclick({target:save});await new Promise(r=>setTimeout(r,0));
 assert.ok(h.actions.some(p=>p.action==="growth_settings"&&p.monthlyMills===8000));assert.match(h.app.innerHTML,/\$8\.000/);assert.equal(h.app.querySelector("#growthScan").disabled,true);
});
test("non-owner view makes no API call",async()=>{
 const h=harness({owner:false});await h.render();assert.equal(h.actions.length,0);assert.match(h.app.innerHTML,/owner-only pilot/);
});
test("UI escapes untrusted result markup and unsafe URL",async()=>{
 const data=fixture();data.opportunities=[{source_url:"javascript:alert(1)",title:"<img src=x onerror=alert(1)>",kind:"editorial",snippet:"<script>bad()</script>",status:"discovered"}];
 const h=harness({data});await h.render();assert.ok(!h.app.innerHTML.includes('href="javascript:'));assert.ok(!h.app.innerHTML.includes("<script>bad()"));assert.ok(h.app.innerHTML.includes("&lt;img"));
});

test("GEO pilot renders a manual check, reports evidence safely, separates training and never appears for other brands",async()=>{
 const h=harness();await h.render();assert.match(h.app.innerHTML,/AI-search readiness/);
 const button=h.app.querySelector("#growthGeoAudit");assert.equal(button.disabled,false);await button.onclick();assert.ok(h.actions.some(x=>x.action==="growth_geo_audit"));
 assert.match(h.app.innerHTML,/Checks passed/);assert.match(h.app.innerHTML,/GPTBot: blocked/);assert.match(h.app.innerHTML,/&lt;script&gt;bad/);
 assert.ok(!h.app.innerHTML.includes("<script>bad()"));
 const other=harness({brandId:"another"});await other.render();assert.equal(other.app.querySelector("#growthGeoAudit"),null);
});
