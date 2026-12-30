import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { classifyOpportunity } from "../supabase/functions/bolt-api/growth-core.mjs";
import { runGrowthCron } from "../supabase/functions/bolt-api/growth.mjs";

test("dedicated Growth cron bypasses unrelated work, respects kill switch and reports actual result", async () => {
  let called = 0;
  const tick = async () => { called++; return {state:"checked",scan:"complete",submission:"idle"}; };
  assert.deepEqual(await runGrowthCron({tick}, false), {status:200,body:{growth:{state:"paused"}}});
  assert.equal(called,0);
  assert.deepEqual(await runGrowthCron({tick}, true), {status:200,body:{growth:{state:"checked",scan:"complete",submission:"idle"}}});
  assert.equal(called,1);
  const error = await runGrowthCron({tick:async()=>{throw new Error("private provider data")}},true);
  assert.deepEqual(error,{status:503,body:{growth:{state:"unavailable"}}});
  const src=readFileSync(new URL("../supabase/functions/bolt-api/index.ts",import.meta.url),"utf8");
  const cron=src.slice(src.indexOf("const cronKey = req.headers.get"),src.indexOf("const token = (req.headers.get"));
  assert.ok(cron.indexOf("!== cronKey") < cron.indexOf("cb.growthOnly === true"));
  assert.ok(cron.indexOf("cb.growthOnly === true") < cron.indexOf("await processSeries()"));
  assert.ok(cron.indexOf("cb.growthOnly === true") < cron.indexOf("await blogPublishDue()"));
  assert.match(cron,/cb\.skipGrowth !== true && Deno\.env\.get\("BOLT_GROWTH_PAID_ENABLED"\) === "true"/);
});
test("free software and free reading are not free vendor submissions",()=>{
  const profile={categories:["Accounting","Bookkeeping"],keywords:["bookkeeping","accounting software"]};
  const bad=classifyOpportunity({kind:"directory",url:"https://fitsmallbusiness.com/best-small-business-accounting-software/",title:"7 Best Small Business Accounting Software (2026)",snippet:"Why Wave is my choice for free basic bookkeeping · Why FreshBooks works well for service businesses billing by project"},profile);
  assert.equal(bad.feeStatus,"unknown");
  assert.equal(bad.opportunityType,"comparison");
  for(const snippet of ["Try this accounting app for free","Free directory of accounting products for readers","No fee for invoices"]){
    assert.equal(classifyOpportunity({kind:"directory",url:"https://example.org/accounting",title:"Accounting software directory",snippet},profile).feeStatus,"unknown");
  }
  assert.equal(classifyOpportunity({kind:"directory",url:"https://example.org/submit",title:"Accounting directory",snippet:"No listing fee, but $19 submission fee and paid listing upgrade"},profile).feeStatus,"paid");
  for(const snippet of ["Submit your bookkeeping tool for free","Free vendor listing","No listing fee","No fee to submit","Free to list"]){
    assert.equal(classifyOpportunity({kind:"directory",url:"https://example.org/submit",title:"Accounting software directory",snippet},profile).feeStatus,"free");
  }
});
