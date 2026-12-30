import test from "node:test";
import assert from "node:assert/strict";
import {connectNamecheap,fetchNamecheapMessages,readOnlyScope,validateBootstrap,refreshNamecheapToken,NAMECHEAP_MCP,NAMECHEAP_TOKEN,READ_SCOPE} from "../supabase/functions/bolt-api/growth-namecheap.mjs";
const scope="openid offline_access "+READ_SCOPE;
const item={folderFullName:"INBOX",uid:382,from:[{address:"rbreen@ynteractive.com"}],to:[{address:"support@profitharborai.com"}],subject:"Zeus One confirmation",date:"2026-12-30T17:20:00Z"};
const message={...item,messageId:"<123@ynteractive.com>",body:"<p>Thanks for submitting Zeus One. Reply to this email to confirm.</p>",bodyFormat:"html"};
function mock({tools=["folder_list","email_search","email_read"],items=[item],read=message,markedRead=false,sse=false}={}){
  const calls=[];
  const fetcher=async(url,opts)=>{
    assert.equal(url,NAMECHEAP_MCP);assert.equal(opts.redirect,"error");assert.equal(opts.headers.Authorization,"Bearer test");
    const req=JSON.parse(opts.body);calls.push(req);
    let result;
    if(req.method==="initialize")result={protocolVersion:"2025-03-26",capabilities:{tools:{}}};
    else if(req.method==="notifications/initialized")return new Response(null,{status:202});
    else if(req.method==="tools/list")result={tools:tools.map(name=>({name}))};
    else if(req.params.name==="email_search"){assert.equal(req.params.arguments.query,"Zeus One");assert.equal(req.params.arguments.folder,"INBOX");result={structuredContent:{items}};}
    else if(req.params.name==="email_read"){assert.deepEqual(req.params.arguments,{folder:"INBOX",uid:382});result={content:[{type:"text",text:JSON.stringify({message:read,markedRead})}]};}
    else assert.fail("unexpected call");
    const response={jsonrpc:"2.0",id:req.id,result};
    return sse?new Response("event: message\ndata: "+JSON.stringify(response)+"\n\n",{headers:{"Content-Type":"text/event-stream"}}):Response.json(response);
  };
  return {calls,fetcher};
}
test("Namecheap reads only pilot messages from known directory correspondents and never treats sender as authenticated",async()=>{
  const unrel={...item,uid:1,from:[{address:"sales@unrelated.com"}]},wrong={...item,uid:2,to:[{address:"other@example.com"}]},sent={...item,uid:3,folderFullName:"Sent"};
  const {calls,fetcher}=mock({items:[unrel,wrong,sent,item],sse:true});
  const r=await fetchNamecheapMessages("test",["ynteractive.com"],{fetcher});
  assert.equal(r.length,1);assert.equal(r[0].from,"rbreen@ynteractive.com");assert.equal(r[0].to,"support@profitharborai.com");assert.equal(r[0].verifiedSender,false);
  assert.ok(r[0].body.includes("Reply to this email to confirm"));assert.ok(!r[0].body.includes("<p>"));
  assert.deepEqual(calls.filter(x=>x.method==="tools/call").map(x=>x.params.name),["email_search","email_read"]);
});
test("abort before searching when any write tool is present",async()=>{
  const {fetcher,calls}=mock({tools:["email_search","email_read","email_send"]});
  await assert.rejects(()=>connectNamecheap("test",fetcher),e=>e.code==="write_scope");
  assert.equal(calls.filter(x=>x.method==="tools/call").length,0);
});
test("unexpected mark-read result is rejected and mismatching full message not recorded",async()=>{
  const a=mock({markedRead:true});await assert.rejects(()=>fetchNamecheapMessages("test",["ynteractive.com"],a),e=>e.code==="write_scope");
  const b=mock({read:{...message,to:[{address:"other@example.com"}]}});assert.deepEqual(await fetchNamecheapMessages("test",["ynteractive.com"],b),[]);
});
test("refresh accepts only read-only grants, preserves rotations, never follows redirects",async()=>{
  const t=validateBootstrap(JSON.stringify({generation:"5a7adfad-142a-4de0-a7a2-779ea8656e34",client_id:"public",access_token:"old",refresh_token:"oldrefresh",expires_at:0,scope}));
  assert.ok(readOnlyScope(scope));assert.ok(!readOnlyScope(scope+" mcp.privateemail.com.write"));assert.ok(!readOnlyScope("openid"));
  const r=await refreshNamecheapToken(t,async(url,opts)=>{
    assert.equal(url,NAMECHEAP_TOKEN);assert.equal(opts.redirect,"error");
    assert.equal(new URLSearchParams(opts.body).get("refresh_token"),"oldrefresh");
    return Response.json({access_token:"new",refresh_token:"newrefresh",expires_in:3600,token_type:"Bearer",scope});
  },1000);
  assert.equal(r.refresh_token,"newrefresh");assert.equal(r.expires_at,3601000);
  await assert.rejects(()=>refreshNamecheapToken(t,async()=>Response.json({access_token:"new",refresh_token:"newrefresh",expires_in:3600,token_type:"Bearer",scope:scope+" mcp.privateemail.com.write"})),e=>e.code==="scope");
});
