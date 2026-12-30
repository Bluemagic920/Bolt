// One-time owner-PC setup. Run interactively, never inside a recorded AI terminal.
// Dependency-free Node 20+; requires a logged-in Supabase CLI for the upload.
import http from "node:http";
import {randomBytes,randomUUID,createHash,timingSafeEqual} from "node:crypto";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {createInterface} from "node:readline/promises";
import {NAMECHEAP_AUTHORIZE,NAMECHEAP_REGISTER,NAMECHEAP_TOKEN,NAMECHEAP_ISSUER,NAMECHEAP_RESOURCE,READ_SCOPE,readOnlyScope,fetchNamecheapMessages,validateBootstrap} from "../supabase/functions/bolt-api/growth-namecheap.mjs";

const project="atjmhdhabonolouuiblm", scope="openid offline_access "+READ_SCOPE;
const random=()=>randomBytes(32).toString("base64url");
const eq=(a,b)=>{const x=Buffer.from(a||""),y=Buffer.from(b||"");return x.length===y.length&&timingSafeEqual(x,y);};
const say=s=>process.stdout.write(s+"\n");
async function json(url,method,body,contentType){
  const r=await fetch(url,{method,redirect:"error",signal:AbortSignal.timeout(20000),headers:{Accept:"application/json","Content-Type":contentType},body});
  if(!r.ok)throw new Error("Namecheap request failed (HTTP "+r.status+").");
  return r.json();
}
async function main(){
  const help=spawnSync("supabase",["secrets","set","--help"],{encoding:"utf8",windowsHide:true});
  if(help.error||help.status!==0)throw new Error("Install and sign in to the Supabase CLI first.");
  const flags=(help.stdout||"")+(help.stderr||"");
  const remote=flags.includes("--remote")?["--remote="+project]:flags.includes("--project-ref")?["--project-ref",project]:null;
  if(!remote||!flags.includes("--env-file"))throw new Error("Supabase CLI does not expose the required secure secret upload flags.");
  const rl=createInterface({input:process.stdin,output:process.stdout});
  try{
    say("Bolt will request Namecheap READ ONLY access for support@profitharborai.com. No email is sent, deleted, moved or marked read.");
    say("Keep at least one Zeus One directory confirmation in your Inbox.");
    if((await rl.question("Type YES to begin the one-time secure authorization: ")).trim()!=="YES")return;
    const state=random(),verifier=randomBytes(48).toString("base64url"),challenge=createHash("sha256").update(verifier).digest("base64url");
    let resolveCode,rejectCode,callback,timeout;
    const codePromise=new Promise((resolve,reject)=>{resolveCode=resolve;rejectCode=reject;});
    // Avoid unhandled rejection while registration is in flight.
    codePromise.catch(()=>{});
    const server=http.createServer((req,res)=>{
      const reply=(status,msg)=>{res.writeHead(status,{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'"});res.end(msg);};
      if(!callback||req.method!=="GET"||req.headers.host!==new URL(callback).host){reply(400,"Invalid callback.");return;}
      const url=new URL(req.url,callback);
      if(url.pathname!=="/callback"||!eq(url.searchParams.get("state"),state)){reply(400,"Invalid or expired authorization.");return;}
      const issuer=url.searchParams.get("iss");
      if(issuer&&issuer!==NAMECHEAP_ISSUER){reply(400,"Unexpected issuer.");rejectCode(new Error("Unexpected issuer."));return;}
      if(url.searchParams.has("error")){reply(400,"Authorization cancelled. Return to Bolt setup.");rejectCode(new Error("Authorization cancelled or denied."));return;}
      const code=url.searchParams.get("code");
      if(!code||code.length>4096){reply(400,"No valid authorization code.");return;}
      reply(200,"Namecheap authorization returned. Go back to the setup terminal.");
      resolveCode(code);
    });
    try{
      await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
      callback="http://127.0.0.1:"+server.address().port+"/callback";
      const reg=await json(NAMECHEAP_REGISTER,"POST",JSON.stringify({client_name:"ProfitHarbor AI Bolt Local Authorization",client_uri:"https://bolt.profitharborai.com",redirect_uris:[callback],grant_types:["authorization_code","refresh_token"],response_types:["code"],token_endpoint_auth_method:"none",scope}),"application/json");
      if(typeof reg.client_id!=="string"||!reg.client_id||reg.client_secret||reg.token_endpoint_auth_method!=="none"||!Array.isArray(reg.redirect_uris)||reg.redirect_uris.length!==1||reg.redirect_uris[0]!==callback)throw new Error("Namecheap did not register the exact local callback.");
      const url=new URL(NAMECHEAP_AUTHORIZE);url.search=new URLSearchParams({response_type:"code",client_id:reg.client_id,redirect_uri:callback,scope,state,code_challenge:challenge,code_challenge_method:"S256",resource:NAMECHEAP_RESOURCE,prompt:"consent"}).toString();
      say("\nOpen this official Namecheap sign-in link in your browser. Sign in as support@profitharborai.com and select READ ONLY.\n"+url.href+"\n");
      timeout=setTimeout(()=>rejectCode(new Error("Authorization timed out.")),10*60*1000);
      const code=await codePromise;
      const token=await json(NAMECHEAP_TOKEN,"POST",new URLSearchParams({grant_type:"authorization_code",client_id:reg.client_id,redirect_uri:callback,code,code_verifier:verifier,resource:NAMECHEAP_RESOURCE}).toString(),"application/x-www-form-urlencoded");
      if(!readOnlyScope(token.scope)||String(token.token_type||"").toLowerCase()!=="bearer"||!Number.isFinite(Number(token.expires_in))||Number(token.expires_in)<=0)throw new Error("Namecheap did not explicitly grant read-only access.");
      const bundle=validateBootstrap(JSON.stringify({generation:randomUUID(),client_id:reg.client_id,access_token:token.access_token,refresh_token:token.refresh_token,expires_at:Date.now()+Number(token.expires_in)*1000,scope:token.scope}));
      // Validate permission and mailbox using only known pilot correspondents. No message body or token is printed.
      const messages=await fetchNamecheapMessages(bundle.access_token,["ynteractive.com","b2breviewlab.com"]);
      if(!messages.length)throw new Error("Could not verify the expected Zeus One directory confirmation in the approved Inbox. No credentials uploaded.");
      say("Read-only authorization verified against a Zeus One directory email. No message contents displayed.");
      if((await rl.question("Type YES to upload ONLY this read-only token to Bolt's Supabase secrets and enable mailbox polling: ")).trim()!=="YES")return;
      const dir=mkdtempSync(join(tmpdir(),"bolt-mail-oauth-"));
      try{
        const file=join(dir,"bootstrap.env");
        // dotenv-safe encoding; protected at rest by Supabase Secrets. Delete the temporary file in finally.
        writeFileSync(file,"BOLT_NAMECHEAP_OAUTH_BOOTSTRAP="+Buffer.from(JSON.stringify(bundle)).toString("base64")+"\nBOLT_MAILBOX_AUTO_ENABLED=true\n",{mode:0o600,flag:"wx"});
        const args=["secrets","set",...remote,"--env-file",file];
        if(flags.includes("--yes"))args.push("--yes");
        const result=spawnSync("supabase",args,{stdio:"inherit",windowsHide:true});
        if(result.error||result.status!==0)throw new Error("Secret upload did not complete. No token was printed.");
        say("Bolt mailbox secret saved. Check the Growth Center after the next poll. Your PC does not need to stay on.");
      }finally{rmSync(dir,{recursive:true,force:true});}
    }finally{clearTimeout(timeout);server.close();server.closeAllConnections?.();}
  }finally{rl.close();}
}
main().catch(e=>{say("Setup stopped: "+(e?.message||"Unknown error"));process.exitCode=1;});
