import test from "node:test";
import assert from "node:assert/strict";
import { STEPTHROUGH_SUBMIT_URL, resolveDirectoryAdapter, submitWithAdapter, checkStepthroughPublication, fetchMailboxMessages } from "../supabase/functions/bolt-api/growth-adapters.mjs";
import { categorizeBusinessEmail } from "../supabase/functions/bolt-api/growth-core.mjs";

const product={approved:true,product_name:"Zeus One",website:"https://zeusone.profitharborai.com/",contact_email:"support@profitharborai.com",short_description:"Bookkeeping and invoicing for small businesses.",target_customers:"Small businesses"};
const opportunity={source_url:"https://ynteractive.com/content/saas/submit",eligibility:"eligible",fee_status:"free",is_duplicate:false};
const adapter=resolveDirectoryAdapter(opportunity.source_url,opportunity);
const resolve=async()=>["93.184.216.34"];
const valid=()=>Response.json({ok:true,status:"valid",dry_run:true});
const receipt=()=>Response.json({ok:true,status:"received",submission_id:123});

test("Stepthrough submits exactly once after validation and fresh authorization; no private id or fake listing",async()=>{
  const calls=[];
  const result=await submitWithAdapter(adapter,{product,opportunity,resolve,idempotencyKey:"private-user-id",authorizePost:async()=>{assert.equal(calls.length,1);return true;},fetcher:async(url,opts)=>{
    calls.push({url,opts});return calls.length===1?valid():receipt();
  }});
  assert.equal(calls.length,2);
  assert.equal(calls[0].url,STEPTHROUGH_SUBMIT_URL+"/validate");
  assert.equal(JSON.parse(calls[0].opts.body).dry_run,true);
  assert.equal(calls[1].url,STEPTHROUGH_SUBMIT_URL);
  assert.equal(JSON.parse(calls[1].opts.body).dry_run,undefined);
  for(const call of calls){assert.equal(call.opts.redirect,"error");assert.ok(!JSON.stringify(call.opts).includes("private-user-id"));}
  assert.equal(result.status,"awaiting_verification");
  assert.equal(result.receiptId,"123");
  assert.equal(result.publishedUrl,null);
});
test("duplicate, fee, invalid validation and revoked authorization never send listing POST",async()=>{
  for(const [response,authorization] of [
    [()=>Response.json({ok:false,status:"duplicate"}),true],
    [()=>Response.json({ok:true,status:"valid",dry_run:false}),true],
    [()=>Response.json({error:"listing fee required"},{status:402}),true],
    [valid,false]
  ]){
    let n=0;
    const r=await submitWithAdapter(adapter,{product,opportunity,resolve,authorizePost:async()=>authorization,fetcher:async()=>{n++;return response();}});
    assert.equal(n,1);assert.equal(r.status,"needs_approval");
  }
  let n=0;
  const r=await submitWithAdapter(adapter,{product,opportunity:{...opportunity,is_duplicate:true},resolve,authorizePost:async()=>true,fetcher:async()=>{n++;return receipt();}});
  assert.equal(n,0);assert.equal(r.status,"needs_approval");
});
test("ambiguous POST is never classified as successful",async()=>{
  for(const response of [()=>Response.json({ok:true,status:"received"}),()=>{throw new Error("timeout")},()=>Response.json({ok:false,status:"received",submission_id:123})]){
    let n=0;
    const r=await submitWithAdapter(adapter,{product,opportunity,resolve,authorizePost:async()=>true,fetcher:async()=>++n===1?valid():response()});
    assert.equal(n,2);assert.equal(r.status,"uncertain_delivery");assert.equal(r.receiptId,undefined);
  }
});
test("publication check is read-only and requires a valid directory listing candidate",async()=>{
  for(const [listed,url,state] of [[false,"","pending"],[true,"https://evil.example/content/saas/zeus-one","unknown"],[true,"https://learn.ynteractive.com/content/saas/accounting-invoicing","listed_candidate"]]){
    const r=await checkStepthroughPublication(product.website,{resolve,fetcher:async(u,opts)=>{
      assert.equal(opts.method,"GET");assert.ok(u.startsWith(STEPTHROUGH_SUBMIT_URL+"/check?"));assert.ok(!u.includes("support"));
      return Response.json({ok:true,website:"zeusone.profitharborai.com",listed,listing_url:url});
    }});
    assert.equal(r.state,state);
  }
});
test("real email wording separates confirmation and commercial fee from publication",()=>{
  const step=categorizeBusinessEmail({from:"Robert Breen <rbreen@ynteractive.com>",subject:"Stepthrough",body:"Thanks for submitting Zeus One to the Stepthrough SaaS directory. Reply to this email to confirm and we'll get it listed in the next couple of days on https://learn.ynteractive.com/content/saas/accounting-invoicing. Receipt ID: 382"});
  assert.equal(step.category,"verification_request");assert.equal(step.sender_email,"rbreen@ynteractive.com");assert.equal(step.receipt_ref,"382");
  const b2b=categorizeBusinessEmail({from:"editor@b2breviewlab.com",subject:"Zeus One submission approved",body:"We have reviewed your submission and approved Zeus One for publication. To complete the listing, there is a one-time processing and publishing fee of $9.90. Your profile will go live within 24 hours of payment."});
  assert.equal(b2b.category,"info_request");assert.equal(b2b.feeRequested,true);
});
test("mailbox only accepts explicit recipient and aligned sender authentication",async()=>{
  const r=await fetchMailboxMessages({mailboxUrl:"https://mail.example.com/inbox",readToken:"test",resolve,fetcher:async(u,opts)=>{
    assert.equal(opts.method,"GET");
    return Response.json({messages:[
      {id:"spf",from:"editor@ynteractive.com",to:"support@profitharborai.com",spfPass:true,dkimPass:true},
      {id:"dmarc",from:"editor@ynteractive.com",to:"support@profitharborai.com",dmarcPass:true},
      {id:"missing",from:"editor@ynteractive.com",dmarcPass:true},
      {id:"other",from:"editor@ynteractive.com",to:"other@example.com",dmarcPass:true}
    ]});
  }});
  assert.deepEqual(r.map(x=>[x.messageId,x.verifiedSender]),[["spf",false],["dmarc",true]]);
});
